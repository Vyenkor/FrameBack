using System.IO.Ports;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;

namespace FrameBack.Transport;

public sealed record Endpoint(string Protocol, string Ip, int Port, string Serial,
    int Speed, int Bits, string Parity, int Stop, bool Dtr = false, bool Rts = false,
    string Role = "client", string LocalIp = "", int LocalPort = 0)
{
    public bool IsSlave => string.Equals(Role, "slave", StringComparison.OrdinalIgnoreCase);
    public bool IsTcpServer => Protocol == "TCP" &&
        (string.Equals(Role, "server", StringComparison.OrdinalIgnoreCase) || IsSlave);

    internal static IPAddress ParseIpv4(string? ip, string error)
    {
        if (ip is null || ip.Split('.').Length != 4 ||
            !IPAddress.TryParse(ip, out var parsed) || parsed.ToString() != ip ||
            parsed.AddressFamily != AddressFamily.InterNetwork)
            throw new ArgumentException(error);
        return parsed;
    }

    internal IPEndPoint TcpAddress()
    {
        var ip = ParseIpv4(Ip, "请输入有效的远端 IPv4 地址");
        if (Port is < 1 or > 65535) throw new ArgumentException("远端端口范围为 1 至 65535");
        return new(ip, Port);
    }

    internal IPEndPoint? LocalTcpAddress()
    {
        if (Role is not ("client" or "server" or "slave"))
            throw new ArgumentException("请选择 TCP 主站或从站");
        if (IsTcpServer)
        {
            var ip = string.IsNullOrWhiteSpace(LocalIp) ? IPAddress.Any
                : ParseIpv4(LocalIp, "请输入有效的本地 IPv4 地址");
            if (LocalPort is < 1 or > 65535) throw new ArgumentException("本地端口范围为 1 至 65535");
            return new(ip, LocalPort);
        }
        if (LocalPort is < 0 or > 65535) throw new ArgumentException("本地端口范围为 1 至 65535");
        if (string.IsNullOrWhiteSpace(LocalIp) && LocalPort == 0) return null;
        var bindIp = string.IsNullOrWhiteSpace(LocalIp) ? IPAddress.Any
            : ParseIpv4(LocalIp, "请输入有效的本地 IPv4 地址");
        return new(bindIp, LocalPort);
    }

    internal SerialPort CreatePort()
    {
        if (Serial is null || !Serial.StartsWith("COM", StringComparison.OrdinalIgnoreCase)
            || !int.TryParse(Serial.AsSpan(3), out var n) || n < 1 || Serial[3..] != n.ToString())
            throw new ArgumentException("请选择串口");
        if (Speed <= 0) throw new ArgumentException("请填写有效的波特率");
        if (Bits is not (7 or 8)) throw new ArgumentException("数据位请选择 7 或 8");
        if (Stop is not (1 or 2)) throw new ArgumentException("停止位请选择 1 或 2");
        var parity = Parity switch
        {
            "无" => System.IO.Ports.Parity.None,
            "奇" => System.IO.Ports.Parity.Odd,
            "偶" => System.IO.Ports.Parity.Even,
            _ => throw new ArgumentException("请选择校验位")
        };
        return new(Serial, Speed, parity, Bits, (StopBits)Stop)
        {
            ReadTimeout = 200,
            WriteTimeout = 5000,
            ParityReplace = 0,
            DtrEnable = Dtr,
            RtsEnable = Rts,
        };
    }
}

internal interface IWire : IDisposable
{
    string LocalAddress => "";
    string RemoteAddress => "";
    ValueTask<int> ReadAsync(byte[] buffer, CancellationToken token);
    ValueTask<int> WriteAsync(ReadOnlyMemory<byte> bytes, CancellationToken token);
    void SetSignals(bool dtr, bool rts) => throw new InvalidOperationException("当前连接不支持设置 DTR/RTS");
}

internal sealed class TcpWire(Socket socket) : IWire
{
    public string LocalAddress => socket.LocalEndPoint is IPEndPoint ep ? $"{ep.Address}:{ep.Port}" : "";
    public string RemoteAddress => socket.RemoteEndPoint is IPEndPoint ep ? $"{ep.Address}:{ep.Port}" : "";

    public static string[] GetLocalAddresses()
    {
        var list = new List<string>();
        try
        {
            foreach (var nic in NetworkInterface.GetAllNetworkInterfaces())
            {
                if (nic.OperationalStatus != OperationalStatus.Up ||
                    nic.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
                foreach (var uni in nic.GetIPProperties().UnicastAddresses)
                {
                    if (uni.Address.AddressFamily == AddressFamily.InterNetwork)
                    {
                        var text = uni.Address.ToString();
                        if (!list.Contains(text)) list.Add(text);
                    }
                }
            }
        }
        catch { /* Fallback to loopback only if network enumeration fails. */ }
        list.Sort(StringComparer.Ordinal);
        if (!list.Contains("127.0.0.1")) list.Add("127.0.0.1");
        return list.ToArray();
    }

    public static async Task<TcpWire> ConnectAsync(Endpoint endpoint, CancellationToken token)
    {
        var target = endpoint.TcpAddress();
        var local = endpoint.LocalTcpAddress();
        var socket = new Socket(target.AddressFamily, SocketType.Stream, ProtocolType.Tcp) { NoDelay = true };
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(token);
        deadline.CancelAfter(TimeSpan.FromSeconds(5));
        try
        {
            if (local is not null) socket.Bind(local);
            await socket.ConnectAsync(target, deadline.Token).ConfigureAwait(false);
            return new(socket);
        }
        catch (Exception ex)
        {
            socket.Dispose();
            var reason = ex switch
            {
                OperationCanceledException when token.IsCancellationRequested => "已取消连接",
                OperationCanceledException or SocketException { SocketErrorCode: SocketError.TimedOut } => "连接超时，请检查远端 IP 和端口",
                SocketException { SocketErrorCode: SocketError.ConnectionRefused } => "设备拒绝连接，请检查端口",
                SocketException { SocketErrorCode: SocketError.AddressAlreadyInUse } => "本地端口已被占用，请更换本地端口",
                SocketException { SocketErrorCode: SocketError.AddressNotAvailable } => "本机不存在该本地 IP 地址",
                SocketException { SocketErrorCode: SocketError.AccessDenied } => "没有权限绑定该本地端口",
                _ => "连接失败，请检查网络、远端 IP 和端口"
            };
            throw new IOException(reason, ex);
        }
    }

    public static TcpListener StartListener(Endpoint endpoint)
    {
        var local = endpoint.LocalTcpAddress()!;
        var listener = new TcpListener(local);
        try
        {
            listener.Start();
            return listener;
        }
        catch (Exception ex)
        {
            try { listener.Stop(); } catch { }
            var reason = ex switch
            {
                SocketException { SocketErrorCode: SocketError.AddressAlreadyInUse } => "本地端口已被占用，请更换本地端口",
                SocketException { SocketErrorCode: SocketError.AddressNotAvailable } => "本机不存在该本地 IP 地址",
                SocketException { SocketErrorCode: SocketError.AccessDenied } => "没有权限监听该本地端口",
                _ => "启动本地监听失败，请检查本地 IP 和端口"
            };
            throw new IOException(reason, ex);
        }
    }

    public ValueTask<int> ReadAsync(byte[] buffer, CancellationToken token) =>
        socket.ReceiveAsync(buffer, SocketFlags.None, token);

    public ValueTask<int> WriteAsync(ReadOnlyMemory<byte> bytes, CancellationToken token) =>
        socket.SendAsync(bytes, SocketFlags.None, token);

    public void Dispose() => socket.Dispose();
}

internal sealed class SerialWire(SerialPort port) : IWire
{
    public string LocalAddress => port.PortName;

    public static async Task<SerialWire> OpenAsync(Endpoint endpoint, CancellationToken token)
    {
        var serial = endpoint.CreatePort();
        // SerialPort.Open has no cancellation overload. Close a late handle on the worker.
        var opening = Task.Run(serial.Open, token);
        try
        {
            await opening.WaitAsync(TimeSpan.FromSeconds(5), token).ConfigureAwait(false);
            return new(serial);
        }
        catch (Exception ex)
        {
            _ = opening.ContinueWith(t =>
            {
                _ = t.Exception;
                serial.Dispose();
            }, TaskScheduler.Default);
            throw OpenError(endpoint.Serial, ex);
        }
    }

    internal static IOException OpenError(string name, Exception ex) => new(ex switch
    {
        UnauthorizedAccessException => $"{name} 被占用，请关闭占用程序后重新打开串口",
        TimeoutException => $"打开 {name} 超时，请检查串口连接",
        OperationCanceledException => "已取消打开串口",
        ArgumentException => $"请检查 {name} 的串口参数",
        _ => $"无法打开 {name}，请检查串口连接和驱动"
    }, ex);

    public void SetSignals(bool dtr, bool rts)
    {
        port.DtrEnable = dtr;
        port.RtsEnable = rts;
    }

    // Bounded synchronous reads also work with Windows drivers that ignore async cancellation.
    public ValueTask<int> ReadAsync(byte[] buffer, CancellationToken token)
    {
        while (true)
        {
            token.ThrowIfCancellationRequested();
            try { return new(port.Read(buffer, 0, buffer.Length)); }
            catch (TimeoutException) { _ = port.BytesToRead; }
        }
    }

    public ValueTask<int> WriteAsync(ReadOnlyMemory<byte> bytes, CancellationToken token) =>
        new(Task.Run(() =>
        {
            port.Write(bytes.ToArray(), 0, bytes.Length);
            return bytes.Length;
        }, token));

    public void Dispose() => port.Dispose();
}
