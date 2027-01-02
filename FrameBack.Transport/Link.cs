using System.Diagnostics;
using System.Globalization;
using System.IO.Ports;
using System.Net;
using System.Net.Sockets;
using System.Text.Json.Serialization;
using FrameBack.Protocol;

namespace FrameBack.Transport;

public sealed record PeerInfo(string Id, string Address);
public sealed record LinkInfo(string Local, string Remote, PeerInfo[] Peers);

public sealed record LinkEvent(
    string Type, string Time, string Hex = "", string Note = "", string Status = "",
    string? MatchedHex = null, long? ElapsedMs = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Peer = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] PeerInfo[]? Peers = null);

public sealed class Link : IAsyncDisposable
{
    private readonly IWire? wire;
    private readonly TcpListener? listener;
    private readonly bool tcp;
    private readonly bool server;
    private readonly SlaveDevice? slave;
    private readonly Action<SlaveSnapshot>? onSlaveChanged;
    private readonly string listenerAddress = "";
    private readonly Action<LinkEvent> publish;
    private readonly TimeSpan replyTimeout;
    private readonly ReplyTracker replies;
    private readonly SemaphoreSlim gate = new(1);
    private readonly CancellationTokenSource stop = new();
    private readonly Task reading;
    private readonly Lazy<Task> disposal;
    private readonly TimeSpan rtuIdleTimeout;
    private readonly TimeSpan rtuResponseGap;
    private readonly object peersGate = new();
    private readonly List<ServerPeer> peers = [];
    private int peerSeq;
    private CancellationTokenSource? waiting;
    private long writtenAt;
    private bool writeRequest;
    private int busy;

    private sealed class ServerPeer(string id, string address, Socket socket)
    {
        public string Id { get; } = id;
        public string Address { get; } = address;
        public Socket Socket { get; } = socket;
        public Task? Reader { get; set; }
    }

    public static string[] GetPorts() => SerialPort.GetPortNames()
        .OrderBy(s => s.Length).ThenBy(s => s, StringComparer.OrdinalIgnoreCase).ToArray();

    public static string[] GetLocalAddresses() => TcpWire.GetLocalAddresses();

    public bool IsServer => server;
    public bool IsSlave => slave is not null;

    public LinkInfo GetInfo()
    {
        if (server) return new(listenerAddress, "", SnapshotPeers());
        return new(wire?.LocalAddress ?? "", wire?.RemoteAddress ?? "", []);
    }

    public static async Task<Link> OpenAsync(Endpoint endpoint, Action<LinkEvent> publish,
        CancellationToken cancellationToken, int replyTimeoutMs = 3000,
        SlaveDevice? slave = null, Action<SlaveSnapshot>? onSlaveChanged = null)
    {
        ArgumentNullException.ThrowIfNull(publish);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(replyTimeoutMs);
        var slaveDevice = endpoint.IsSlave ? (slave ?? new SlaveDevice()) : null;
        if (endpoint.IsTcpServer)
        {
            var listener = TcpWire.StartListener(endpoint);
            if (cancellationToken.IsCancellationRequested)
            {
                try { listener.Stop(); } catch { }
                throw new OperationCanceledException("已取消监听", cancellationToken);
            }
            return new Link(listener, publish, replyTimeoutMs, slaveDevice, onSlaveChanged);
        }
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
        return new Link(wire, endpoint.Protocol == "TCP", publish, replyTimeoutMs, slaveDevice, onSlaveChanged,
            endpoint.Protocol == "RTU" ? RtuIdleTimeoutMs(endpoint) : 20,
            endpoint.Protocol == "RTU" ? RtuInterframeDelayMs(endpoint) : 0);
    }

    internal Link(IWire wire, bool tcp, Action<LinkEvent> publish, int replyTimeoutMs,
        SlaveDevice? slave = null, Action<SlaveSnapshot>? onSlaveChanged = null, int rtuIdleTimeoutMs = 20,
        double rtuResponseGapMs = 1.75)
    {
        this.wire = wire;
        this.tcp = tcp;
        this.slave = slave;
        this.onSlaveChanged = onSlaveChanged;
        this.publish = publish;
        replyTimeout = TimeSpan.FromMilliseconds(replyTimeoutMs);
        replies = new(tcp);
        disposal = new(CloseAsync);
        rtuIdleTimeout = TimeSpan.FromMilliseconds(rtuIdleTimeoutMs);
        rtuResponseGap = TimeSpan.FromMilliseconds(rtuResponseGapMs);
        reading = Task.Run(ReadLoopAsync);
    }

    private Link(TcpListener listener, Action<LinkEvent> publish, int replyTimeoutMs,
        SlaveDevice? slave = null, Action<SlaveSnapshot>? onSlaveChanged = null)
    {
        this.listener = listener;
        tcp = true;
        server = true;
        this.slave = slave;
        this.onSlaveChanged = onSlaveChanged;
        listenerAddress = listener.LocalEndpoint is IPEndPoint ep ? $"{ep.Address}:{ep.Port}" : "";
        this.publish = publish;
        replyTimeout = TimeSpan.FromMilliseconds(replyTimeoutMs);
        replies = new(true);
        disposal = new(CloseAsync);
        reading = Task.Run(AcceptLoopAsync);
    }

    private PeerInfo[] SnapshotPeers()
    {
        lock (peersGate) return peers.Select(p => new PeerInfo(p.Id, p.Address)).ToArray();
    }

    private static bool NetworkError(Exception ex) =>
        ex is IOException or SocketException or InvalidOperationException or ObjectDisposedException
            or OperationCanceledException or TimeoutException or UnauthorizedAccessException;

    // Serialize callbacks with state transitions, including immediate replies to short writes.
    private void Emit(string type, ReadOnlySpan<byte> bytes = default, string note = "", string status = "",
        long? received = null, string? peer = null, PeerInfo[]? peerList = null)
    {
        var time = DateTime.Now.ToString("HH:mm:ss.fff", CultureInfo.InvariantCulture);
        var hex = bytes.IsEmpty ? "" : BitConverter.ToString(bytes.ToArray()).Replace('-', ' ');
        long? elapsed = !server && slave is null && status is "reply" or "exception" or "timeout"
            ? Math.Max(0, (long)Math.Round(Stopwatch.GetElapsedTime(writtenAt, received ?? Stopwatch.GetTimestamp()).TotalMilliseconds))
            : null;
        publish(new(type, time, hex, note, status, type == "rx" && !server && slave is null ? replies.MatchedHex : null, elapsed, peer, peerList));
    }

    public async Task SetSignalsAsync(bool dtr, bool rts, CancellationToken cancellationToken)
    {
        if (tcp || wire is null) throw new InvalidOperationException("仅串口会话支持设置 DTR/RTS");
        await gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            if (stop.IsCancellationRequested) throw new InvalidOperationException("请先打开串口");
            wire.SetSignals(dtr, rts);
        }
        finally { gate.Release(); }
    }

    public Task SendAsync(byte[] data, bool write, CancellationToken cancellationToken,
        bool crcSelected = false) => SendAsync(data, write, cancellationToken, crcSelected, null);

    public async Task SendAsync(byte[] data, bool write, CancellationToken cancellationToken,
        bool crcSelected, string? target, string[]? targetIds = null)
    {
        if (slave is not null) throw new InvalidOperationException("从站模式自动响应主站请求，不支持手动发送");
        if (data.Length == 0) throw new ArgumentException("请输入原始报文");
        if (server)
        {
            await SendServerAsync(data.ToArray(), target, targetIds, cancellationToken).ConfigureAwait(false);
            return;
        }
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
                    var n = await wire!.WriteAsync(bytes.AsMemory(confirmed), deadline.Token).ConfigureAwait(false);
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

    private async Task SendServerAsync(byte[] bytes, string? target, string[]? targetIds, CancellationToken cancellationToken)
    {
        if (Interlocked.CompareExchange(ref busy, 1, 0) != 0)
            throw new InvalidOperationException("正在发送");
        await gate.WaitAsync().ConfigureAwait(false);
        try
        {
            if (stop.IsCancellationRequested) throw new InvalidOperationException("请先启动监听");
            cancellationToken.ThrowIfCancellationRequested();
            List<ServerPeer> targets;
            lock (peersGate)
            {
                if (string.Equals(target, "all", StringComparison.OrdinalIgnoreCase))
                {
                    if (targetIds is not null)
                    {
                        var confirmedIds = targetIds.ToHashSet(StringComparer.Ordinal);
                        if (confirmedIds.Count != targetIds.Length || confirmedIds.Count != peers.Count ||
                            peers.Any(p => !confirmedIds.Contains(p.Id)))
                            throw new InvalidOperationException("主站已变更，请重新确认");
                    }
                    if (peers.Count == 0) throw new InvalidOperationException("暂无已连接的主站");
                    targets = [.. peers];
                }
                else if (!string.IsNullOrEmpty(target))
                {
                    var match = peers.Find(p => p.Id == target);
                    if (match is null) throw new InvalidOperationException("目标主站已断开");
                    targets = [match];
                }
                else throw new InvalidOperationException("请选择主站");
            }

            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(stop.Token, cancellationToken);
            deadline.CancelAfter(TimeSpan.FromSeconds(5));
            var sentAny = false;
            var peerChanged = false;
            foreach (var client in targets)
            {
                var confirmed = 0;
                try
                {
                    while (confirmed < bytes.Length)
                    {
                        var n = await client.Socket.SendAsync(bytes.AsMemory(confirmed), SocketFlags.None, deadline.Token).ConfigureAwait(false);
                        if (n <= 0) throw new IOException("写入中断");
                        confirmed += n;
                    }
                    sentAny = true;
                    Emit("tx", bytes, status: "sent", peer: client.Address);
                }
                catch (Exception ex) when (NetworkError(ex))
                {
                    if (confirmed > 0)
                    {
                        sentAny = true;
                        Emit("tx", bytes.AsSpan(0, confirmed), peer: client.Address);
                    }
                    Emit("failed", note: $"发送至 {client.Address} 失败，已发送 {confirmed} 字节", status: "failed", peer: client.Address);
                    if (RemovePeer(client)) peerChanged = true;
                }
            }
            if (peerChanged && !stop.IsCancellationRequested)
                Emit("peers", peerList: SnapshotPeers());
            if (!sentAny && targets.Count == 1) return;
        }
        finally
        {
            Volatile.Write(ref busy, 0);
            gate.Release();
        }
    }

    private bool RemovePeer(ServerPeer peer)
    {
        bool removed;
        lock (peersGate) removed = peers.Remove(peer);
        try { peer.Socket.Dispose(); } catch { }
        return removed;
    }

    private async Task AcceptLoopAsync()
    {
        var tasks = new List<Task>();
        try
        {
            while (!stop.IsCancellationRequested)
            {
                var socket = await listener!.AcceptSocketAsync(stop.Token).ConfigureAwait(false);
                socket.NoDelay = true;
                var address = socket.RemoteEndPoint is IPEndPoint ep ? $"{ep.Address}:{ep.Port}" : "未知主站";
                var peer = new ServerPeer("c" + Interlocked.Increment(ref peerSeq), address, socket);
                PeerInfo[] list;
                lock (peersGate)
                {
                    peers.Add(peer);
                    list = peers.Select(p => new PeerInfo(p.Id, p.Address)).ToArray();
                }
                await gate.WaitAsync().ConfigureAwait(false);
                try
                {
                    if (!stop.IsCancellationRequested) Emit("peers", peerList: list);
                }
                finally { gate.Release(); }
                peer.Reader = Task.Run(() => ReadPeerLoopAsync(peer));
                tasks.Add(peer.Reader);
                tasks.RemoveAll(t => t.IsCompleted);
            }
        }
        catch (Exception ex) when (NetworkError(ex)) { }
        finally
        {
            List<ServerPeer> remaining;
            lock (peersGate)
            {
                remaining = [.. peers];
                peers.Clear();
            }
            foreach (var peer in remaining)
            {
                try { peer.Socket.Dispose(); } catch { }
            }
            try { listener?.Stop(); } catch { }
            try { await Task.WhenAll(tasks).ConfigureAwait(false); } catch { }
        }
    }

    private async Task ReadPeerLoopAsync(ServerPeer peer)
    {
        var buffer = new byte[8192];
        var framer = slave is not null ? new TcpSlaveFramer() : null;
        var frames = framer is not null ? new List<TcpSlaveFrame>() : null;
        try
        {
            while (!stop.IsCancellationRequested)
            {
                var length = await peer.Socket.ReceiveAsync(buffer, SocketFlags.None, stop.Token).ConfigureAwait(false);
                if (length == 0) break;
                if (framer is null)
                {
                    await gate.WaitAsync().ConfigureAwait(false);
                    try
                    {
                        if (!stop.IsCancellationRequested)
                            Emit("rx", buffer.AsSpan(0, length), peer: peer.Address);
                    }
                    finally { gate.Release(); }
                    continue;
                }

                frames!.Clear();
                framer.Append(buffer.AsSpan(0, length), frames);
                foreach (var frame in frames)
                {
                    await HandleTcpSlaveFrameAsync(peer, frame).ConfigureAwait(false);
                }
            }
        }
        catch (Exception ex) when (NetworkError(ex)) { }
        finally
        {
            if (RemovePeer(peer) && !stop.IsCancellationRequested)
            {
                await gate.WaitAsync().ConfigureAwait(false);
                try
                {
                    if (!stop.IsCancellationRequested) Emit("peers", peerList: SnapshotPeers());
                }
                finally { gate.Release(); }
            }
        }
    }

    private async Task HandleTcpSlaveFrameAsync(ServerPeer peer, TcpSlaveFrame frame)
    {
        byte[]? response = null;
        string status = "";
        string note = "";
        var responseDelay = 0;
        SlaveSnapshot? changed = null;

        await gate.WaitAsync().ConfigureAwait(false);
        try
        {
            if (stop.IsCancellationRequested) return;
            Emit("rx", frame.RawFrame, peer: peer.Address);
            var result = slave!.ProcessPdu(frame.UnitId, frame.Pdu, isTcp: true);
            if (result.DataChanged) changed = slave.Snapshot();
            if (result.ResponsePdu is not null)
            {
                response = TcpSlaveFramer.BuildResponse(frame.TransactionId, frame.UnitId, result.ResponsePdu);
                status = result.IsException ? "exception" : "sent";
                note = result.IsException ? $"从站异常响应，异常码 {result.ExceptionCode:X2}" : "";
                responseDelay = result.Action == SlaveResponseAction.Delay ? result.DelayMilliseconds : 0;
            }
        }
        finally { gate.Release(); }

        if (changed is not null) onSlaveChanged?.Invoke(changed);
        if (response is null) return;
        if (responseDelay > 0) await Task.Delay(responseDelay, stop.Token).ConfigureAwait(false);

        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
        deadline.CancelAfter(TimeSpan.FromSeconds(5));
        var confirmed = 0;
        try
        {
            while (confirmed < response.Length)
            {
                var n = await peer.Socket.SendAsync(response.AsMemory(confirmed), SocketFlags.None, deadline.Token).ConfigureAwait(false);
                if (n <= 0) throw new IOException("写入中断");
                confirmed += n;
            }
        }
        catch (Exception ex) when (NetworkError(ex))
        {
            await gate.WaitAsync().ConfigureAwait(false);
            try
            {
                if (!stop.IsCancellationRequested)
                {
                    if (confirmed > 0) Emit("tx", response.AsSpan(0, confirmed), peer: peer.Address);
                    var reason = ex is OperationCanceledException or TimeoutException ? "写入超时" : "连接中断";
                    Emit("failed", note: $"从站响应{reason}，已发送 {confirmed} 字节", status: "failed", peer: peer.Address);
                }
            }
            finally { gate.Release(); }
            throw;
        }

        await gate.WaitAsync().ConfigureAwait(false);
        try
        {
            if (!stop.IsCancellationRequested)
                Emit("tx", response, note: note, status: status, peer: peer.Address);
        }
        finally { gate.Release(); }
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

    private static double RtuInterframeDelayMs(Endpoint endpoint)
    {
        if (endpoint.Speed > 19200) return 1.75;
        var parityBits = endpoint.Parity == "无" ? 0 : 1;
        var characterBits = 1 + endpoint.Bits + parityBits + endpoint.Stop;
        return 3.5 * characterBits * 1000.0 / Math.Max(1, endpoint.Speed);
    }

    private static int RtuIdleTimeoutMs(Endpoint endpoint)
    {
        return Math.Max(20, (int)Math.Ceiling(RtuInterframeDelayMs(endpoint)));
    }

    private async Task ReadLoopAsync()
    {
        var buffer = new byte[8192];
        var rtuFramer = slave is not null && !tcp ? new RtuSlaveFramer() : null;
        var rtuInputs = rtuFramer is not null ? new List<RtuSlaveInput>() : null;
        var rtuLastRead = new long[1];
        using var rtuIdleStop = CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
        var rtuIdleFlush = rtuFramer is not null
            ? Task.Run(() => FlushRtuIdleAsync(rtuFramer, rtuLastRead, rtuIdleStop.Token))
            : null;
        try
        {
            while (!stop.IsCancellationRequested)
            {
                var length = await wire!.ReadAsync(buffer, stop.Token).ConfigureAwait(false);
                var received = Stopwatch.GetTimestamp();
                if (length == 0) break;
                if (rtuFramer is not null)
                {
                    Interlocked.Exchange(ref rtuLastRead[0], received);
                    rtuInputs!.Clear();
                    rtuFramer.Append(buffer.AsSpan(0, length), rtuInputs);
                    foreach (var input in rtuInputs)
                    {
                        if (input is RtuSlaveNoise noise) await EmitRtuNoiseAsync(noise).ConfigureAwait(false);
                        else if (input is RtuSlaveFrame frame) await HandleRtuSlaveFrameAsync(frame).ConfigureAwait(false);
                    }
                    continue;
                }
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
            rtuIdleStop.Cancel();
            if (rtuIdleFlush is not null) await rtuIdleFlush.ConfigureAwait(false);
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
                try { wire?.Dispose(); }
                catch (Exception ex) when (NetworkError(ex)) { }
            }
        }
    }

    private async Task FlushRtuIdleAsync(RtuSlaveFramer framer, long[] lastRead, CancellationToken token)
    {
        var inputs = new List<RtuSlaveInput>();
        try
        {
            while (!token.IsCancellationRequested)
            {
                await Task.Delay(5, token).ConfigureAwait(false);
                var last = Interlocked.Read(ref lastRead[0]);
                if (last == 0 || Stopwatch.GetElapsedTime(last) < rtuIdleTimeout) continue;
                inputs.Clear();
                framer.Flush(inputs);
                foreach (var input in inputs)
                {
                    if (input is RtuSlaveNoise noise) await EmitRtuNoiseAsync(noise).ConfigureAwait(false);
                }
            }
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested) { }
    }

    private async Task EmitRtuNoiseAsync(RtuSlaveNoise noise)
    {
        await gate.WaitAsync().ConfigureAwait(false);
        try
        {
            if (!stop.IsCancellationRequested)
                Emit("rx", noise.Raw, note: "无法解析的报文，已重新同步", status: "invalid");
        }
        finally { gate.Release(); }
    }

    private async Task HandleRtuSlaveFrameAsync(RtuSlaveFrame frame)
    {
        byte[]? response = null;
        string status = "";
        string note = "";
        var responseDelay = 0;
        SlaveSnapshot? changed = null;

        await gate.WaitAsync().ConfigureAwait(false);
        try
        {
            if (stop.IsCancellationRequested) return;
            Emit("rx", frame.RawFrame);
            var result = slave!.ProcessPdu(frame.UnitId, frame.Pdu, isTcp: false);
            if (result.DataChanged) changed = slave.Snapshot();
            if (result.ResponsePdu is not null)
            {
                response = RtuSlaveFramer.BuildResponse(frame.UnitId, result.ResponsePdu);
                status = result.IsException ? "exception" : "sent";
                note = result.IsException ? $"从站异常响应，异常码 {result.ExceptionCode:X2}" : "";
                responseDelay = result.Action == SlaveResponseAction.Delay ? result.DelayMilliseconds : 0;
            }
        }
        finally { gate.Release(); }

        if (changed is not null) onSlaveChanged?.Invoke(changed);
        if (response is null) return;
        var turnaround = rtuResponseGap + TimeSpan.FromMilliseconds(responseDelay);
        try
        {
            if (turnaround > TimeSpan.Zero) await Task.Delay(turnaround, stop.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (stop.IsCancellationRequested) { return; }
        if (stop.IsCancellationRequested) return;

        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
        deadline.CancelAfter(TimeSpan.FromSeconds(5));
        var confirmed = 0;
        try
        {
            while (confirmed < response.Length)
            {
                var n = await wire!.WriteAsync(response.AsMemory(confirmed), deadline.Token).ConfigureAwait(false);
                if (n <= 0) throw new IOException("写入中断");
                confirmed += n;
            }
        }
        catch (Exception ex) when (NetworkError(ex))
        {
            await gate.WaitAsync().ConfigureAwait(false);
            try
            {
                if (!stop.IsCancellationRequested)
                {
                    if (confirmed > 0) Emit("tx", response.AsSpan(0, confirmed));
                    var reason = ex is OperationCanceledException or TimeoutException ? "写入超时" : "串口写入中断";
                    var detail = confirmed > 0 ? $"已确认发送 {confirmed} 字节，后续写入结果未知" : "无法确认串口已发送的字节数";
                    Emit("failed", note: $"从站响应{reason}，{detail}", status: "failed");
                }
            }
            finally { gate.Release(); }
            throw;
        }

        await gate.WaitAsync().ConfigureAwait(false);
        try
        {
            if (!stop.IsCancellationRequested)
                Emit("tx", response, note: note, status: status);
        }
        finally { gate.Release(); }
    }

    private async Task CloseAsync()
    {
        stop.Cancel();
        if (listener is not null)
        {
            try { listener.Stop(); } catch { }
        }
        await reading.ConfigureAwait(false);
        stop.Dispose();
    }

    public ValueTask DisposeAsync() => new(disposal.Value);
}
