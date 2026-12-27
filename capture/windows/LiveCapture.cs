// Windows 实时两路采集：连麦者一路是直播伴侣主程序连同子进程树播放的声音，律师一路是默认麦克风（#26）。
//
//   live-capture.exe [--process <进程名>] [--ipad]
//   live-capture.exe --list      只列出正在用声音的程序（SoundingPrograms.cs）
//
// 连麦者一路采哪个程序：--process 指定；双击打开时没指定就列出来让人选，记住下次用；别的情况默认直播伴侣。
//
// 两种用法：
// - 直播间开播（#88）：双击打开，或带 --ipad。两路经数据线送给 iPad 上的「法律直播」（UsbLink.cs），断开后自己重连。
//   双击时标准输出是控制台，不是管道，据此认出来。
// - 电脑上的 npm run live：当子进程跑，帧写到标准输出。开发和退路用。
//
// 送出去的是一串帧，格式见 src/capture/capture.ts：1 字节类型（1 连麦者音频、2 律师音频、3 状态 JSON）、4 字节小端长度、正文。
// 音频是 16kHz、单声道、16 位小端 PCM；状态是 {"channel":"caller"|"lawyer","ok":布尔,"level":"ok"|"warning"|"error","message":"…"}，
// 提醒和出错时 message 写明原因和处理办法；律师一路正常时多带 "device":"<麦克风名>"（#48）。
// 送给 iPad 时另有两种：4 是 iPad 发来的「被另一个采集工具顶替了」（正文空），5 是本工具每秒一次的心跳（正文空）。
// 标准错误是给人看的日志。核心程序退出、管道断了，本工具跟着退出；iPad 断开时不退，声音照采，接上前的丢掉。
//
// 按进程采集只读声音，不改变声音的去向，律师照样从耳机里听到连麦者。
// 主程序：进程名是 --process 的、父进程不是同名进程的那个（直播伴侣 13.4.2 主程序下有十几个同名子进程，见检查点 1W）。
// 「包含进程树」实测只带得上直接子进程；直播伴侣出声的 MediaSDK_Server.exe 是主程序的直接子进程。

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Management;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32;
using WindowsCapture;

namespace LiveCaptureW
{
    static class Program
    {
        const byte KindCaller = 1;
        const byte KindLawyer = 2;
        const byte KindStatus = 3;
        const byte KindReplaced = 4;
        const byte KindHeartbeat = 5;
        // iPad 上的 App 等着的端口，和 ios/Listen/CaptureReceiver.swift 的 port 是同一个数
        const int IpadPort = 17655;
        const int HeartbeatMs = 1000;
        // 写不进去这么久就当断了，重连
        const int SendTimeoutMs = 3000;
        // 按进程采集从这一版 Windows 起能用。微软文档写的是 20348，OBS 的「应用程序音频采集」从 19041 起就开着它（win-wasapi 的 plugin-main.cpp）
        const int ProcessLoopbackBuild = 19041;
        const int RetryMs = 2000;
        // 连麦者一路连着这么久一点声音都没有，提示检查出声进程
        const double QuietSeconds = 60;
        // 状态帧的级别，见 Status
        const string Ok = "ok";
        const string Warning = "warning";
        const string Error = "error";

        static readonly object OutGate = new object();
        // 每一路（按帧类型）上次写出音频的时刻（Stopwatch 时间戳），由 OutGate 保护
        static readonly long[] lastAudioAt = InitialAudioAt();
        // 帧写到哪：标准输出，或接通 iPad 的那条连接；没接上 iPad 时为 null，帧丢掉。由 OutGate 保护
        static Stream output;
        static bool toIpad;
        // 每一路最近一次的状态帧正文，接上 iPad 时先补给它。由 OutGate 保护
        static readonly Dictionary<string, byte[]> lastStatus = new Dictionary<string, byte[]>();
        static TextWriter log;

        [MTAThread]
        static int Main(string[] args)
        {
            string wrong = WrongArgument(args);
            if (wrong != null || args.Contains("--help"))
            {
                Console.OutputEncoding = new UTF8Encoding(false);
                if (wrong != null) Console.Error.WriteLine(wrong);
                Console.Error.WriteLine(Usage);
                return wrong != null ? 2 : 0;
            }
            if (args.Contains("--list"))
            {
                Console.OutputEncoding = new UTF8Encoding(false);
                List<SoundingProgram> programs = SoundingPrograms.Find();
                foreach (SoundingProgram program in programs) Console.WriteLine(program);
                if (programs.Count == 0) Console.WriteLine("没有程序在用声音。先连上麦，或在开播软件里放点声音，再查一次。");
                return 0;
            }
            string processName = Option(args, "--process", null);
            toIpad = args.Contains("--ipad") || !Console.IsOutputRedirected;
            if (toIpad) ReadyConsole();
            if (processName == null) processName = toIpad && !Console.IsInputRedirected ? ChooseProgram() : DefaultProgram;
            if (!toIpad) output = Console.OpenStandardOutput();
            log = TextWriter.Synchronized(new StreamWriter(Console.OpenStandardError(), new UTF8Encoding(false)) { AutoFlush = true });
            if (toIpad)
            {
                // --usbmux 只给自测用（tools/ipad-link-selftest.ts），指向假的苹果设备服务
                string[] mux = Option(args, "--usbmux", "127.0.0.1:27015").Split(':');
                int muxPort = int.Parse(mux[1]);
                log.WriteLine("采集工具：连麦者一路采 {0}，律师一路采默认麦克风，经数据线送给 iPad。直播时别关这个窗口。", processName);
                new Thread(() => Guard("送给 iPad ", () => IpadLoop(mux[0], muxPort))).Start();
            }

            var caller = new Thread(() => Guard("连麦者", () => CallerLoop(processName)));
            var lawyer = new Thread(() => Guard("律师", LawyerLoop));
            caller.Start();
            lawyer.Start();
            caller.Join();
            lawyer.Join();
            return 0;
        }

        const string Usage = "用法：live-capture.exe [--process <进程名>] [--ipad]\n"
            + "  直接双击：选开播软件，把两路声音经数据线送给 iPad\n"
            + "  --process <进程名>  指定连麦者的声音从哪个程序采\n"
            + "  --ipad              标准输出接到文件或管道时，也送给 iPad\n"
            + "  --list              只列出正在用声音的程序\n"
            + "  --help              显示这段说明";

        // 参数写错时停下说明，不当没看见：不然会直接开始采集，把麦克风的声音写到标准输出
        static string WrongArgument(string[] args)
        {
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--process" || args[i] == "--usbmux")
                {
                    i++;
                    if (i == args.Length) return args[i - 1] + " 后面要写一个值";
                }
                else if (args[i] != "--ipad" && args[i] != "--list" && args[i] != "--help") return "不认识的参数：" + args[i];
            }
            return null;
        }

        static string Option(string[] args, string name, string fallback)
        {
            int at = Array.IndexOf(args, name);
            return at >= 0 && at + 1 < args.Length && args[at + 1].Trim().Length > 0 ? args[at + 1].Trim() : fallback;
        }

        // ───────────────────────── 选开播软件 ─────────────────────────

        const string DefaultProgram = "直播伴侣.exe";
        const int KeepChoiceSeconds = 8;

        // 双击打开、没用 --process 指定时：上次选过的直接用，几秒内按 C 可以换；没选过的列出来让人选。选了就记住。
        static string ChooseProgram()
        {
            string file = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "LegalLive", "live-program.txt");
            string saved = "";
            try { saved = File.ReadAllText(file).Trim(); }
            catch (IOException) { } // 还没选过
            catch (UnauthorizedAccessException) { }
            if (saved.Length > 0)
            {
                Console.WriteLine("连麦者的声音从上次选的「{0}」采。要换，{1} 秒内按 C 键。", saved, KeepChoiceSeconds);
                if (!PressedC(KeepChoiceSeconds)) return saved;
            }

            while (true)
            {
                Console.WriteLine();
                Console.WriteLine("连麦者的声音从哪个程序出来？先连上麦，或在开播软件里放点声音。正在查找 …");
                var programs = new List<SoundingProgram>();
                try { programs = SoundingPrograms.Find(); }
                catch (Exception e) { Console.WriteLine("查不了：{0}", AudioStream.Describe(e)); }
                for (int i = 0; i < programs.Count; i++) Console.WriteLine("  {0}. {1}", i + 1, programs[i]);
                if (programs.Count == 0) Console.WriteLine("  没有程序在用声音。");
                Console.WriteLine("输入序号按回车；直接按回车重新查找。OBS 不要选，除非连麦者的声音确实只从它出来。");
                string answer = Console.ReadLine();
                // 窗口关了、输入断了
                if (answer == null) return DefaultProgram;
                int number;
                if (!int.TryParse(answer.Trim(), out number) || number < 1 || number > programs.Count) continue;
                string chosen = programs[number - 1].Name;
                try
                {
                    Directory.CreateDirectory(Path.GetDirectoryName(file));
                    File.WriteAllText(file, chosen);
                }
                catch (Exception e)
                {
                    Console.WriteLine("没记住这次的选择，下次要再选：{0}", e.Message.Trim());
                }
                return chosen;
            }
        }

        static bool PressedC(int seconds)
        {
            var clock = System.Diagnostics.Stopwatch.StartNew();
            while (clock.Elapsed.TotalSeconds < seconds)
            {
                while (Console.KeyAvailable) if (Console.ReadKey(true).Key == ConsoleKey.C) return true;
                Thread.Sleep(50);
            }
            return false;
        }

        // ───────────────────────── 送给 iPad ─────────────────────────

        [DllImport("kernel32.dll")]
        static extern IntPtr GetStdHandle(int which);

        [DllImport("kernel32.dll")]
        static extern bool GetConsoleMode(IntPtr console, out uint mode);

        [DllImport("kernel32.dll")]
        static extern bool SetConsoleMode(IntPtr console, uint mode);

        // 双击打开时有自己的窗口：中文按 UTF-8 显示；关掉「快速编辑」，不然在窗口里点一下就选中文字、
        // 写日志的线程停住，声音跟着断。
        static void ReadyConsole()
        {
            const int StdInput = -10;
            const uint QuickEdit = 0x0040, ExtendedFlags = 0x0080;
            try
            {
                Console.OutputEncoding = new UTF8Encoding(false);
                IntPtr input = GetStdHandle(StdInput);
                uint mode;
                if (GetConsoleMode(input, out mode)) SetConsoleMode(input, (mode & ~QuickEdit) | ExtendedFlags);
            }
            catch (Exception)
            {
                // 没有控制台（被别的程序带起来）时不用管
            }
        }

        // 接上 iPad、断了重连，一直转。iPad 上的 App 没开、数据线没插时每秒试一次，原因变了才写日志。
        static void IpadLoop(string muxHost, int muxPort)
        {
            string lastProblem = null;
            while (true)
            {
                Socket socket;
                try
                {
                    socket = UsbLink.Connect(muxHost, muxPort, IpadPort);
                }
                catch (UsbLinkException e)
                {
                    if (e.Message != lastProblem) log.WriteLine("iPad：{0}", e.Message);
                    lastProblem = e.Message;
                    Thread.Sleep(1000);
                    continue;
                }
                lastProblem = null;
                bool replaced;
                using (socket)
                {
                    socket.SendTimeout = SendTimeoutMs;
                    var stream = new NetworkStream(socket);
                    lock (OutGate)
                    {
                        output = stream;
                        foreach (byte[] status in lastStatus.Values) Frame(KindStatus, status, status.Length);
                    }
                    log.WriteLine("iPad：接上了，正在送两路声音");
                    replaced = WatchIpad(socket, stream);
                    lock (OutGate) output = null;
                }
                if (replaced)
                {
                    // 停在这里、不重连：两个工具都自动重连的话会来回互相顶替
                    log.WriteLine("iPad：另一个采集工具接上了，这一个停下。要用回这一个：关掉另一个，再重新打开本工具。按回车关闭窗口。");
                    Console.ReadLine();
                    Environment.Exit(0);
                }
                log.WriteLine("iPad：断开了，正在重连");
                Thread.Sleep(1000);
            }
        }

        // 每秒发一次心跳，直到连接断了（返回 false）或 iPad 说被顶替了（返回 true）。
        // iPad 只会发「被顶替」这一种帧，长 5 字节、正文空，发完就断开。
        static bool WatchIpad(Socket socket, Stream stream)
        {
            var data = new byte[5];
            while (true)
            {
                try
                {
                    if (socket.Poll(HeartbeatMs * 1000, SelectMode.SelectRead))
                    {
                        int n = socket.Receive(data);
                        if (n == 0) return false;
                        if (data[0] == KindReplaced) return true;
                    }
                }
                catch (SocketException)
                {
                    return false;
                }
                lock (OutGate)
                {
                    // 写声音时已经发现断了
                    if (output != stream) return false;
                    Frame(KindHeartbeat, data, 0);
                }
            }
        }

        // 一路的线程意外出错时整个工具退出，由核心程序重启并在采集指示上写明。
        static void Guard(string who, Action loop)
        {
            try
            {
                loop();
            }
            catch (Exception e)
            {
                log.WriteLine("{0}一路的线程出错退出：{1}", who, e);
                if (toIpad)
                {
                    // 没有核心程序来重启，窗口留着让人看得到原因；先断开 iPad，采集指示才会变
                    lock (OutGate)
                    {
                        if (output != null) output.Dispose();
                        output = null;
                    }
                    log.WriteLine("按回车关闭窗口，再重新打开本工具。");
                    Console.ReadLine();
                }
                Environment.Exit(1);
            }
        }

        // ───────────────────────── 连麦者：直播伴侣主程序连子进程树 ─────────────────────────

        static void CallerLoop(string processName)
        {
            int build = WindowsBuild();
            if (build < ProcessLoopbackBuild)
            {
                Status("caller", Error, string.Format("Windows 版本太旧（build {0}），按进程采集要 Windows 10 build {1} 以上：升级 Windows", build, ProcessLoopbackBuild));
                while (true) Idle(KindCaller, RetryMs);
            }
            string lastProblem = null;
            bool afterExit = false;
            while (true)
            {
                int pid;
                try
                {
                    pid = FindMain(processName);
                }
                catch (Exception e)
                {
                    lastProblem = Report("caller", lastProblem, "查进程列表出错：" + AudioStream.Describe(e) + "，2 秒后重试");
                    Idle(KindCaller, RetryMs);
                    continue;
                }
                if (pid == 0)
                {
                    // 刚退出的，指示上留着「退出了，等它重新打开」，比「找不到」说得清楚
                    if (!afterExit) lastProblem = Report("caller", lastProblem, string.Format(
                        "找不到开播软件的进程 {0}：先打开开播软件（如直播伴侣）；开着还这样，在任务管理器「详细信息」里查它的进程名，{1}",
                        processName, toIpad ? "重新打开采集工具，按 C 重选" : "改 config.local.json 的 capture.processName"));
                    Idle(KindCaller, RetryMs);
                    continue;
                }

                var watch = new ProcessWatch(pid, processName);
                var clock = System.Diagnostics.Stopwatch.StartNew();
                double lastSound = 0;
                bool quietReported = false;
                bool exited = false;
                string capturing = string.Format("在采 {0}（PID {1}）连子进程树", processName, pid);
                Status("caller", Ok, capturing);
                lastProblem = null;
                afterExit = false;
                try
                {
                    AudioStream.ProcessLoopback(pid, LoopbackMode.IncludeTree,
                        () =>
                        {
                            if (watch.Exited())
                            {
                                exited = true;
                                return false;
                            }
                            double now = clock.Elapsed.TotalSeconds;
                            // 无声只报提醒、不报出错：开播前、两次连麦之间本来就没声音
                            if (!quietReported && now - lastSound > QuietSeconds)
                            {
                                quietReported = true;
                                // 副屏只写一行；怎么查留在日志里给工程师
                                log.WriteLine(
                                    "连麦中出现无声提醒：在任务管理器「详细信息」里看出声的 MediaSDK_Server.exe 还是不是 {0}（PID {1}）的直接子进程，按进程采集只带得上直接子进程",
                                    processName, pid);
                                Status("caller", Warning, string.Format(
                                    "连续 {0} 秒没声音，没在连麦可不管", QuietSeconds));
                            }
                            return true;
                        },
                        (data, bytes) =>
                        {
                            if (HasSound(data, bytes))
                            {
                                lastSound = clock.Elapsed.TotalSeconds;
                                if (quietReported)
                                {
                                    quietReported = false;
                                    Status("caller", Ok, capturing);
                                }
                            }
                            Frame(KindCaller, data, bytes);
                        },
                        true);
                }
                catch (Exception e)
                {
                    lastProblem = Report("caller", lastProblem, "按进程采集出错：" + AudioStream.Describe(e) + "，2 秒后重试");
                    Idle(KindCaller, RetryMs);
                    continue;
                }
                finally
                {
                    watch.Dispose();
                }
                if (exited)
                {
                    lastProblem = Report("caller", lastProblem, string.Format("开播软件退出了（{0}，PID {1}），等它重新打开", processName, pid));
                    afterExit = true;
                }
            }
        }

        // 主程序：进程名对得上、父进程不是同名进程的那个；有几个时取进程号最小的。没有时返回 0。
        static int FindMain(string processName)
        {
            var parents = new Dictionary<int, int>();
            string query = string.Format("SELECT ProcessId, ParentProcessId FROM Win32_Process WHERE Name = '{0}'",
                processName.Replace("\\", "\\\\").Replace("'", "\\'"));
            using (var searcher = new ManagementObjectSearcher(query))
            using (var rows = searcher.Get())
            {
                foreach (ManagementObject row in rows)
                {
                    parents[(int)(uint)row["ProcessId"]] = (int)(uint)row["ParentProcessId"];
                    row.Dispose();
                }
            }
            var mains = parents.Where(p => !parents.ContainsKey(p.Value) || p.Value == p.Key).Select(p => p.Key).OrderBy(id => id).ToList();
            if (mains.Count > 1) log.WriteLine("有 {0} 个 {1} 主程序（PID {2}），采 PID {3}", mains.Count, processName, string.Join("、", mains), mains[0]);
            return mains.Count == 0 ? 0 : mains[0];
        }

        // 16 位采样的幅度到这么大才算有声（约 -50 dBFS，和检查点 1W 验证工具「有声」那一档同一个数）。
        // 实测直播伴侣 13.4.2 开着不连麦时，进程树一直输出峰值 1/32767 的底噪（#42）；按「非零即有声」算，无声提醒永远出不来。
        // 真人说话的峰值通常上千，离这个门槛很远。
        const int SoundAmplitude = 100;

        static bool HasSound(byte[] data, int bytes)
        {
            for (int i = 0; i + 1 < bytes; i += 2)
            {
                int sample = (short)(data[i] | (data[i + 1] << 8));
                if (sample >= SoundAmplitude || sample <= -SoundAmplitude) return true;
            }
            return false;
        }

        // 盯着被采的进程退没退出：退出后按进程采集不会报错，只会一直无声，得自己看。
        sealed class ProcessWatch : IDisposable
        {
            const uint SYNCHRONIZE = 0x00100000;

            [DllImport("kernel32.dll", SetLastError = true)]
            static extern IntPtr OpenProcess(uint access, bool inherit, int processId);

            [DllImport("kernel32.dll")]
            static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);

            [DllImport("kernel32.dll")]
            static extern bool CloseHandle(IntPtr handle);

            readonly int pid;
            readonly string processName;
            readonly IntPtr handle;
            readonly System.Diagnostics.Stopwatch sinceCheck = System.Diagnostics.Stopwatch.StartNew();

            public ProcessWatch(int pid, string processName)
            {
                this.pid = pid;
                this.processName = processName;
                handle = OpenProcess(SYNCHRONIZE, false, pid);
            }

            public bool Exited()
            {
                // 拿得到进程句柄时看句柄；拿不到（如直播伴侣以管理员身份运行）时每 3 秒查一次进程列表
                if (handle != IntPtr.Zero) return WaitForSingleObject(handle, 0) == 0;
                if (sinceCheck.Elapsed.TotalSeconds < 3) return false;
                sinceCheck.Restart();
                try
                {
                    return FindMain(processName) != pid;
                }
                catch (Exception)
                {
                    return false;
                }
            }

            public void Dispose()
            {
                if (handle != IntPtr.Zero) CloseHandle(handle);
            }
        }

        // ───────────────────────── 律师：默认麦克风 ─────────────────────────

        static void LawyerLoop()
        {
            string lastProblem = null;
            while (true)
            {
                string openedId = null;
                var sinceCheck = System.Diagnostics.Stopwatch.StartNew();
                try
                {
                    AudioStream.Microphone(
                        (name, id) =>
                        {
                            openedId = id;
                            Status("lawyer", Ok, "在采麦克风：" + name, name);
                            lastProblem = null;
                        },
                        () =>
                        {
                            // 默认录音设备换了（插上耳机麦克风、在声音设置里改了），旧设备不一定报错，每 3 秒看一次，换了就重开
                            if (sinceCheck.Elapsed.TotalSeconds < 3) return true;
                            sinceCheck.Restart();
                            string now = Devices.DefaultCaptureId();
                            if (now == openedId) return true;
                            log.WriteLine("默认麦克风换了，重新打开");
                            return false;
                        },
                        (data, bytes) => Frame(KindLawyer, data, bytes),
                        true);
                }
                catch (Exception e)
                {
                    lastProblem = Report("lawyer", lastProblem, MicrophoneProblem(e) + "，2 秒后重试");
                    Idle(KindLawyer, RetryMs);
                }
            }
        }

        static string MicrophoneProblem(Exception e)
        {
            switch ((uint)e.HResult)
            {
                case 0x80070490: // E_NOTFOUND：没有默认录音设备
                    return "找不到麦克风：插上麦克风，或在 Windows 设置 → 系统 → 声音 → 输入里选一个";
                case 0x80070005: // E_ACCESSDENIED：隐私设置不让用麦克风
                    return "Windows 不让程序用麦克风：设置 → 隐私和安全性 → 麦克风，打开「麦克风访问权限」和「让桌面应用访问你的麦克风」";
                case 0x88890004: // AUDCLNT_E_DEVICE_INVALIDATED：设备拔掉或停用了
                    return "麦克风断开了：插回去，或在 Windows 设置 → 系统 → 声音 → 输入里换一个";
                case 0x8889000A: // AUDCLNT_E_DEVICE_IN_USE：被别的程序独占
                    return "麦克风被别的程序独占：关掉那个程序，或在声音设置里这支麦克风的属性 → 高级，关掉「允许应用程序独占控制该设备」";
                default:
                    return "麦克风采集出错：" + AudioStream.Describe(e);
            }
        }

        // ───────────────────────── 输出 ─────────────────────────

        // 这一路暂时采不到（等直播伴侣打开、等麦克风插上）：等 ms 毫秒，期间按真实时间往这一路写静音，
        // 补到这一路上次写出音频的那一刻为止（查进程列表、重试花掉的时间也补上），语音识别的时间接得上，
        // 说到一半断掉的那句话也会因为静音而定稿。
        static void Idle(byte kind, int ms)
        {
            var silence = new byte[AudioStream.SampleRate * 2];
            var clock = System.Diagnostics.Stopwatch.StartNew();
            while (clock.ElapsedMilliseconds < ms)
            {
                Thread.Sleep(100);
                long since;
                lock (OutGate) since = System.Diagnostics.Stopwatch.GetTimestamp() - lastAudioAt[kind];
                // 最多补 1 秒：之前隔得再久（如刚启动），也不往识别里一下塞一大段
                int samples = (int)Math.Min(AudioStream.SampleRate, since * AudioStream.SampleRate / System.Diagnostics.Stopwatch.Frequency);
                if (samples > 0) Frame(kind, silence, samples * 2);
            }
        }

        // 出错状态只在原因变了时报一次，免得每 2 秒重试都刷一遍。返回这次报的原因。
        static string Report(string channel, string lastProblem, string problem)
        {
            if (problem != lastProblem) Status(channel, Error, problem);
            return problem;
        }

        // level 是状态指示的级别：Ok 正常、Warning 提醒（不算故障，如连麦者一路长时间没声音）、Error 出错。
        // ok 字段照旧写（level 为 Ok 时 true），给只认 ok 的旧版核心程序。
        // device 是律师一路在采的麦克风名（#48），核心程序的「长时间没出字」提醒里用；没有就不写这个字段。
        static void Status(string channel, string level, string message, string device = null)
        {
            log.WriteLine("{0}：{1}", channel == "caller" ? "连麦者一路" : "律师一路", message);
            string json = string.Format("{{\"channel\":\"{0}\",\"ok\":{1},\"level\":\"{2}\",\"message\":\"{3}\"{4}}}",
                channel, level == Ok ? "true" : "false", level, Escape(message),
                device == null ? "" : ",\"device\":\"" + Escape(device) + "\"");
            byte[] body = Encoding.UTF8.GetBytes(json);
            lock (OutGate)
            {
                lastStatus[channel] = body;
                Frame(KindStatus, body, body.Length);
            }
        }

        static void Frame(byte kind, byte[] data, int bytes)
        {
            var header = new byte[5];
            header[0] = kind;
            BitConverter.GetBytes(bytes).CopyTo(header, 1);
            lock (OutGate)
            {
                // 这一路的音频写到了这一刻，Idle 从这里补静音。没接上 iPad 时丢掉的也算写过，接上后不补旧的
                if (kind == KindCaller || kind == KindLawyer) lastAudioAt[kind] = System.Diagnostics.Stopwatch.GetTimestamp();
                if (output == null) return;
                try
                {
                    output.Write(header, 0, 5);
                    output.Write(data, 0, bytes);
                    output.Flush();
                }
                catch (IOException)
                {
                    // 核心程序退出了，管道断了
                    if (!toIpad) Environment.Exit(0);
                    // iPad 断开了或收不动了：IpadLoop 看到 output 空了就重连
                    output = null;
                }
            }
        }

        static long[] InitialAudioAt()
        {
            long now = System.Diagnostics.Stopwatch.GetTimestamp();
            return new[] { now, now, now };
        }

        static string Escape(string text)
        {
            var sb = new StringBuilder();
            foreach (char c in text)
            {
                if (c == '"' || c == '\\') sb.Append('\\').Append(c);
                else if (c < 0x20) sb.AppendFormat("\\u{0:x4}", (int)c);
                else sb.Append(c);
            }
            return sb.ToString();
        }

        static int WindowsBuild()
        {
            using (var key = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion"))
            {
                int build;
                return key != null && int.TryParse(Convert.ToString(key.GetValue("CurrentBuildNumber")), out build) ? build : 0;
            }
        }
    }
}
