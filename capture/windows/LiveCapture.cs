// Windows 实时两路采集：连麦者一路是直播伴侣主程序连同子进程树播放的声音，律师一路是默认麦克风（#26）。
// 只供工程师在 Windows 上开发测试；律师的 Mac 上换成 Swift 写的同形态小工具（#13）。
//
//   live-capture.exe [--process 直播伴侣.exe]
//
// 标准输出是一串帧，格式见 src/capture/capture.ts：1 字节类型（1 连麦者音频、2 律师音频、3 状态 JSON）、4 字节小端长度、正文。
// 音频是 16kHz、单声道、16 位小端 PCM；状态是 {"channel":"caller"|"lawyer","ok":布尔,"level":"ok"|"warning"|"error","message":"…"}，
// 提醒和出错时 message 写明原因和处理办法；律师一路正常时多带 "device":"<麦克风名>"（#48）。
// 标准错误是给人看的日志。核心程序退出、管道断了，本工具跟着退出。
//
// 按进程采集只读声音，不改变声音的去向，律师照样从耳机里听到连麦者。
// 主程序：进程名是 --process 的、父进程不是同名进程的那个（直播伴侣 13.4.2 主程序下有十几个同名子进程，见检查点 1W）。
// 「包含进程树」实测只带得上直接子进程；直播伴侣出声的 MediaSDK_Server.exe 是主程序的直接子进程。

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Management;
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
        static Stream output;
        static TextWriter log;

        [MTAThread]
        static int Main(string[] args)
        {
            output = Console.OpenStandardOutput();
            log = TextWriter.Synchronized(new StreamWriter(Console.OpenStandardError(), new UTF8Encoding(false)) { AutoFlush = true });
            string processName = "直播伴侣.exe";
            for (int i = 0; i + 1 < args.Length; i++)
            {
                if (args[i] == "--process" && args[i + 1].Trim().Length > 0) processName = args[i + 1].Trim();
            }

            var caller = new Thread(() => Guard("连麦者", () => CallerLoop(processName)));
            var lawyer = new Thread(() => Guard("律师", LawyerLoop));
            caller.Start();
            lawyer.Start();
            caller.Join();
            lawyer.Join();
            return 0;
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
                log.WriteLine("{0}一路的采集线程出错退出：{1}", who, e);
                Environment.Exit(1);
            }
        }

        // ───────────────────────── 连麦者：直播伴侣主程序连子进程树 ─────────────────────────

        static void CallerLoop(string processName)
        {
            int build = WindowsBuild();
            if (build < 20348)
            {
                Status("caller", Error, string.Format("Windows 版本太旧（build {0}），按进程采集要 Windows 10 build 20348 以上：升级 Windows", build));
                Thread.Sleep(Timeout.Infinite);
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
                        "找不到开播软件的进程 {0}：先打开开播软件（如直播伴侣）；开着还这样，在任务管理器「详细信息」里查它的进程名，改 config.local.json 的 capture.processName",
                        processName));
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
            Frame(KindStatus, body, body.Length);
        }

        static void Frame(byte kind, byte[] data, int bytes)
        {
            var header = new byte[5];
            header[0] = kind;
            BitConverter.GetBytes(bytes).CopyTo(header, 1);
            lock (OutGate)
            {
                try
                {
                    output.Write(header, 0, 5);
                    output.Write(data, 0, bytes);
                    output.Flush();
                    // 这一路的音频写到了这一刻，Idle 从这里补静音
                    if (kind != KindStatus) lastAudioAt[kind] = System.Diagnostics.Stopwatch.GetTimestamp();
                }
                catch (IOException)
                {
                    // 核心程序退出了，管道断了
                    Environment.Exit(0);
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
