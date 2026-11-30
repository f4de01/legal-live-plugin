// 检查点 1W：在 Windows 上找出直播伴侣连麦时，连麦者的声音从哪个进程发出、能否按进程单独采到。
//
// 用 Windows 的按进程采集接口（process loopback，Windows 10 20348 以上）：
//   - 测试 A：排除本工具自身、采其余全部系统声音，作为对照；
//   - 列出系统里正在出声的 Windows 音频会话（audio session）各属于哪个进程；
//   - 测试 B：按进程名关键词找出直播相关进程，连同它们的子进程、以及有音频会话的进程，逐个按「连子进程树」采几秒。
// 接口只有「包含进程树」「排除进程树」两种模式，不能只采一个进程而不带它的子进程；
// 没有子进程的进程，树采就是单采。有子进程的进程靠对照子进程的结果推断声音是不是它自己发的。
//
// 只用 C# 5 语法和 .NET Framework 4.x，以便用 Windows 自带的 csc.exe 编译（见 verify-capture.cmd），
// 之后的 Windows 实时两路采集工具可以直接复用 ProcessLoopback 一节。

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32;

namespace VerifyCaptureW
{
    // ───────────────────────── 按进程采集（process loopback） ─────────────────────────

    [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioClient
    {
        void Initialize(int shareMode, uint streamFlags, long hnsBufferDuration, long hnsPeriodicity, IntPtr pFormat, IntPtr audioSessionGuid);
        void GetBufferSize(out uint numBufferFrames);
        void GetStreamLatency(out long latency);
        void GetCurrentPadding(out uint numPaddingFrames);
        [PreserveSig] int IsFormatSupported(int shareMode, IntPtr pFormat, out IntPtr closestMatch);
        void GetMixFormat(out IntPtr deviceFormat);
        void GetDevicePeriod(out long defaultDevicePeriod, out long minimumDevicePeriod);
        void Start();
        void Stop();
        void Reset();
        void SetEventHandle(IntPtr eventHandle);
        void GetService([MarshalAs(UnmanagedType.LPStruct)] Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
    }

    [ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioCaptureClient
    {
        void GetBuffer(out IntPtr data, out uint numFramesToRead, out uint flags, out ulong devicePosition, out ulong qpcPosition);
        void ReleaseBuffer(uint numFramesRead);
        void GetNextPacketSize(out uint numFramesInNextPacket);
    }

    [ComImport, Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IActivateAudioInterfaceAsyncOperation
    {
        void GetActivateResult(out int activateResult, [MarshalAs(UnmanagedType.IUnknown)] out object activatedInterface);
    }

    [ComImport, Guid("41D949AB-9862-444A-80F6-C261334DA5EB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IActivateAudioInterfaceCompletionHandler
    {
        void ActivateCompleted(IActivateAudioInterfaceAsyncOperation activateOperation);
    }

    // ActivateAudioInterfaceAsync 要求完成回调是 agile 对象，否则激活直接失败。
    [ComImport, Guid("94ea2b94-e9cc-49e0-c0ff-ee64ca8f5b90"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAgileObject
    {
    }

    sealed class ActivationHandler : IActivateAudioInterfaceCompletionHandler, IAgileObject
    {
        public readonly ManualResetEvent Done = new ManualResetEvent(false);

        public void ActivateCompleted(IActivateAudioInterfaceAsyncOperation activateOperation)
        {
            Done.Set();
        }
    }

    public enum LoopbackMode
    {
        // 采目标进程连同它的子进程树。
        IncludeTree = 0,
        // 采目标进程树以外的全部系统声音。
        ExcludeTree = 1,
    }

    public sealed class CaptureResult
    {
        public byte[] Pcm;
        public string Error;
    }

    public static class ProcessLoopback
    {
        public const int SampleRate = 16000;

        const string ProcessLoopbackDevice = "VAD\\Process_Loopback";
        static readonly Guid IID_IAudioClient = typeof(IAudioClient).GUID;
        static readonly Guid IID_IAudioCaptureClient = typeof(IAudioCaptureClient).GUID;

        const uint AUDCLNT_STREAMFLAGS_LOOPBACK = 0x00020000;
        const uint AUDCLNT_STREAMFLAGS_EVENTCALLBACK = 0x00040000;
        const uint AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY = 0x08000000;
        const uint AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM = 0x80000000;
        const uint AUDCLNT_BUFFERFLAGS_SILENT = 0x2;
        const ushort VT_BLOB = 65;

        [DllImport("Mmdevapi.dll", ExactSpelling = true, PreserveSig = false)]
        static extern void ActivateAudioInterfaceAsync(
            [MarshalAs(UnmanagedType.LPWStr)] string deviceInterfacePath,
            [MarshalAs(UnmanagedType.LPStruct)] Guid riid,
            IntPtr activationParams,
            IActivateAudioInterfaceCompletionHandler completionHandler,
            out IActivateAudioInterfaceAsyncOperation activationOperation);

        // 按进程采 seconds 秒，统一成 16kHz、16 位、单声道的裸 PCM（由系统做重采样和混成单声道）。
        public static CaptureResult Capture(int processId, LoopbackMode mode, double seconds)
        {
            IAudioClient client = null;
            IAudioCaptureClient capture = null;
            IntPtr format = IntPtr.Zero;
            var result = new CaptureResult();
            try
            {
                client = Activate(processId, mode);

                format = Marshal.AllocHGlobal(18);
                // WAVEFORMATEX：PCM，单声道，16000Hz，16 位
                Marshal.WriteInt16(format, 0, 1);
                Marshal.WriteInt16(format, 2, 1);
                Marshal.WriteInt32(format, 4, SampleRate);
                Marshal.WriteInt32(format, 8, SampleRate * 2);
                Marshal.WriteInt16(format, 12, 2);
                Marshal.WriteInt16(format, 14, 16);
                Marshal.WriteInt16(format, 16, 0);

                client.Initialize(0,
                    AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK |
                    AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                    2000000, 0, format, IntPtr.Zero);

                using (var ready = new AutoResetEvent(false))
                using (var pcm = new MemoryStream())
                {
                    client.SetEventHandle(ready.SafeWaitHandle.DangerousGetHandle());
                    object service;
                    client.GetService(IID_IAudioCaptureClient, out service);
                    capture = (IAudioCaptureClient)service;

                    var copy = new byte[SampleRate * 2];
                    var clock = Stopwatch.StartNew();
                    client.Start();
                    while (clock.Elapsed.TotalSeconds < seconds)
                    {
                        ready.WaitOne(100);
                        uint packet;
                        capture.GetNextPacketSize(out packet);
                        while (packet > 0)
                        {
                            IntPtr data;
                            uint frames, flags;
                            ulong devicePosition, qpcPosition;
                            capture.GetBuffer(out data, out frames, out flags, out devicePosition, out qpcPosition);
                            int bytes = (int)frames * 2;
                            if (copy.Length < bytes) copy = new byte[bytes];
                            if ((flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0) Array.Clear(copy, 0, bytes);
                            else Marshal.Copy(data, copy, 0, bytes);
                            pcm.Write(copy, 0, bytes);
                            capture.ReleaseBuffer(frames);
                            capture.GetNextPacketSize(out packet);
                        }
                    }
                    client.Stop();
                    result.Pcm = pcm.ToArray();
                }
            }
            catch (Exception e)
            {
                result.Error = Describe(e);
                if (result.Pcm == null) result.Pcm = new byte[0];
            }
            finally
            {
                if (format != IntPtr.Zero) Marshal.FreeHGlobal(format);
                if (capture != null) Marshal.ReleaseComObject(capture);
                if (client != null) Marshal.ReleaseComObject(client);
            }
            return result;
        }

        static IAudioClient Activate(int processId, LoopbackMode mode)
        {
            // AUDIOCLIENT_ACTIVATION_PARAMS：类型 = PROCESS_LOOPBACK(1)，目标进程号，模式
            IntPtr parameters = Marshal.AllocHGlobal(12);
            // PROPVARIANT：vt = VT_BLOB，blob 的长度在偏移 8，指针紧随其后（按指针宽度对齐）
            int propVariantSize = 8 + 2 * IntPtr.Size;
            IntPtr propVariant = Marshal.AllocHGlobal(propVariantSize);
            // 超时时激活可能还在读这两块内存，宁可不释放（一次性工具，漏几十字节无妨）
            bool pending = false;
            try
            {
                Marshal.WriteInt32(parameters, 0, 1);
                Marshal.WriteInt32(parameters, 4, processId);
                Marshal.WriteInt32(parameters, 8, (int)mode);
                for (int i = 0; i < propVariantSize; i++) Marshal.WriteByte(propVariant, i, 0);
                Marshal.WriteInt16(propVariant, 0, (short)VT_BLOB);
                Marshal.WriteInt32(propVariant, 8, 12);
                Marshal.WriteIntPtr(propVariant, 8 + IntPtr.Size, parameters);

                var handler = new ActivationHandler();
                IActivateAudioInterfaceAsyncOperation operation;
                ActivateAudioInterfaceAsync(ProcessLoopbackDevice, IID_IAudioClient, propVariant, handler, out operation);
                try
                {
                    if (!handler.Done.WaitOne(10000))
                    {
                        pending = true;
                        throw new TimeoutException("激活按进程采集超过 10 秒没有完成");
                    }
                    int hr;
                    object activated;
                    operation.GetActivateResult(out hr, out activated);
                    if (hr < 0) Marshal.ThrowExceptionForHR(hr);
                    return (IAudioClient)activated;
                }
                finally
                {
                    Marshal.ReleaseComObject(operation);
                }
            }
            finally
            {
                if (!pending)
                {
                    Marshal.FreeHGlobal(propVariant);
                    Marshal.FreeHGlobal(parameters);
                }
            }
        }

        static string Describe(Exception e)
        {
            return string.Format("{0} (0x{1:X8}): {2}", e.GetType().Name, e.HResult, e.Message.Trim());
        }
    }

    // ───────────────────────── 正在出声的 Windows 音频会话 ─────────────────────────

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    class MMDeviceEnumeratorComObject
    {
    }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator
    {
        void EnumAudioEndpoints(int dataFlow, int stateMask, out IMMDeviceCollection devices);
    }

    [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceCollection
    {
        void GetCount(out int count);
        void Item(int index, out IMMDevice device);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDevice
    {
        void Activate([MarshalAs(UnmanagedType.LPStruct)] Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object instance);
        void OpenPropertyStore(int access, out IPropertyStore properties);
        void GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
        void GetState(out int state);
    }

    [StructLayout(LayoutKind.Sequential)]
    struct PropertyKey
    {
        public Guid FormatId;
        public int PropertyId;
    }

    [ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPropertyStore
    {
        void GetCount(out int count);
        void GetAt(int index, out PropertyKey key);
        void GetValue(ref PropertyKey key, IntPtr value);
    }

    [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionManager2
    {
        void GetAudioSessionControl(IntPtr sessionGuid, int streamFlags, out IntPtr sessionControl);
        void GetSimpleAudioVolume(IntPtr sessionGuid, int streamFlags, out IntPtr audioVolume);
        void GetSessionEnumerator(out IAudioSessionEnumerator sessionEnum);
    }

    [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionEnumerator
    {
        void GetCount(out int count);
        void GetSession(int index, out IAudioSessionControl2 session);
    }

    [ComImport, Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionControl2
    {
        // IAudioSessionControl
        void GetState(out int state);
        void GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string name);
        void SetDisplayName(IntPtr value, IntPtr eventContext);
        void GetIconPath(IntPtr path);
        void SetIconPath(IntPtr value, IntPtr eventContext);
        void GetGroupingParam(IntPtr groupingParam);
        void SetGroupingParam(IntPtr groupingParam, IntPtr eventContext);
        void RegisterAudioSessionNotification(IntPtr client);
        void UnregisterAudioSessionNotification(IntPtr client);
        // IAudioSessionControl2
        void GetSessionIdentifier(IntPtr id);
        void GetSessionInstanceIdentifier(IntPtr id);
        void GetProcessId(out int processId);
    }

    [ComImport, Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioMeterInformation
    {
        void GetPeakValue(out float peak);
    }

    public sealed class AudioSession
    {
        public string Device;
        public int ProcessId;
        public string State;
        // 会话已结束（进程关掉了声音流），不再列为候选
        public bool Expired;
        public float Peak;
    }

    public static class AudioSessions
    {
        static readonly Guid IID_IAudioSessionManager2 = typeof(IAudioSessionManager2).GUID;
        const int eRender = 0;
        const int DEVICE_STATE_ACTIVE = 1;
        const int CLSCTX_ALL = 23;
        const int AudioSessionStateActive = 1;
        const int AudioSessionStateExpired = 2;

        [DllImport("ole32.dll")]
        static extern int PropVariantClear(IntPtr value);

        // 列出所有在用的播放设备上的音频会话；Peak 是在 sampleSeconds 秒里多次读到的最大电平（0~1）。
        public static List<AudioSession> List(double sampleSeconds)
        {
            var sessions = new List<AudioSession>();
            var meters = new List<IAudioSessionControl2>();
            // 用到的 COM 对象最后统一释放
            var held = new List<object>();
            try
            {
                var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorComObject();
                held.Add(enumerator);
                IMMDeviceCollection devices;
                enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE, out devices);
                held.Add(devices);
                int deviceCount;
                devices.GetCount(out deviceCount);
                for (int d = 0; d < deviceCount; d++)
                {
                    IMMDevice device;
                    devices.Item(d, out device);
                    held.Add(device);
                    string deviceName = FriendlyName(device);
                    object managerObject;
                    device.Activate(IID_IAudioSessionManager2, CLSCTX_ALL, IntPtr.Zero, out managerObject);
                    held.Add(managerObject);
                    IAudioSessionEnumerator list;
                    ((IAudioSessionManager2)managerObject).GetSessionEnumerator(out list);
                    held.Add(list);
                    int count;
                    list.GetCount(out count);
                    for (int i = 0; i < count; i++)
                    {
                        IAudioSessionControl2 control;
                        list.GetSession(i, out control);
                        held.Add(control);
                        int state, pid;
                        control.GetState(out state);
                        control.GetProcessId(out pid);
                        sessions.Add(new AudioSession
                        {
                            Device = deviceName,
                            ProcessId = pid,
                            State = state == AudioSessionStateActive ? "播放中" : state == AudioSessionStateExpired ? "已结束" : "未播放",
                            Expired = state == AudioSessionStateExpired,
                        });
                        meters.Add(control);
                    }
                }

                var clock = Stopwatch.StartNew();
                while (clock.Elapsed.TotalSeconds < sampleSeconds)
                {
                    for (int i = 0; i < meters.Count; i++)
                    {
                        var meter = meters[i] as IAudioMeterInformation;
                        if (meter == null) continue;
                        float peak;
                        meter.GetPeakValue(out peak);
                        if (peak > sessions[i].Peak) sessions[i].Peak = peak;
                    }
                    Thread.Sleep(50);
                }
                return sessions;
            }
            finally
            {
                // 同一个 RCW 可能被加入两次（QI 回同一对象），只放一次
                foreach (var o in held.Distinct())
                {
                    if (o != null && Marshal.IsComObject(o)) Marshal.ReleaseComObject(o);
                }
            }
        }

        static string FriendlyName(IMMDevice device)
        {
            // PKEY_Device_FriendlyName
            var key = new PropertyKey { FormatId = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), PropertyId = 14 };
            IntPtr value = Marshal.AllocHGlobal(8 + 2 * IntPtr.Size);
            IPropertyStore store = null;
            for (int i = 0; i < 8 + 2 * IntPtr.Size; i++) Marshal.WriteByte(value, i, 0);
            try
            {
                device.OpenPropertyStore(0, out store);
                store.GetValue(ref key, value);
                // VT_LPWSTR = 31
                if (Marshal.ReadInt16(value) == 31) return Marshal.PtrToStringUni(Marshal.ReadIntPtr(value, 8));
            }
            catch (Exception)
            {
            }
            finally
            {
                PropVariantClear(value);
                Marshal.FreeHGlobal(value);
                if (store != null) Marshal.ReleaseComObject(store);
            }
            string id;
            device.GetId(out id);
            return id;
        }
    }

    // ───────────────────────── 音量分析与 wav ─────────────────────────

    public sealed class Loudness
    {
        public int Seconds;
        public int Peak;
        public int LoudSeconds;
        // 每秒一格：# 有声，. 很轻，_ 全零
        public string Bar;

        public bool Heard { get { return LoudSeconds > 0; } }

        // 与 Mac 检查点一致：每秒算一次均方根，达到 100（满幅 32767）算有声。
        public static Loudness Of(byte[] pcm, int sampleRate)
        {
            var result = new Loudness();
            var bar = new StringBuilder();
            int samples = pcm.Length / 2;
            for (int start = 0; start < samples; start += sampleRate)
            {
                int end = Math.Min(samples, start + sampleRate);
                double sum = 0;
                for (int i = start; i < end; i++)
                {
                    int v = BitConverter.ToInt16(pcm, i * 2);
                    int a = Math.Abs(v);
                    if (a > result.Peak) result.Peak = a;
                    sum += (double)v * v;
                }
                double rms = Math.Sqrt(sum / (end - start));
                result.Seconds++;
                if (rms >= 100) { result.LoudSeconds++; bar.Append('#'); }
                else if (rms > 0) bar.Append('.');
                else bar.Append('_');
            }
            result.Bar = bar.Length == 0 ? "-" : bar.ToString();
            return result;
        }
    }

    public static class Wav
    {
        public static void Write(string path, byte[] pcm, int sampleRate)
        {
            using (var w = new BinaryWriter(File.Create(path)))
            {
                w.Write(Encoding.ASCII.GetBytes("RIFF"));
                w.Write(36 + pcm.Length);
                w.Write(Encoding.ASCII.GetBytes("WAVEfmt "));
                w.Write(16);
                w.Write((short)1);
                w.Write((short)1);
                w.Write(sampleRate);
                w.Write(sampleRate * 2);
                w.Write((short)2);
                w.Write((short)16);
                w.Write(Encoding.ASCII.GetBytes("data"));
                w.Write(pcm.Length);
                w.Write(pcm);
            }
        }
    }

    // ───────────────────────── 进程表 ─────────────────────────

    public sealed class ProcessInfo
    {
        public int Id;
        public int ParentId;
        public string Name;
        public string Path;
        public readonly List<ProcessInfo> Children = new List<ProcessInfo>();
        // 为什么列为候选：关键词、关键词进程的子进程、有音频会话
        public readonly List<string> Reasons = new List<string>();
        // 连子进程树采到的音量；没采（超出候选上限）时为 null
        public Loudness TreeLoudness;
        public string Error;

        public bool Measured { get { return TreeLoudness != null && Error == null; } }
        public bool HeardInTree { get { return Measured && TreeLoudness.Heard; } }
    }

    public static class Reason
    {
        public const string Keyword = "关键词";
        public const string Child = "子进程";
        public const string Session = "有音频会话";
    }

    public static class ProcessTable
    {
        public static Dictionary<int, ProcessInfo> Snapshot()
        {
            var table = new Dictionary<int, ProcessInfo>();
            using (var searcher = new ManagementObjectSearcher("SELECT ProcessId, ParentProcessId, Name, ExecutablePath FROM Win32_Process"))
            using (var rows = searcher.Get())
            {
                foreach (ManagementObject row in rows)
                {
                    var p = new ProcessInfo
                    {
                        Id = (int)(uint)row["ProcessId"],
                        ParentId = (int)(uint)row["ParentProcessId"],
                        Name = (string)row["Name"] ?? "",
                        Path = (string)row["ExecutablePath"],
                    };
                    table[p.Id] = p;
                    row.Dispose();
                }
            }
            foreach (var p in table.Values)
            {
                ProcessInfo parent;
                // 父进程号会被复用：PID 0、自己指向自己的不算
                if (p.ParentId != p.Id && p.Id != 0 && table.TryGetValue(p.ParentId, out parent)) parent.Children.Add(p);
            }
            return table;
        }

        public static IEnumerable<ProcessInfo> Descendants(ProcessInfo p)
        {
            foreach (var child in p.Children)
            {
                yield return child;
                foreach (var d in Descendants(child)) yield return d;
            }
        }

        public static string Version(string path)
        {
            if (string.IsNullOrEmpty(path) || !File.Exists(path)) return "未知";
            try
            {
                var v = FileVersionInfo.GetVersionInfo(path);
                string product = string.IsNullOrEmpty(v.ProductName) ? "" : v.ProductName + " ";
                return product + (v.ProductVersion ?? v.FileVersion ?? "未知");
            }
            catch (Exception)
            {
                return "未知";
            }
        }
    }

    // ───────────────────────── 检查点流程 ─────────────────────────

    static class Program
    {
        const double AllSeconds = 20;
        const double PidSeconds = 10;
        const int MaxCandidates = 40;
        // 只认直播伴侣相关的名字；微信等别的软件不默认纳入，免得录到无关的声音
        const string DefaultKeywords = "直播伴侣|douyin|webcast|抖音|mediasdk";

        static StreamWriter report;

        static void Say(string format, params object[] args)
        {
            string line = args.Length == 0 ? format : string.Format(format, args);
            Console.WriteLine(line);
            report.WriteLine(line);
            report.Flush();
        }

        [MTAThread]
        static int Main(string[] args)
        {
            Console.OutputEncoding = new UTF8Encoding(false);
            Console.InputEncoding = Encoding.UTF8;
            string keywords = args.Length > 0 && args[0].Trim().Length > 0 ? args[0] : DefaultKeywords;

            string outDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                "采集验证W-" + DateTime.Now.ToString("yyyyMMdd-HHmmss"));
            Directory.CreateDirectory(outDir);
            report = new StreamWriter(Path.Combine(outDir, "report.txt"), false, new UTF8Encoding(true));
            try
            {
                return Run(keywords, outDir);
            }
            catch (Exception e)
            {
                Say("");
                Say("结论: 未完成。工具出错: {0}", e);
                return 1;
            }
            finally
            {
                report.Dispose();
            }
        }

        static int Run(string keywords, string outDir)
        {
            Say("== 检查点 1W：Windows 按进程采集验证 ==");
            Say("时间: {0}", DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss"));

            int build;
            Say("系统: {0}", WindowsVersion(out build));
            if (build < 20348)
            {
                Say("结论: 不通过。系统版本低于 Windows 10 build 20348，不支持按进程采集音频。");
                return 1;
            }

            Console.WriteLine();
            Console.Write("直播平台（如 抖音、快手、视频号），输入后按回车: ");
            string platform = (Console.ReadLine() ?? "").Trim();
            Say("直播平台: {0}", platform.Length == 0 ? "未填写" : platform);

            Console.WriteLine();
            Console.WriteLine("请确认：测试直播已开、连麦已接通、这台电脑戴着耳机收听、连麦者正在持续说话。");
            Console.Write("准备好后按回车开始（共约 {0} 秒起）...", AllSeconds + 5);
            Console.ReadLine();

            int self = Process.GetCurrentProcess().Id;

            Say("");
            Say("-- 测试 A：采集全部系统声音 {0} 秒（排除本工具自身） --", AllSeconds);
            var all = ProcessLoopback.Capture(self, LoopbackMode.ExcludeTree, AllSeconds);
            var allLoudness = Loudness.Of(all.Pcm, ProcessLoopback.SampleRate);
            if (all.Error != null) Say("采集出错: {0}", all.Error);
            if (all.Pcm.Length > 0) Wav.Write(Path.Combine(outDir, "A-全部系统声音.wav"), all.Pcm, ProcessLoopback.SampleRate);
            Say("录到 {0} 秒，峰值 {1}/32767，有声音的秒数 {2}", allLoudness.Seconds, allLoudness.Peak, allLoudness.LoudSeconds);
            Say("每秒音量（# 有声 . 很轻 _ 全零）: {0}", allLoudness.Bar);

            var table = ProcessTable.Snapshot();

            Say("");
            Say("-- Windows 音频会话（各播放设备上谁开着声音，电平取 2 秒内最大值） --");
            List<AudioSession> sessions;
            try
            {
                // 本工具采集时自己也会挂一个会话，电平和被采的声音一样，列出来只会误导
                sessions = AudioSessions.List(2).Where(s => s.ProcessId != self).ToList();
            }
            catch (Exception e)
            {
                Say("读取音频会话出错: {0}", e.Message);
                sessions = new List<AudioSession>();
            }
            foreach (var s in sessions.OrderBy(s => s.Device).ThenByDescending(s => s.Peak))
            {
                ProcessInfo owner;
                string name = s.ProcessId == 0 ? "（系统提示音）" : table.TryGetValue(s.ProcessId, out owner) ? owner.Name : "（已退出）";
                Say("{0,-6} 电平 {1:0.000}  PID {2,-6} {3,-28} 设备: {4}", s.State, s.Peak, s.ProcessId, name, s.Device);
            }
            if (sessions.Count == 0) Say("（没有）");

            Say("");
            Say("-- 测试 B：所有候选进程同时按「连子进程树」采 {0} 秒，找出是谁在播放连麦者的声音 --", PidSeconds);
            Say("关键词: {0}", keywords);
            var candidates = Candidates(table, sessions, keywords, self);
            if (!candidates.Any(p => p.Reasons.Contains(Reason.Keyword)))
            {
                Say("没有进程名或路径匹配关键词。请在任务管理器「详细信息」里查到直播软件的进程名后重跑: verify-capture.cmd \"名字\"");
            }

            var mains = candidates.Where(p => p.Reasons.Contains(Reason.Keyword) && !HasKeywordAncestor(table, p)).ToList();
            foreach (var p in mains)
            {
                Say("主程序: PID {0} {1}  版本 {2}  路径 {3}", p.Id, p.Name, ProcessTable.Version(p.Path), p.Path ?? "未知");
            }

            // 所有候选同时采，外加同一时段的全部系统声音作对照：连麦者停顿时大家一起无声，结果之间才能互相比较
            Console.WriteLine("  同时采 {0} 个进程，{1} 秒 ...", candidates.Count, PidSeconds);
            var results = new CaptureResult[candidates.Count];
            CaptureResult sameTime = null;
            var threads = new List<Thread>();
            for (int i = 0; i < candidates.Count; i++)
            {
                int slot = i;
                threads.Add(new Thread(() => { results[slot] = ProcessLoopback.Capture(candidates[slot].Id, LoopbackMode.IncludeTree, PidSeconds); }));
            }
            threads.Add(new Thread(() => { sameTime = ProcessLoopback.Capture(self, LoopbackMode.ExcludeTree, PidSeconds); }));
            foreach (var t in threads) t.Start();
            foreach (var t in threads) t.Join();

            for (int i = 0; i < candidates.Count; i++)
            {
                var p = candidates[i];
                p.TreeLoudness = Loudness.Of(results[i].Pcm, ProcessLoopback.SampleRate);
                p.Error = results[i].Error;
                if (p.TreeLoudness.Heard)
                {
                    Wav.Write(Path.Combine(outDir, string.Format("B-进程{0}-{1}.wav", p.Id, SafeFileName(p.Name))), results[i].Pcm, ProcessLoopback.SampleRate);
                }
            }
            var sameTimeLoudness = Loudness.Of(sameTime.Pcm, ProcessLoopback.SampleRate);
            Say("同一时段的全部系统声音: 峰值 {0}，有声秒 {1}/{2}  {3}{4}", sameTimeLoudness.Peak, sameTimeLoudness.LoudSeconds,
                sameTimeLoudness.Seconds, sameTimeLoudness.Bar, sameTime.Error == null ? "" : "  采集出错: " + sameTime.Error);
            if (sameTimeLoudness.LoudSeconds < 3)
            {
                Say("注意: 这段时间里系统声音几乎为零，连麦者可能没在说话，下面的「无声」不可信，请让对方持续说话后重跑。");
            }

            Say("");
            Say("候选进程（树采 = 该进程连同子进程树一起采；单采 = 只采该进程本身）:");
            Say("{0,-6} {1,-6} {2,-28} {3,-4} {4,-6} {5,-6} {6,-20} {7}", "PID", "父PID", "名称", "子进程", "树采峰值", "有声秒", "单采", "列为候选的原因 / 每秒音量");
            foreach (var p in candidates)
            {
                if (p.Error != null)
                {
                    Say("{0,-6} {1,-6} {2,-28} {3,-4} 采集出错: {4}", p.Id, p.ParentId, p.Name, p.Children.Count, p.Error);
                    continue;
                }
                Say("{0,-6} {1,-6} {2,-28} {3,-4} {4,-6} {5,-6} {6,-20} {7}  {8}",
                    p.Id, p.ParentId, p.Name, p.Children.Count, p.TreeLoudness.Peak, p.TreeLoudness.LoudSeconds,
                    SingleVerdict(p), string.Join("、", p.Reasons), p.TreeLoudness.Bar);
            }

            Say("");
            Say("说明: Windows 的按进程采集只有「包含进程树」「排除进程树」两种模式，不能只采一个进程而不带子进程。");
            Say("      没有子进程的进程，树采就是单采；有子进程的进程，若树采有声而所有子进程都采到了、都无声，声音就是它自己发的。");
            Say("      所有候选是同一时段采的；祖先树采无声而子孙有声，说明「包含进程树」没带上那个子孙，单采一栏写作「树采没覆盖到有声的子孙」。");

            Say("");
            Say("== 结论 ==");
            var sources = candidates.Where(IsSource).ToList();
            if (allLoudness.Seconds == 0)
            {
                Say("不通过：采集全部系统声音时没有收到任何音频。{0}", all.Error ?? "");
            }
            else if (allLoudness.Peak == 0)
            {
                Say("不通过：录到的全是零。请确认声音确实从这台电脑播出（耳机或扬声器），然后重跑。");
            }
            else if (allLoudness.LoudSeconds < 3)
            {
                Say("存疑：几乎没有声音。请确认连麦者当时在说话、声音确实从这台电脑的耳机里出来，然后重跑。");
            }
            else
            {
                Say("测试 A 通过：这台电脑上能采到系统声音。请试听 A-全部系统声音.wav，确认里面是连麦者在说话。");
                if (sources.Count > 0)
                {
                    Say("测试 B 通过：出声的进程是 {0}。请试听对应的 B-进程*.wav。",
                        string.Join("、", sources.Select(p => string.Format("PID {0}（{1}，父进程 {2}）", p.Id, p.Name, p.ParentId))));
                }
                else
                {
                    Say("测试 B 未定位到进程：按进程采集暂不可用，需要换关键词重跑，或退回采集全部系统声音。");
                }
                if (mains.Count == 0) Say("按主程序连子进程树采: 没有关键词命中的主程序，无法判断。");
                foreach (var m in mains)
                {
                    string verdict;
                    if (!m.Measured) verdict = "采集出错，无法判断";
                    else if (m.TreeLoudness.Heard) verdict = "有声，够用";
                    else if (HeardDescendants(m).Any())
                        verdict = string.Format("无声，不够用：有声的子孙进程 {0} 不在它的树采里，要锁定更靠近出声进程的那一层",
                            string.Join("、", HeardDescendants(m).Select(d => string.Format("PID {0}（{1}）", d.Id, d.Name))));
                    else verdict = "无声，不够用";
                    Say("按主程序 PID {0}（{1}）连子进程树采: {2}", m.Id, m.Name, verdict);
                }
            }
            Say("");
            Say("结果目录: {0}", outDir);
            Say("请把 report.txt 的要点和结论写到 #25 下；wav 含连麦者的声音，试听确认后请删除。");
            return 0;
        }

        // 候选：关键词命中的进程及其全部子孙，再加上有音频会话、却不在这些进程树里的进程；按树的先后排列。
        static List<ProcessInfo> Candidates(Dictionary<int, ProcessInfo> table, List<AudioSession> sessions, string keywords, int self)
        {
            var words = keywords.Split('|').Select(w => w.Trim().ToLowerInvariant()).Where(w => w.Length > 0).ToList();
            var ordered = new List<ProcessInfo>();
            var seen = new HashSet<int>();
            Action<ProcessInfo, string> add = (p, reason) =>
            {
                if (p.Id == 0 || p.Id == self) return;
                if (!p.Reasons.Contains(reason)) p.Reasons.Add(reason);
                if (seen.Add(p.Id)) ordered.Add(p);
            };

            foreach (var p in table.Values.OrderBy(p => p.Id))
            {
                string haystack = (p.Name + " " + (p.Path ?? "")).ToLowerInvariant();
                if (words.Any(w => haystack.Contains(w))) p.Reasons.Add(Reason.Keyword);
            }
            foreach (var p in table.Values.Where(p => p.Reasons.Contains(Reason.Keyword) && !HasKeywordAncestor(table, p)).OrderBy(p => p.Id))
            {
                add(p, Reason.Keyword);
                foreach (var d in ProcessTable.Descendants(p)) add(d, d.Reasons.Contains(Reason.Keyword) ? Reason.Keyword : Reason.Child);
            }
            foreach (var s in sessions.Where(s => !s.Expired))
            {
                ProcessInfo p;
                if (table.TryGetValue(s.ProcessId, out p)) add(p, Reason.Session);
            }
            if (ordered.Count > MaxCandidates)
            {
                Say("候选进程有 {0} 个，只采前 {1} 个。", ordered.Count, MaxCandidates);
                ordered = ordered.Take(MaxCandidates).ToList();
            }
            return ordered;
        }

        // 这个进程的祖先里有没有关键词进程（有的话它不算主程序，已在那棵树里）。
        static bool HasKeywordAncestor(Dictionary<int, ProcessInfo> table, ProcessInfo p)
        {
            var visited = new HashSet<int> { p.Id };
            var child = p;
            ProcessInfo parent;
            // 只顺着 Snapshot 连上的父子关系走，进程号被复用、指回自己的都不会绕圈
            while (table.TryGetValue(child.ParentId, out parent) && parent.Children.Contains(child) && visited.Add(parent.Id))
            {
                if (parent.Reasons.Contains(Reason.Keyword)) return true;
                child = parent;
            }
            return false;
        }

        // 实测（Windows 11 build 26200）：「包含进程树」采得到直接子进程的声音，采不到孙进程的。
        // 祖先树采无声、子孙却有声时，就是这种情况。
        static IEnumerable<ProcessInfo> HeardDescendants(ProcessInfo p)
        {
            return ProcessTable.Descendants(p).Where(d => d.HeardInTree);
        }

        // 声音是这个进程自己发的：树采有声，子进程全都采到了且都无声。
        static bool IsSource(ProcessInfo p)
        {
            return p.HeardInTree && p.Children.All(c => c.Measured && !c.TreeLoudness.Heard);
        }

        static string SingleVerdict(ProcessInfo p)
        {
            if (p.Children.Count == 0) return p.TreeLoudness.Heard ? "有声（无子进程=树采）" : "无声（无子进程=树采）";
            if (!p.TreeLoudness.Heard) return HeardDescendants(p).Any() ? "无声（树采没覆盖到有声的子孙）" : "无声（树采已无声）";
            if (IsSource(p)) return "有声（子进程都无声）";
            if (p.Children.Any(c => !c.Measured)) return "不确定（有子进程未采到）";
            // 子进程也有声时，分不出它自己有没有同时出声
            return "不确定（子进程有声）";
        }

        static string WindowsVersion(out int build)
        {
            build = 0;
            using (var key = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion"))
            {
                if (key == null) return "未知";
                string buildText = Convert.ToString(key.GetValue("CurrentBuildNumber"));
                int.TryParse(buildText, out build);
                string product = Convert.ToString(key.GetValue("ProductName"));
                // 注册表里 Windows 11 仍写作 Windows 10，按 build 号更正
                if (build >= 22000) product = product.Replace("Windows 10", "Windows 11");
                return string.Format("{0} {1} (build {2}.{3}) / {4}", product, key.GetValue("DisplayVersion"), buildText,
                    key.GetValue("UBR"), Environment.Is64BitOperatingSystem ? "64 位" : "32 位");
            }
        }

        static string SafeFileName(string name)
        {
            foreach (char c in Path.GetInvalidFileNameChars()) name = name.Replace(c, '_');
            return name;
        }
    }
}
