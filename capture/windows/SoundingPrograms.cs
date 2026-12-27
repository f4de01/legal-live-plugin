// 电脑上哪些程序正在用声音：给人选连麦者的声音从哪个程序采（#88 之后，用户要在B站、抖音、小红书几个平台上开播，不写死一个）。
//
// 看各个播放设备上的音频会话：程序放过声音就有会话，不响时会话也还在。列的是真正出声的那个进程，
// 不是开播软件的主程序：如直播伴侣出声的是它的子进程 MediaSDK_Server.exe。选中它就直接采它，隔了几层子进程也采得到。
//
// 只用 C# 5 语法和 .NET Framework 4.x，以便用 Windows 自带的 csc.exe 编译。

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Management;
using System.Runtime.InteropServices;
using System.Threading;

namespace WindowsCapture
{
    [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionManager2
    {
        void GetAudioSessionControl(IntPtr sessionId, int flags, [MarshalAs(UnmanagedType.IUnknown)] out object control);
        void GetSimpleAudioVolume(IntPtr sessionId, int flags, [MarshalAs(UnmanagedType.IUnknown)] out object volume);
        void GetSessionEnumerator(out IAudioSessionEnumerator sessions);
    }

    [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionEnumerator
    {
        void GetCount(out int count);
        void GetSession(int index, [MarshalAs(UnmanagedType.IUnknown)] out object session);
    }

    // 只用 GetProcessId；前面的方法占住虚表里的位置，不调用。
    [ComImport, Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionControl2
    {
        void GetState(out int state);
        void GetDisplayName(out IntPtr name);
        void SetDisplayName(IntPtr name, IntPtr context);
        void GetIconPath(out IntPtr path);
        void SetIconPath(IntPtr path, IntPtr context);
        void GetGroupingParam(out Guid grouping);
        void SetGroupingParam(IntPtr grouping, IntPtr context);
        void RegisterAudioSessionNotification(IntPtr events);
        void UnregisterAudioSessionNotification(IntPtr events);
        void GetSessionIdentifier(out IntPtr id);
        void GetSessionInstanceIdentifier(out IntPtr id);
        [PreserveSig] int GetProcessId(out uint processId);
    }

    [ComImport, Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioMeterInformation
    {
        void GetPeakValue(out float peak);
    }

    sealed class SoundingProgram
    {
        // 进程名，如 MediaSDK_Server.exe；同名的几个进程合成一条。
        public string Name;
        // 打开它的程序，和它同名或查不到时为空。
        public string Parent;
        // 听的这一会儿里最响的一下，0 到 1。
        public float Peak;

        public override string ToString()
        {
            // 0.003 约 -50 dBFS，和「有声」的门槛（LiveCapture.cs 的 SoundAmplitude）同一个数
            return Name + (Parent.Length > 0 ? "（由 " + Parent + " 打开）" : "") + (Peak >= 0.003f ? "  ← 正在响" : "");
        }
    }

    static class SoundingPrograms
    {
        const int ActiveDevices = 1;
        const int ListenRounds = 10;
        const int RoundMs = 100;

        // 听约 1 秒，列出有音频会话的程序，最响的在前。
        public static List<SoundingProgram> Find()
        {
            var peaks = new Dictionary<int, float>();
            var sessions = OpenSessions();
            try
            {
                for (int round = 0; round < ListenRounds; round++)
                {
                    if (round > 0) Thread.Sleep(RoundMs);
                    foreach (var session in sessions)
                    {
                        float peak = 0;
                        try { ((IAudioMeterInformation)session.Value).GetPeakValue(out peak); }
                        catch (COMException) { } // 听的时候程序退出了
                        float loudest;
                        peaks.TryGetValue(session.Key, out loudest);
                        peaks[session.Key] = Math.Max(loudest, peak);
                    }
                }
            }
            finally
            {
                foreach (var session in sessions) Marshal.ReleaseComObject(session.Value);
            }

            var found = new Dictionary<string, SoundingProgram>(StringComparer.OrdinalIgnoreCase);
            foreach (var entry in peaks)
            {
                string name = NameOf(entry.Key);
                if (name.Length == 0) continue;
                SoundingProgram program;
                if (!found.TryGetValue(name, out program))
                {
                    string parent = NameOf(ParentOf(entry.Key));
                    if (string.Equals(parent, name, StringComparison.OrdinalIgnoreCase) || string.Equals(parent, "explorer.exe", StringComparison.OrdinalIgnoreCase)) parent = "";
                    program = new SoundingProgram { Name = name, Parent = parent };
                    found[name] = program;
                }
                program.Peak = Math.Max(program.Peak, entry.Value);
            }
            return found.Values.OrderByDescending(p => p.Peak).ThenBy(p => p.Name).ToList();
        }

        // 所有播放设备上的会话：开播软件不一定放到默认设备。系统提示音（进程号 0）和本工具自己不要。
        static List<KeyValuePair<int, object>> OpenSessions()
        {
            var sessions = new List<KeyValuePair<int, object>>();
            var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorComObject();
            IMMDeviceCollection devices;
            enumerator.EnumAudioEndpoints(Devices.eRender, ActiveDevices, out devices);
            int deviceCount;
            devices.GetCount(out deviceCount);
            int self = Process.GetCurrentProcess().Id;
            for (int d = 0; d < deviceCount; d++)
            {
                try
                {
                    IMMDevice device;
                    devices.Item(d, out device);
                    object manager;
                    device.Activate(typeof(IAudioSessionManager2).GUID, Devices.CLSCTX_ALL, IntPtr.Zero, out manager);
                    IAudioSessionEnumerator list;
                    ((IAudioSessionManager2)manager).GetSessionEnumerator(out list);
                    int count;
                    list.GetCount(out count);
                    for (int i = 0; i < count; i++)
                    {
                        object session;
                        list.GetSession(i, out session);
                        uint pid;
                        if (((IAudioSessionControl2)session).GetProcessId(out pid) >= 0 && pid != 0 && pid != self)
                            sessions.Add(new KeyValuePair<int, object>((int)pid, session));
                    }
                }
                catch (COMException)
                {
                    // 这个设备刚拔掉或打不开：看别的设备
                }
            }
            return sessions;
        }

        // 进程名带 .exe；已经退出或查不到时为空。
        static string NameOf(int pid)
        {
            if (pid == 0) return "";
            try
            {
                using (var process = Process.GetProcessById(pid)) return process.ProcessName + ".exe";
            }
            catch (Exception)
            {
                return "";
            }
        }

        static int ParentOf(int pid)
        {
            using (var searcher = new ManagementObjectSearcher("SELECT ParentProcessId FROM Win32_Process WHERE ProcessId = " + pid))
            using (var rows = searcher.Get())
            {
                foreach (ManagementObject row in rows) return (int)(uint)row["ParentProcessId"];
            }
            return 0;
        }
    }
}
