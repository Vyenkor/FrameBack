using System.Diagnostics;
using System.Globalization;
using System.IO.Ports;
using System.Net.Sockets;

namespace FrameBack.Transport;

public sealed record LinkEvent(string Type, string Time, string Hex = "", string Note = "", string Status = "", string? MatchedHex = null, long? ElapsedMs = null);

public sealed class Link : IAsyncDisposable
{
    private readonly IWire wire;
    private readonly bool tcp;
    private readonly Action<LinkEvent> publish;
    private readonly TimeSpan replyTimeout;
    private readonly ReplyTracker replies;
    private readonly SemaphoreSlim gate = new(1);
    private readonly CancellationTokenSource stop = new();
    private readonly Task reading;
    private readonly Lazy<Task> disposal;
    private CancellationTokenSource? waiting;
    private long writtenAt;
    private bool writeRequest;
    private int busy;

    public static string[] GetPorts() => SerialPort.GetPortNames()
        .OrderBy(s => s.Length).ThenBy(s => s, StringComparer.OrdinalIgnoreCase).ToArray();

    public static async Task<Link> OpenAsync(Endpoint endpoint, Action<LinkEvent> publish,
        CancellationToken cancellationToken, int replyTimeoutMs = 3000)
    {
        ArgumentNullException.ThrowIfNull(publish);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(replyTimeoutMs);
        IWire wire = endpoint.Protocol switch
        {
            "TCP" => await TcpWire.ConnectAsync(endpoint, cancellationToken).ConfigureAwait(false),
            "RTU" => await SerialWire.OpenAsync(endpoint, cancellationToken).ConfigureAwait(false),
            _ => throw new ArgumentException("请选择 TCP 或 RTU")
        };
        if (cancellationToken.IsCancellationRequested)
        {
            wire.Dispose();
            throw new OperationCanceledException("已取消连接", cancellationToken);
        }
        return new Link(wire, endpoint.Protocol == "TCP", publish, replyTimeoutMs);
    }

    internal Link(IWire wire, bool tcp, Action<LinkEvent> publish, int replyTimeoutMs)
    {
        this.wire = wire;
        this.tcp = tcp;
        this.publish = publish;
        replyTimeout = TimeSpan.FromMilliseconds(replyTimeoutMs);
        replies = new(tcp);
        disposal = new(CloseAsync);
        reading = Task.Run(ReadLoopAsync);
    }

    private static bool NetworkError(Exception ex) =>
        ex is IOException or SocketException or InvalidOperationException
            or OperationCanceledException or TimeoutException or UnauthorizedAccessException;

    // Serialize callbacks with state transitions, including immediate replies to short writes.
    private void Emit(string type, ReadOnlySpan<byte> bytes = default, string note = "", string status = "", long? received = null)
    {
        var time = DateTime.Now.ToString("HH:mm:ss.fff", CultureInfo.InvariantCulture);
        var hex = bytes.IsEmpty ? "" : BitConverter.ToString(bytes.ToArray()).Replace('-', ' ');
        long? elapsed = status is "reply" or "exception" or "timeout"
            ? Math.Max(0, (long)Math.Round(Stopwatch.GetElapsedTime(writtenAt, received ?? Stopwatch.GetTimestamp()).TotalMilliseconds))
            : null;
        publish(new(type, time, hex, note, status, type == "rx" ? replies.MatchedHex : null, elapsed));
    }

    public async Task SendAsync(byte[] data, bool write, CancellationToken cancellationToken,
        bool crcSelected = false)
    {
        if (data.Length == 0) throw new ArgumentException("请输入原始报文");
        if (Interlocked.CompareExchange(ref busy, 1, 0) != 0)
            throw new InvalidOperationException("正在等待回复");
        var bytes = data.ToArray();
        await gate.WaitAsync().ConfigureAwait(false);
        try
        {
            if (stop.IsCancellationRequested)
                throw new InvalidOperationException(tcp ? "请先连接" : "请先打开串口");
            cancellationToken.ThrowIfCancellationRequested();
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(stop.Token, cancellationToken);
            deadline.CancelAfter(TimeSpan.FromSeconds(5));
            var start = Stopwatch.GetTimestamp();
            var confirmed = 0;
            try
            {
                while (confirmed < bytes.Length)
                {
                    var n = await wire.WriteAsync(bytes.AsMemory(confirmed), deadline.Token).ConfigureAwait(false);
                    if (n <= 0) throw new IOException("写入中断");
                    confirmed += n;
                }
            }
            catch (Exception ex) when (NetworkError(ex))
            {
                if (confirmed > 0) Emit("tx", bytes.AsSpan(0, confirmed));
                if (!stop.IsCancellationRequested)
                {
                    stop.Cancel();
                    var reason = ex switch
                    {
                        OperationCanceledException when cancellationToken.IsCancellationRequested => "已取消发送",
                        OperationCanceledException or TimeoutException => "写入超时",
                        _ => "连接中断"
                    };
                    Emit("failed", note: tcp ? $"{reason}，已发送 {confirmed} 字节"
                        : $"{reason}，无法确认串口已发送的字节数", status: "failed");
                    Emit("closed", note: tcp ? "连接已断开" : "串口已关闭", status: "closed");
                }
                return;
            }

            writtenAt = Stopwatch.GetTimestamp();
            writeRequest = write;
            replies.Begin(bytes, start, crcSelected);
            waiting = new();
            _ = WatchDeadlineAsync(waiting);
            Emit("tx", bytes);
        }
        finally
        {
            if (waiting == null) Volatile.Write(ref busy, 0);
            gate.Release();
        }
    }

    private void Finish()
    {
        waiting?.Cancel();
        waiting?.Dispose();
        waiting = null;
        Volatile.Write(ref busy, 0);
    }

    private void Expire()
    {
        replies.Timeout();
        Finish();
        Emit("timeout", note: writeRequest ? "未收到回复，请先读取核对" : "", status: "timeout");
    }

    private async Task WatchDeadlineAsync(CancellationTokenSource request)
    {
        var token = request.Token;
        try
        {
            await Task.Delay(replyTimeout, token).ConfigureAwait(false);
            await gate.WaitAsync(token).ConfigureAwait(false);
            try
            {
                if (!stop.IsCancellationRequested && waiting == request) Expire();
            }
            finally { gate.Release(); }
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested) { }
    }

    private async Task ReadLoopAsync()
    {
        var buffer = new byte[8192];
        try
        {
            while (!stop.IsCancellationRequested)
            {
                var length = await wire.ReadAsync(buffer, stop.Token).ConfigureAwait(false);
                var received = Stopwatch.GetTimestamp();
                if (length == 0) break;
                await gate.WaitAsync().ConfigureAwait(false);
                try
                {
                    if (waiting != null && Stopwatch.GetElapsedTime(writtenAt, received) >= replyTimeout)
                        Expire();
                    var (status, note) = replies.Receive(buffer.AsSpan(0, length), received);
                    if (status.Length > 0) Finish();
                    Emit("rx", buffer.AsSpan(0, length), note, status, received);
                }
                finally { gate.Release(); }
            }
        }
        catch (Exception ex) when (NetworkError(ex)) { }
        finally
        {
            await gate.WaitAsync().ConfigureAwait(false);
            try
            {
                Finish();
                if (!stop.IsCancellationRequested)
                {
                    stop.Cancel();
                    Emit("closed", note: tcp ? "设备已断开连接" : "串口已断开，请检查串口连接", status: "closed");
                }
            }
            finally
            {
                gate.Release();
                try { wire.Dispose(); }
                catch (Exception ex) when (NetworkError(ex)) { }
            }
        }
    }

    private async Task CloseAsync()
    {
        stop.Cancel();
        await reading.ConfigureAwait(false);
        stop.Dispose();
    }

    public ValueTask DisposeAsync() => new(disposal.Value);
}
