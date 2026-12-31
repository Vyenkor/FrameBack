using System.IO.Ports;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Channels;
using FrameBack.Protocol;
using Xunit;

namespace FrameBack.Transport.Tests;

public class TransportTests
{
    private static readonly Endpoint Serial = new("RTU", "", 0, "COM123", 9600, 8, "偶", 1);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern int QueryDosDevice(string name, StringBuilder target, int length);

    [Fact]
    public async Task WindowsReturnsAnOpenErrorForAnAbsentSerialDevice()
    {
        if (!OperatingSystem.IsWindows()) return;
        const string absent = "COM65535";
        // Never select hardware. Require both the port list and the Windows
        // device namespace to confirm that no device exists with this name.
        Assert.DoesNotContain(absent, Link.GetPorts(), StringComparer.OrdinalIgnoreCase);
        var buffer = new StringBuilder(1024);
        var found = QueryDosDevice(absent, buffer, buffer.Capacity);
        var error = Marshal.GetLastWin32Error();
        Assert.Equal(0, found);
        Assert.Equal(2, error); // ERROR_FILE_NOT_FOUND
        var failure = await Assert.ThrowsAsync<IOException>(() =>
            Link.OpenAsync(Serial with { Serial = absent }, _ => Assert.Fail("Unexpected real I/O"), default));
        Assert.Contains("无法打开 " + absent, failure.Message);
        Assert.IsAssignableFrom<IOException>(failure.InnerException);
    }

    [Fact]
    public void MapsSerialSettingsWithoutOpeningDevices()
    {
        using var port = Serial.CreatePort();
        Assert.False(port.IsOpen);
        Assert.Equal("COM123", port.PortName);
        Assert.Equal(9600, port.BaudRate);
        Assert.Equal(8, port.DataBits);
        Assert.Equal(Parity.Even, port.Parity);
        Assert.Equal(StopBits.One, port.StopBits);
        Assert.Equal(0, port.ParityReplace);
        Assert.False(port.DtrEnable);
        Assert.False(port.RtsEnable);
        using var other = (Serial with { Parity = "奇", Stop = 2, Bits = 7, Dtr = true, Rts = true }).CreatePort();
        Assert.Equal(Parity.Odd, other.Parity);
        Assert.Equal(StopBits.Two, other.StopBits);
        Assert.Equal(7, other.DataBits);
        Assert.True(other.DtrEnable);
        Assert.True(other.RtsEnable);
        Assert.Equal("COM3 被占用，请关闭占用程序后重新打开串口",
            SerialWire.OpenError("COM3", new UnauthorizedAccessException()).Message);
    }

    [Fact]
    public async Task InvalidParametersNeverOpenAHandle()
    {
        var tcp = Serial with { Protocol = "TCP", Ip = "127.0.0.1", Port = 502 };
        Endpoint[] invalid = [
            Serial with { Serial = "COM0" }, Serial with { Serial = "LPT1" },
            Serial with { Speed = -1 }, Serial with { Stop = 0 },
            Serial with { Parity = "未知" }, Serial with { Bits = 4 },
            tcp with { Port = 0 }, tcp with { Port = 65536 }, tcp with { Ip = "127.1" },
            tcp with { Ip = "127.0.0.256" }, tcp with { Ip = "localhost" }, tcp with { Protocol = "" }
        ];
        foreach (var endpoint in invalid)
            await Assert.ThrowsAsync<ArgumentException>(() => Link.OpenAsync(endpoint, _ => Assert.Fail(), default));
    }

    private sealed class ControlledWire(params int[] writes) : IWire
    {
        public readonly List<byte[]> Attempts = [];
        public readonly List<(bool Dtr, bool Rts)> Signals = [];
        public readonly Channel<byte[]> Inbound = Channel.CreateUnbounded<byte[]>();
        public bool IsDisposed;
        public void SetSignals(bool dtr, bool rts) => Signals.Add((dtr, rts));
        public async ValueTask<int> ReadAsync(byte[] buffer, CancellationToken token)
        {
            var bytes = await Inbound.Reader.ReadAsync(token);
            bytes.CopyTo(buffer, 0);
            return bytes.Length;
        }

        public ValueTask<int> WriteAsync(ReadOnlyMemory<byte> bytes, CancellationToken token)
        {
            Attempts.Add(bytes.ToArray());
            var length = writes[Attempts.Count - 1];
            if (length == -1) throw new IOException();
            return new(length);
        }

        public void Dispose() => IsDisposed = true;
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-1)]
    public async Task PartialWriteFailureLogsConfirmedPrefixOnlyAndNeverResends(int failure)
    {
        var wire = new ControlledWire(2, failure);
        var events = new List<LinkEvent>();
        await using (var link = new Link(wire, true, events.Add, 300))
            await link.SendAsync([0, 1, 2, 3], false, default);
        Assert.True(wire.IsDisposed);
        Assert.Equal(["tx", "failed", "closed"], events.Select(e => e.Type));
        Assert.Equal("00 01", events[0].Hex);
        Assert.Equal("failed", events[1].Status);
        Assert.Contains("已发送 2 字节", events[1].Note);
        Assert.Equal(2, wire.Attempts.Count);
        Assert.Equal(new byte[] { 2, 3 }, wire.Attempts[1]);
    }

    [Fact]
    public async Task UpdatesSerialSignalsOnlyOnOpenRtuLinks()
    {
        var rtuWire = new ControlledWire(1);
        await using (var rtu = new Link(rtuWire, false, _ => { }, 300))
        {
            await rtu.SetSignalsAsync(true, false, default);
            await rtu.SetSignalsAsync(false, true, default);
            Assert.Equal([(true, false), (false, true)], rtuWire.Signals);
        }
        var tcpWire = new ControlledWire(1);
        await using var tcp = new Link(tcpWire, true, _ => { }, 300);
        await Assert.ThrowsAsync<InvalidOperationException>(() => tcp.SetSignalsAsync(true, true, default));
    }

    [Fact]
    public async Task DisposeInterruptsAWriteAndReadInProgressAndDisposesOnce()
    {
        var wire = new BlockedWire();
        var events = new List<LinkEvent>();
        await using var link = new Link(wire, true, events.Add, 500);
        var send = link.SendAsync([0, 1], false, default);
        await wire.Reading.Task.WaitAsync(TimeSpan.FromSeconds(2));
        await wire.Writing.Task.WaitAsync(TimeSpan.FromSeconds(2));
        await Assert.ThrowsAsync<InvalidOperationException>(() => link.SendAsync([2], false, default));
        await Task.WhenAll(send, link.DisposeAsync().AsTask(), link.DisposeAsync().AsTask())
            .WaitAsync(TimeSpan.FromSeconds(2));
        Assert.Equal(1, wire.Disposals);
        Assert.Empty(events);
    }

    private sealed class BlockedWire : IWire
    {
        public readonly TaskCompletionSource Reading = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public readonly TaskCompletionSource Writing = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public int Disposals;

        public async ValueTask<int> ReadAsync(byte[] buffer, CancellationToken token)
        {
            Reading.SetResult();
            await Task.Delay(Timeout.Infinite, token);
            return 0;
        }

        public async ValueTask<int> WriteAsync(ReadOnlyMemory<byte> bytes, CancellationToken token)
        {
            Writing.SetResult();
            await Task.Delay(Timeout.Infinite, token);
            return 0;
        }

        public void Dispose() => Disposals++;
    }

    [Fact]
    public async Task MultipleSuccessfulWritesProduceOneTx()
    {
        var wire = new ControlledWire(1, 2, 1);
        var events = new List<LinkEvent>();
        await using (var link = new Link(wire, true, events.Add, 1000))
            await link.SendAsync([1, 2, 3, 4], false, default);
        Assert.Equal("01 02 03 04", Assert.Single(events).Hex);
        Assert.Equal(new byte[] { 2, 3, 4 }, wire.Attempts[1]);
        Assert.Equal(new byte[] { 4 }, wire.Attempts[2]);
    }

    [Fact]
    public async Task FailedSerialWriteDoesNotInventConfirmedBytes()
    {
        var wire = new ControlledWire(-1);
        var events = new List<LinkEvent>();
        await using (var link = new Link(wire, false, events.Add, 300))
            await link.SendAsync([1, 3, 0, 0, 0, 2, 0xC4, 0x0B], false, default);
        Assert.Equal(["failed", "closed"], events.Select(e => e.Type));
        Assert.All(events, e => Assert.Empty(e.Hex));
        Assert.Contains("无法确认", events[0].Note);
        Assert.Equal(8, Assert.Single(wire.Attempts).Length);
    }

    [Fact]
    public async Task SerialDisconnectEndsWaitWithoutTimeout()
    {
        var wire = new ControlledWire(8);
        var events = Channel.CreateUnbounded<LinkEvent>();
        await using var link = new Link(wire, false, e => events.Writer.TryWrite(e), 1000);
        await link.SendAsync([1, 3, 0, 0, 0, 2, 0xC4, 0x0B], false, default);
        Assert.Equal("01 03 00 00 00 02 C4 0B", (await events.Reader.ReadAsync()).Hex);
        wire.Inbound.Writer.TryWrite([]);
        var closed = await events.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(2));
        Assert.Equal("closed", closed.Status);
        Assert.Contains("串口", closed.Note);
    }

    private static byte[] Rtu(params byte[] body)
    {
        var crc = Modbus.Crc16(body);
        return [.. body, (byte)crc, (byte)(crc >> 8)];
    }

    [Fact]
    public void OversizedRtuReadDoesNotOverflowOrMaskFollowingValidFrame()
    {
        var tracker = new ReplyTracker(false);
        tracker.Begin(Rtu(1, 3, 0, 0, 0, 2), 1);
        var oversized = Rtu([1, 3, 255, .. new byte[255]]);
        var valid = Rtu(1, 3, 4, 0, 1, 0, 2);
        Assert.Equal(("", ""), tracker.Receive(oversized[..256], 2));
        Assert.Equal(("reply", ""), tracker.Receive([.. oversized[256..], .. valid], 3));
    }

    [Fact]
    public void UnresolvedTimeoutHistoryNeverEvictsOldIdentityAndAcceptsAmbiguousData()
    {
        var tracker = new ReplyTracker(true);
        for (int i = 0; i < 200; i++)
        {
            tracker.Begin([0, (byte)i, 0, 0, 0, 6, 1, 3, 0, 0, 0, 1], i);
            tracker.Timeout();
        }
        tracker.Begin([0, 0, 0, 0, 0, 6, 1, 3, 0, 0, 0, 1], 201);
        var result = tracker.Receive([0, 0, 0, 0, 0, 5, 1, 3, 2, 0, 42], 202);
        Assert.Empty(result.Status);
        Assert.Contains("请重新连接", result.Note);
    }

    [Fact]
    public void RtuRequiresCrcStationFunctionAndExpectedSize()
    {
        var tracker = new ReplyTracker(false);
        tracker.Begin(Rtu(1, 3, 0, 0, 0, 2), 1);
        var invalid = Rtu(1, 0x83, 2);
        invalid[^1]++;
        Assert.Equal(("", ""), tracker.Receive(invalid, 2));
        Assert.Equal(("", ""), tracker.Receive(Rtu(2, 3, 4, 0, 1, 0, 2), 2));
        Assert.Equal(("", ""), tracker.Receive(Rtu(1, 4, 4, 0, 1, 0, 2), 2));
        Assert.Equal(("", ""), tracker.Receive(Rtu(1, 3, 2, 0, 1), 2));
        var valid = Rtu(1, 3, 4, 0, 1, 0, 2);
        Assert.Equal(("", ""), tracker.Receive(valid[..^1], 2));
        Assert.Equal(("reply", ""), tracker.Receive(valid[^1..], 3));
    }

    [Fact]
    public void RtuRecognizesSplitExceptionAndCoalescedFrames()
    {
        var tracker = new ReplyTracker(false);
        tracker.Begin(Rtu(1, 3, 0, 0, 0, 2), 1);
        var error = Rtu(1, 0x83, 2);
        Assert.Equal(("", ""), tracker.Receive([.. Rtu(2, 3, 2, 0, 1), .. error[..3]], 2));
        Assert.Equal(("exception", "设备异常，异常码 02"), tracker.Receive(error[3..], 3));
        Assert.Equal(BitConverter.ToString(error).Replace('-', ' '), tracker.MatchedHex);
    }

    [Fact]
    public void RtuLateReadAmbiguousDespiteDifferentAddress()
    {
        var tracker = new ReplyTracker(false);
        tracker.Begin(Rtu(1, 3, 0, 0, 0, 2), 1);
        tracker.Timeout();
        tracker.Begin(Rtu(1, 3, 0, 42, 0, 2), 2);
        Assert.Equal(("", "无法确认回复对应的请求，请重新连接"), tracker.Receive(Rtu(1, 3, 4, 0, 1, 0, 2), 3));
    }

    [Fact]
    public void TcpCoalescedLateReplyAndCurrentException()
    {
        var tracker = new ReplyTracker(true);
        tracker.Begin(Convert.FromHexString("000100000006010300000002"), 1);
        tracker.Timeout();
        tracker.Begin(Convert.FromHexString("000200000006010300000002"), 2);
        var bytes = Convert.FromHexString("00010000000701030400010002000200000003018302");
        Assert.Equal(("exception", "迟到的回复，设备异常，异常码 02"), tracker.Receive(bytes, 3));
        Assert.Equal("00 02 00 00 00 03 01 83 02", tracker.MatchedHex);
        tracker.Receive([0], 4);
        Assert.Null(tracker.MatchedHex);
    }

    [Fact]
    public void UnframedLateBytesAndDataAlreadyReadCannotResolveANewRequest()
    {
        var tracker = new ReplyTracker(true);
        tracker.Begin([0, 0xFF], 11);
        Assert.Equal(("", ""), tracker.Receive([0xFA], 10));
        tracker.Timeout();
        tracker.Begin([0, 0xAB], 12);
        Assert.Equal(("", "无法确认回复对应的请求，请重新连接"), tracker.Receive([0xFC], 13));
    }

    private static int FreeLoopbackPort()
    {
        using var probe = new TcpListener(IPAddress.Loopback, 0);
        probe.Start();
        return ((IPEndPoint)probe.LocalEndpoint).Port;
    }

    [Fact]
    public async Task TcpClientBindsOptionalLocalEndpointAndReportsBothEnds()
    {
        using var server = new TcpListener(IPAddress.Loopback, 0);
        server.Start();
        var remotePort = ((IPEndPoint)server.LocalEndpoint).Port;
        var localPort = FreeLoopbackPort();
        var accept = server.AcceptSocketAsync();

        var endpoint = new Endpoint("TCP", "127.0.0.1", remotePort, "", 9600, 8, "无", 1,
            Role: "client", LocalIp: "127.0.0.1", LocalPort: localPort);
        await using var link = await Link.OpenAsync(endpoint, _ => { }, default);
        using var accepted = await accept.WaitAsync(TimeSpan.FromSeconds(3));
        var info = link.GetInfo();
        Assert.Equal($"127.0.0.1:{localPort}", info.Local);
        Assert.Equal($"127.0.0.1:{remotePort}", info.Remote);
        Assert.Equal(info.Local, accepted.RemoteEndPoint?.ToString());
        Assert.Contains("127.0.0.1", Link.GetLocalAddresses());
    }

    [Fact]
    public async Task TcpServerRequiresExplicitTargetAndRejectsDisconnectedClient()
    {
        var listenPort = FreeLoopbackPort();
        var events = Channel.CreateUnbounded<LinkEvent>();
        var endpoint = new Endpoint("TCP", "", 0, "", 9600, 8, "无", 1,
            Role: "server", LocalIp: "127.0.0.1", LocalPort: listenPort);
        await using var server = await Link.OpenAsync(endpoint, e => events.Writer.TryWrite(e), default);
        async Task<LinkEvent> NextPeers()
        {
            while (true)
            {
                var ev = await events.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(4));
                if (ev.Type == "peers") return ev;
            }
        }
        using var c1 = new TcpClient();
        await c1.ConnectAsync(IPAddress.Loopback, listenPort);
        var first = (await NextPeers()).Peers![0];
        using var c2 = new TcpClient();
        await c2.ConnectAsync(IPAddress.Loopback, listenPort);
        await NextPeers();

        await Assert.ThrowsAsync<InvalidOperationException>(() => server.SendAsync([0x11], false, default));
        Assert.False(c1.GetStream().DataAvailable);
        Assert.False(c2.GetStream().DataAvailable);
        c1.Dispose();
        await NextPeers();
        await Assert.ThrowsAsync<InvalidOperationException>(() => server.SendAsync([0x22], false, default, false, first.Id));
        Assert.False(c2.GetStream().DataAvailable);
    }

    [Fact]
    public async Task TcpServerListensAcceptsMultipleClientsRoutesAndBroadcastsRealBytes()
    {
        var listenPort = FreeLoopbackPort();
        var events = Channel.CreateUnbounded<LinkEvent>();
        var endpoint = new Endpoint("TCP", "", 0, "", 9600, 8, "无", 1,
            Role: "server", LocalIp: "127.0.0.1", LocalPort: listenPort);
        await using var server = await Link.OpenAsync(endpoint, e => events.Writer.TryWrite(e), default);
        Assert.True(server.IsServer);
        Assert.Equal($"127.0.0.1:{listenPort}", server.GetInfo().Local);

        async Task<LinkEvent> Next(string type)
        {
            while (true)
            {
                var ev = await events.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(4));
                if (ev.Type == type) return ev;
            }
        }

        using var c1 = new TcpClient();
        await c1.ConnectAsync(IPAddress.Loopback, listenPort);
        var peers1 = await Next("peers");
        Assert.Single(peers1.Peers!);

        using var c2 = new TcpClient();
        await c2.ConnectAsync(IPAddress.Loopback, listenPort);
        var peers2 = await Next("peers");
        Assert.Equal(2, peers2.Peers!.Length);

        var p1 = peers2.Peers[0];
        var p2 = peers2.Peers[1];
        var confirmedIds = new[] { p1.Id, p2.Id };
        var changed = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            server.SendAsync([0x77], false, default, false, "all", [p1.Id]));
        Assert.Equal("客户端已变更，请重新确认", changed.Message);
        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            server.SendAsync([0x77], false, default, false, "all", [p1.Id, p1.Id]));
        Assert.False(c1.GetStream().DataAvailable);
        Assert.False(c2.GetStream().DataAvailable);
        await c1.GetStream().WriteAsync(new byte[] { 0x41, 0x54 });
        var rx = await Next("rx");
        Assert.Equal("41 54", rx.Hex);
        Assert.Equal(p1.Address, rx.Peer);

        // Send only to c1.
        await server.SendAsync([0x4F, 0x4B], false, default, false, p1.Id);
        var tx = await Next("tx");
        Assert.Equal("4F 4B", tx.Hex);
        Assert.Equal("sent", tx.Status);
        Assert.Null(tx.ElapsedMs);
        var buf1 = new byte[16];
        var n1 = await c1.GetStream().ReadAsync(buf1).AsTask().WaitAsync(TimeSpan.FromSeconds(3));
        Assert.Equal(new byte[] { 0x4F, 0x4B }, buf1[..n1]);
        Assert.False(c2.GetStream().DataAvailable);

        // Broadcast to all connected clients.
        await server.SendAsync([0xAA, 0x55], false, default, false, "all");
        var n1b = await c1.GetStream().ReadAsync(buf1).AsTask().WaitAsync(TimeSpan.FromSeconds(3));
        var buf2 = new byte[16];
        var n2 = await c2.GetStream().ReadAsync(buf2).AsTask().WaitAsync(TimeSpan.FromSeconds(3));
        Assert.Equal(new byte[] { 0xAA, 0x55 }, buf1[..n1b]);
        Assert.Equal(new byte[] { 0xAA, 0x55 }, buf2[..n2]);

        // A confirmed snapshot sends to exactly those clients, independent of order.
        await server.SendAsync([0xBB], false, default, false, "all", [p2.Id, p1.Id]);
        Assert.Equal(1, await c1.GetStream().ReadAsync(buf1).AsTask().WaitAsync(TimeSpan.FromSeconds(3)));
        Assert.Equal(0xBB, buf1[0]);
        Assert.Equal(1, await c2.GetStream().ReadAsync(buf2).AsTask().WaitAsync(TimeSpan.FromSeconds(3)));
        Assert.Equal(0xBB, buf2[0]);

        // Closing c1 removes it from peer list while keeping c2 and the listener alive.
        c1.Dispose();
        var peersAfter = await Next("peers");
        Assert.Single(peersAfter.Peers!);
        Assert.Equal(p2.Id, peersAfter.Peers![0].Id);
        changed = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            server.SendAsync([0x77], false, default, false, "all", confirmedIds));
        Assert.Equal("客户端已变更，请重新确认", changed.Message);
        Assert.False(c2.GetStream().DataAvailable);
        await c2.GetStream().WriteAsync(new byte[] { 0x01, 0x02 });
        var rx2 = await Next("rx");
        Assert.Equal("01 02", rx2.Hex);
        Assert.Equal(p2.Address, rx2.Peer);
    }
}
