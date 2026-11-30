// Windows 音频采集的共用部分：按进程采集（process loopback）、麦克风、音频设备。
// 实时两路采集工具（LiveCapture.cs）和检查点 1W 的验证工具（checkpoints/01W-采集验证/VerifyCapture.cs）一起编译它。
//
// 两路都统一成 16kHz、16 位、单声道的 PCM，由系统做重采样和混成单声道（AUTOCONVERTPCM）。
// 只用 C# 5 语法和 .NET Framework 4.x，以便用 Windows 自带的 csc.exe 编译，不用装 .NET SDK。

using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

namespace WindowsCapture
{
    // ───────────────────────── WASAPI 接口 ─────────────────────────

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

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    class MMDeviceEnumeratorComObject
    {
    }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator
    {
        void EnumAudioEndpoints(int dataFlow, int stateMask, out IMMDeviceCollection devices);
        void GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint);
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

    public static class Devices
    {
        public const int eRender = 0;
        public const int eCapture = 1;
        public const int eConsole = 0;
        public const int CLSCTX_ALL = 23;

        [DllImport("ole32.dll")]
        static extern int PropVariantClear(IntPtr value);

        // 现在的默认录音设备的设备号；没有录音设备时为 null。
        public static string DefaultCaptureId()
        {
            IMMDeviceEnumerator enumerator = null;
            IMMDevice device = null;
            try
            {
                enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorComObject();
                enumerator.GetDefaultAudioEndpoint(eCapture, eConsole, out device);
                string id;
                device.GetId(out id);
                return id;
            }
            catch (COMException)
            {
                return null;
            }
            finally
            {
                if (device != null) Marshal.ReleaseComObject(device);
                if (enumerator != null) Marshal.ReleaseComObject(enumerator);
            }
        }

        // 设备在声音设置里显示的名字；读不到时用设备号。
        internal static string FriendlyName(IMMDevice device)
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

    // ───────────────────────── 一路采集流 ─────────────────────────

    public enum LoopbackMode
    {
        // 采目标进程连同它的子进程树。实测（Windows 11 build 26200）只带得上直接子进程，带不上孙进程，见检查点 1W 的 README。
        IncludeTree = 0,
        // 采目标进程树以外的全部系统声音。
        ExcludeTree = 1,
    }

    public static class AudioStream
    {
        public const int SampleRate = 16000;

        const uint AUDCLNT_STREAMFLAGS_LOOPBACK = 0x00020000;
        const uint AUDCLNT_STREAMFLAGS_EVENTCALLBACK = 0x00040000;
        const uint AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY = 0x08000000;
        const uint AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM = 0x80000000;
        const uint AUDCLNT_BUFFERFLAGS_SILENT = 0x2;
        // 系统那边的缓冲（100 纳秒为单位）：1 秒，本工具偶尔慢一下也不丢声音
        const long BufferDuration = 10000000;

        static readonly Guid IID_IAudioClient = typeof(IAudioClient).GUID;
        static readonly Guid IID_IAudioCaptureClient = typeof(IAudioCaptureClient).GUID;
        const string ProcessLoopbackDevice = "VAD\\Process_Loopback";
        const ushort VT_BLOB = 65;

        [DllImport("Mmdevapi.dll", ExactSpelling = true, PreserveSig = false)]
        static extern void ActivateAudioInterfaceAsync(
            [MarshalAs(UnmanagedType.LPWStr)] string deviceInterfacePath,
            [MarshalAs(UnmanagedType.LPStruct)] Guid riid,
            IntPtr activationParams,
            IActivateAudioInterfaceCompletionHandler completionHandler,
            out IActivateAudioInterfaceAsyncOperation activationOperation);

        // 按进程采：processId 连同子进程树（IncludeTree），或它以外的全部系统声音（ExcludeTree）。
        // 一直采到 keepGoing 返回 false；每收到一段 PCM 调一次 onPcm(数据, 字节数)。出错抛异常（COMException 带 HRESULT）。
        public static void ProcessLoopback(int processId, LoopbackMode mode, Func<bool> keepGoing, Action<byte[], int> onPcm, bool padGaps)
        {
            IAudioClient client = ActivateProcessLoopback(processId, mode);
            Run(client, AUDCLNT_STREAMFLAGS_LOOPBACK, keepGoing, onPcm, padGaps);
        }

        // 采默认录音设备（麦克风）。开始采之前回调 onOpened(设备在声音设置里的名字, 设备号)。
        public static void Microphone(Action<string, string> onOpened, Func<bool> keepGoing, Action<byte[], int> onPcm, bool padGaps)
        {
            IMMDeviceEnumerator enumerator = null;
            IMMDevice device = null;
            object activated = null;
            try
            {
                enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorComObject();
                enumerator.GetDefaultAudioEndpoint(Devices.eCapture, Devices.eConsole, out device);
                device.Activate(IID_IAudioClient, Devices.CLSCTX_ALL, IntPtr.Zero, out activated);
                string id;
                device.GetId(out id);
                onOpened(Devices.FriendlyName(device), id);
            }
            finally
            {
                if (device != null) Marshal.ReleaseComObject(device);
                if (enumerator != null) Marshal.ReleaseComObject(enumerator);
            }
            Run((IAudioClient)activated, 0, keepGoing, onPcm, padGaps);
        }

        // 跑一路采集流，直到 keepGoing 返回 false。padGaps：系统有一阵子不给数据（如被采的进程没在出声）时，
        // 按真实时间补上静音，下游拿到的样本数始终跟得上时间，语音识别才判断得出一句话说完了。
        static void Run(IAudioClient client, uint extraFlags, Func<bool> keepGoing, Action<byte[], int> onPcm, bool padGaps)
        {
            IAudioCaptureClient capture = null;
            IntPtr format = Marshal.AllocHGlobal(18);
            try
            {
                // WAVEFORMATEX：PCM，单声道，16000Hz，16 位
                Marshal.WriteInt16(format, 0, 1);
                Marshal.WriteInt16(format, 2, 1);
                Marshal.WriteInt32(format, 4, SampleRate);
                Marshal.WriteInt32(format, 8, SampleRate * 2);
                Marshal.WriteInt16(format, 12, 2);
                Marshal.WriteInt16(format, 14, 16);
                Marshal.WriteInt16(format, 16, 0);

                client.Initialize(0,
                    extraFlags | AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                    BufferDuration, 0, format, IntPtr.Zero);

                using (var ready = new AutoResetEvent(false))
                {
                    client.SetEventHandle(ready.SafeWaitHandle.DangerousGetHandle());
                    object service;
                    client.GetService(IID_IAudioCaptureClient, out service);
                    capture = (IAudioCaptureClient)service;

                    var copy = new byte[SampleRate * 2];
                    long written = 0;
                    var clock = Stopwatch.StartNew();
                    client.Start();
                    try
                    {
                        while (keepGoing())
                        {
                            ready.WaitOne(100);
                            bool got = false;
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
                                capture.ReleaseBuffer(frames);
                                onPcm(copy, bytes);
                                written += frames;
                                got = true;
                                capture.GetNextPacketSize(out packet);
                            }
                            // 只在没收到数据的时候补：正说着话时不往中间插静音
                            if (padGaps && !got)
                            {
                                long gap = (long)(clock.Elapsed.TotalSeconds * SampleRate) - written;
                                if (gap > SampleRate / 5)
                                {
                                    int samples = (int)Math.Min(gap, SampleRate);
                                    Array.Clear(copy, 0, samples * 2);
                                    onPcm(copy, samples * 2);
                                    written += samples;
                                }
                            }
                        }
                    }
                    finally
                    {
                        try { client.Stop(); } catch (Exception) { }
                    }
                }
            }
            finally
            {
                Marshal.FreeHGlobal(format);
                if (capture != null) Marshal.ReleaseComObject(capture);
                Marshal.ReleaseComObject(client);
            }
        }

        static IAudioClient ActivateProcessLoopback(int processId, LoopbackMode mode)
        {
            // AUDIOCLIENT_ACTIVATION_PARAMS：类型 = PROCESS_LOOPBACK(1)，目标进程号，模式
            IntPtr parameters = Marshal.AllocHGlobal(12);
            // PROPVARIANT：vt = VT_BLOB，blob 的长度在偏移 8，指针紧随其后（按指针宽度对齐）
            int propVariantSize = 8 + 2 * IntPtr.Size;
            IntPtr propVariant = Marshal.AllocHGlobal(propVariantSize);
            // 超时时激活可能还在读这两块内存，宁可不释放（只在激活卡住时漏几十字节）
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

        public static string Describe(Exception e)
        {
            return string.Format("{0} (0x{1:X8}): {2}", e.GetType().Name, e.HResult, e.Message.Trim());
        }
    }

    // ───────────────────────── 采固定时长（检查点用） ─────────────────────────

    public sealed class CaptureResult
    {
        public byte[] Pcm;
        public string Error;
    }

    public static class ProcessLoopback
    {
        public const int SampleRate = AudioStream.SampleRate;

        // 按进程采 seconds 秒，统一成 16kHz、16 位、单声道的裸 PCM。不补静音：检查点要看系统到底给了多少数据。
        public static CaptureResult Capture(int processId, LoopbackMode mode, double seconds)
        {
            var result = new CaptureResult();
            using (var pcm = new MemoryStream())
            {
                try
                {
                    var clock = Stopwatch.StartNew();
                    AudioStream.ProcessLoopback(processId, mode, () => clock.Elapsed.TotalSeconds < seconds, (data, bytes) => pcm.Write(data, 0, bytes), false);
                }
                catch (Exception e)
                {
                    result.Error = AudioStream.Describe(e);
                }
                result.Pcm = pcm.ToArray();
            }
            return result;
        }
    }
}
