// 经数据线连到 iPad 上本 App 正在等的端口（#88）。
//
// 官网版 iTunes 装的 Apple Mobile Device Service 在本机 127.0.0.1:27015 上等着，照 usbmux 协议问它要设备列表、
// 请它接通 iPad 上的一个端口；接通之后这个连接就是一条直达 iPad 的字节流。只连本机回环地址，声音走数据线：
// 不用 Wi-Fi，不用放行防火墙，也不经过代理。
//
// 协议：每条消息是 16 字节的头（小端：整条的长度、版本 1、类型 8 表示 plist、编号），后面跟 XML plist。
//   ListDevices → { DeviceList: [ { DeviceID, Properties: { ConnectionType: "USB" | "Network", … } } ] }
//   Connect { DeviceID, PortNumber（端口号高低字节对调） } → { MessageType: "Result", Number: 0 成功、2 设备不在、3 端口没人听 }
//
// 只用 C# 5 语法和 .NET Framework 4.x，以便用 Windows 自带的 csc.exe 编译。

using System;
using System.Collections.Generic;
using System.IO;
using System.Net.Sockets;
using System.Text;
using System.Xml;

namespace WindowsCapture
{
    // 没连上 iPad：Message 写明原因和处理办法，给人看。
    sealed class UsbLinkException : Exception
    {
        public UsbLinkException(string message) : base(message) { }
    }

    static class UsbLink
    {
        const int MessagePlist = 8;
        const int HeaderBytes = 16;
        // 一条回话最长多少字节：超过的不是 usbmux 的回话
        const int MaxReply = 1 << 20;
        const int TimeoutMs = 5000;
        const int ResultOk = 0;
        const int ResultRefused = 3;

        // 挨个试数据线上的设备（iPhone 也可能插着），返回接通了 port 的那条连接。一台都没接通时抛 UsbLinkException。
        public static Socket Connect(string muxHost, int muxPort, int port)
        {
            List<int> devices;
            using (Socket mux = Open(muxHost, muxPort))
            {
                devices = UsbDevices(Ask(mux, "ListDevices", ""));
            }
            if (devices.Count == 0) throw new UsbLinkException("没找到 iPad：用数据线接上，在 iPad 上解锁；第一次接时在 iPad 上点「信任」");

            int problem = ResultRefused;
            foreach (int device in devices)
            {
                Socket socket = Open(muxHost, muxPort);
                bool connected = false;
                try
                {
                    int swapped = ((port & 0xFF) << 8) | (port >> 8);
                    int result = Number(Ask(socket, "Connect", string.Format(
                        "<key>DeviceID</key><integer>{0}</integer><key>PortNumber</key><integer>{1}</integer>", device, swapped)));
                    connected = result == ResultOk;
                    if (connected) return socket;
                    if (result != ResultRefused) problem = result;
                }
                finally
                {
                    if (!connected) socket.Dispose();
                }
            }
            throw new UsbLinkException(problem == ResultRefused
                ? "iPad 接着，但还没在等声音：在 iPad 上打开「法律直播」→「直播副屏」"
                : string.Format("数据线上的设备接不通（usbmux 结果 {0}）：拔下数据线重新插，iPad 解锁", problem));
        }

        static Socket Open(string host, int port)
        {
            var socket = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp);
            try
            {
                socket.NoDelay = true;
                socket.ReceiveTimeout = TimeoutMs;
                socket.SendTimeout = TimeoutMs;
                socket.Connect(host, port);
                return socket;
            }
            catch (SocketException)
            {
                socket.Dispose();
                throw new UsbLinkException("电脑上的苹果设备服务没在运行：装官网版 iTunes；装了还这样，在「服务」里启动 Apple Mobile Device Service");
            }
        }

        static XmlDocument Ask(Socket socket, string type, string more)
        {
            byte[] body = Encoding.UTF8.GetBytes(
                "<?xml version=\"1.0\" encoding=\"UTF-8\"?><plist version=\"1.0\"><dict>" +
                "<key>MessageType</key><string>" + type + "</string>" +
                "<key>ClientVersionString</key><string>live-capture</string>" +
                "<key>ProgName</key><string>live-capture</string>" +
                "<key>kLibUSBMuxVersion</key><integer>3</integer>" + more + "</dict></plist>");
            var message = new byte[HeaderBytes + body.Length];
            BitConverter.GetBytes(message.Length).CopyTo(message, 0);
            BitConverter.GetBytes(1).CopyTo(message, 4);
            BitConverter.GetBytes(MessagePlist).CopyTo(message, 8);
            BitConverter.GetBytes(1).CopyTo(message, 12);
            body.CopyTo(message, HeaderBytes);
            try
            {
                for (int sent = 0; sent < message.Length;) sent += socket.Send(message, sent, message.Length - sent, SocketFlags.None);
                int length = BitConverter.ToInt32(Read(socket, HeaderBytes), 0);
                if (length < HeaderBytes || length > MaxReply) throw new UsbLinkException("苹果设备服务的回话格式不对");
                // 只读刚好这一条：接通以后，后面的字节就是 iPad 发来的了
                return Parse(Encoding.UTF8.GetString(Read(socket, length - HeaderBytes)));
            }
            catch (SocketException e)
            {
                throw new UsbLinkException("苹果设备服务没回话：" + e.Message.Trim());
            }
            catch (XmlException e)
            {
                throw new UsbLinkException("苹果设备服务的回话读不了：" + e.Message.Trim());
            }
        }

        static byte[] Read(Socket socket, int count)
        {
            var data = new byte[count];
            for (int got = 0; got < count;)
            {
                int n = socket.Receive(data, got, count - got, SocketFlags.None);
                if (n == 0) throw new UsbLinkException("苹果设备服务断开了");
                got += n;
            }
            return data;
        }

        static XmlDocument Parse(string xml)
        {
            // plist 开头的 DOCTYPE 指着 apple.com 上的 DTD：跳过它，绝不去网上取
            var settings = new XmlReaderSettings { DtdProcessing = DtdProcessing.Ignore, XmlResolver = null };
            var document = new XmlDocument { XmlResolver = null };
            using (var reader = XmlReader.Create(new StringReader(xml.TrimEnd('\0')), settings)) document.Load(reader);
            return document;
        }

        // 只要数据线上的；ConnectionType 是 Network 的（开过 Wi-Fi 同步）不用，免得悄悄走了无线。
        static List<int> UsbDevices(XmlDocument reply)
        {
            var devices = new List<int>();
            foreach (XmlNode device in reply.SelectNodes("/plist/dict/key[.='DeviceList']/following-sibling::*[1]/dict"))
            {
                XmlNode kind = device.SelectSingleNode("key[.='Properties']/following-sibling::*[1]/key[.='ConnectionType']/following-sibling::*[1]");
                XmlNode id = device.SelectSingleNode("key[.='DeviceID']/following-sibling::*[1]");
                int number;
                if (kind != null && kind.InnerText == "USB" && id != null && int.TryParse(id.InnerText, out number)) devices.Add(number);
            }
            return devices;
        }

        static int Number(XmlDocument reply)
        {
            XmlNode node = reply.SelectSingleNode("/plist/dict/key[.='Number']/following-sibling::*[1]");
            int number;
            return node != null && int.TryParse(node.InnerText, out number) ? number : -1;
        }
    }
}
