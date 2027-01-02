using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Threading.Channels;
using FrameBack.Protocol;
using Xunit;

namespace FrameBack.Transport.Tests;

public sealed class SlaveTransportTests
{
    private static int FindFreePort()
    {
        using var probe = new TcpListener(IPAddress.Loopback, 0);
        probe.Start();
        return ((IPEndPoint)probe.LocalEndpoint).Port;
    }

    private static byte[] RtuFrame(params byte[] body)
    {
        var crc = Modbus.Crc16(body);
        return [.. body, (byte)crc, (byte)(crc >> 8)];
    }

    private static async Task<byte[]> ReadExactAsync(NetworkStream stream, int length)
    {
        var buf = new byte[length];
        var read = 0;
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(4));
        while (read < length)
        {
            var n = await stream.ReadAsync(buf.AsMemory(read, length - read), cts.Token);
            if (n == 0) throw new EndOfStreamException();
            read += n;
        }
        return buf;
    }

    private sealed class MockSerialWire : IWire
    {
        public readonly Channel<byte[]> Inbound = Channel.CreateUnbounded<byte[]>();
        public readonly Channel<byte[]> Outbound = Channel.CreateUnbounded<byte[]>();

        public async ValueTask<int> ReadAsync(byte[] buffer, CancellationToken token)
        {
            var chunk = await Inbound.Reader.ReadAsync(token);
            chunk.CopyTo(buffer, 0);
            return chunk.Length;
        }

        public ValueTask<int> WriteAsync(ReadOnlyMemory<byte> bytes, CancellationToken token)
        {
            Outbound.Writer.TryWrite(bytes.ToArray());
            return new(bytes.Length);
        }

        public void Dispose() { }
    }

    private sealed class PartialThenFailingSerialWire : IWire
    {
        public readonly Channel<byte[]> Inbound = Channel.CreateUnbounded<byte[]>();
        private int writes;

        public async ValueTask<int> ReadAsync(byte[] buffer, CancellationToken token)
        {
            var chunk = await Inbound.Reader.ReadAsync(token);
            chunk.CopyTo(buffer, 0);
            return chunk.Length;
        }

        public ValueTask<int> WriteAsync(ReadOnlyMemory<byte> bytes, CancellationToken token)
        {
            if (Interlocked.Increment(ref writes) == 1) return new(Math.Min(2, bytes.Length));
            throw new IOException("simulated serial write failure");
        }

        public void Dispose() { }
    }

    [Fact]
    public async Task TcpSlaveHandlesPartialStickyAndMultiClientFrames()
    {
        var port = FindFreePort();
        var slave = new SlaveDevice(new SlaveConfig(
            UnitId: 1,
            InitialValues: [new("holdingRegisters", 0, 0x000A), new("holdingRegisters", 1, 0x0014)]));
        var events = Channel.CreateUnbounded<LinkEvent>();
        var changes = Channel.CreateUnbounded<SlaveSnapshot>();
        var ep = new Endpoint("TCP", "", 0, "", 9600, 8, "无", 1, Role: "slave", LocalIp: "127.0.0.1", LocalPort: port);

        await using var link = await Link.OpenAsync(ep, e => events.Writer.TryWrite(e), default,
            slave: slave, onSlaveChanged: s => changes.Writer.TryWrite(s));
        Assert.True(link.IsSlave);
        await Assert.ThrowsAsync<InvalidOperationException>(() => link.SendAsync([1, 2], false, default));

        using var master1 = new TcpClient();
        using var master2 = new TcpClient();
        await master1.ConnectAsync(IPAddress.Loopback, port);
        await master2.ConnectAsync(IPAddress.Loopback, port);
        var s1 = master1.GetStream();
        var s2 = master2.GetStream();

        // Master 1 sends a partial (split) FC 06 write to register 0 = 0x1234
        byte[] writeReq = [0x00, 0x01, 0x00, 0x00, 0x00, 0x06, 0x01, 0x06, 0x00, 0x00, 0x12, 0x34];
        await s1.WriteAsync(writeReq.AsMemory(0, 5));
        await Task.Delay(30);
        // Meanwhile Master 2 sends a complete read before Master 1 finishes its partial frame
        byte[] readBefore = [0x00, 0x10, 0x00, 0x00, 0x00, 0x06, 0x01, 0x03, 0x00, 0x00, 0x00, 0x02];
        await s2.WriteAsync(readBefore);
        var m2Reply1 = await ReadExactAsync(s2, 13);
        Assert.Equal(new byte[] { 0x00, 0x10, 0x00, 0x00, 0x00, 0x07, 0x01, 0x03, 0x04, 0x00, 0x0A, 0x00, 0x14 }, m2Reply1);

        // Now Master 1 sends the rest of its write frame + a sticky read frame in one TCP write
        byte[] readAfter = [0x00, 0x02, 0x00, 0x00, 0x00, 0x06, 0x01, 0x03, 0x00, 0x00, 0x00, 0x02];
        byte[] combined = [.. writeReq[5..], .. readAfter];
        await s1.WriteAsync(combined);

        var m1WriteReply = await ReadExactAsync(s1, 12);
        Assert.Equal(writeReq, m1WriteReply);
        var m1ReadReply = await ReadExactAsync(s1, 13);
        Assert.Equal(new byte[] { 0x00, 0x02, 0x00, 0x00, 0x00, 0x07, 0x01, 0x03, 0x04, 0x12, 0x34, 0x00, 0x14 }, m1ReadReply);

        var snapshot = await changes.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(3));
        Assert.Equal((ushort)0x1234, snapshot.HoldingRegisters[0]);

        // Master 2 now reads the updated value written by Master 1
        byte[] readAgain = [0x00, 0x11, 0x00, 0x00, 0x00, 0x06, 0x01, 0x03, 0x00, 0x00, 0x00, 0x01];
        await s2.WriteAsync(readAgain);
        var m2Reply2 = await ReadExactAsync(s2, 11);
        Assert.Equal(new byte[] { 0x00, 0x11, 0x00, 0x00, 0x00, 0x05, 0x01, 0x03, 0x02, 0x12, 0x34 }, m2Reply2);
    }

    [Fact]
    public async Task TcpSlavePublishesInterleavedMultiMasterEventsInWireOrder()
    {
        var port = FindFreePort();
        var slave = new SlaveDevice(new SlaveConfig(UnitId: 1,
            Response: new SlaveResponseSettings(Mode: SlaveResponseMode.Delay, DelayMilliseconds: 150)));
        var events = Channel.CreateUnbounded<LinkEvent>();
        var ep = new Endpoint("TCP", "", 0, "", 9600, 8, "无", 1, Role: "slave", LocalIp: "127.0.0.1", LocalPort: port);
        await using var link = await Link.OpenAsync(ep, e => events.Writer.TryWrite(e), default,
            slave: slave, onSlaveChanged: null);

        using var master1 = new TcpClient();
        using var master2 = new TcpClient();
        await master1.ConnectAsync(IPAddress.Loopback, port);
        await master2.ConnectAsync(IPAddress.Loopback, port);
        byte[] request1 = [0x00, 0x01, 0x00, 0x00, 0x00, 0x06, 0x01, 0x03, 0x00, 0x00, 0x00, 0x01];
        byte[] request2 = [0x00, 0x02, 0x00, 0x00, 0x00, 0x06, 0x01, 0x03, 0x00, 0x00, 0x00, 0x01];
        await master1.GetStream().WriteAsync(request1);
        await master2.GetStream().WriteAsync(request2);

        var seen = new List<LinkEvent>();
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(4));
        while (seen.Count(e => e.Type == "tx") < 2)
        {
            var e = await events.Reader.ReadAsync(cts.Token);
            if (e.Type is "rx" or "tx") seen.Add(e);
        }

        Assert.Equal(["rx", "rx", "tx", "tx"], seen.Select(e => e.Type).ToArray());
        Assert.Equal(
            [BitConverter.ToString(request1).Replace('-', ' '), BitConverter.ToString(request2).Replace('-', ' ')],
            seen.Take(2).Select(e => e.Hex).Order().ToArray());
        Assert.NotEqual(seen[0].Peer, seen[1].Peer);
    }

    [Fact]
    public async Task RtuSlaveHandlesFragmentationCrcResyncBroadcastAndExceptions()
    {
        var wire = new MockSerialWire();
        var slave = new SlaveDevice(new SlaveConfig(
            UnitId: 2,
            InitialValues: [new("holdingRegisters", 0, 0x0055)]));
        var events = Channel.CreateUnbounded<LinkEvent>();
        var changes = Channel.CreateUnbounded<SlaveSnapshot>();

        await using var link = new Link(wire, tcp: false, e => events.Writer.TryWrite(e), 3000,
            slave: slave, onSlaveChanged: s => changes.Writer.TryWrite(s));

        // 1. Garbage prefix + fragmented FC 03 read
        var reqRead = RtuFrame(0x02, 0x03, 0x00, 0x00, 0x00, 0x01);
        wire.Inbound.Writer.TryWrite([0xFF, 0xEE, .. reqRead[..3]]);
        wire.Inbound.Writer.TryWrite(reqRead[3..]);
        var reply1 = await wire.Outbound.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(3));
        Assert.Equal(RtuFrame(0x02, 0x03, 0x02, 0x00, 0x55), reply1);

        // 2. Fragmented FC 10 write multiple registers
        var reqWrite = RtuFrame(0x02, 0x10, 0x00, 0x01, 0x00, 0x02, 0x04, 0x01, 0x02, 0x03, 0x04);
        wire.Inbound.Writer.TryWrite(reqWrite[..5]);
        wire.Inbound.Writer.TryWrite(reqWrite[5..9]);
        wire.Inbound.Writer.TryWrite(reqWrite[9..]);
        var reply2 = await wire.Outbound.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(3));
        Assert.Equal(RtuFrame(0x02, 0x10, 0x00, 0x01, 0x00, 0x02), reply2);
        var snap = await changes.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(3));
        Assert.Equal((ushort)0x0102, snap.HoldingRegisters[1]);
        Assert.Equal((ushort)0x0304, snap.HoldingRegisters[2]);

        // 3. Broadcast write (station 0) -> updates data silently, no response
        var bcast = RtuFrame(0x00, 0x06, 0x00, 0x00, 0x00, 0x99);
        wire.Inbound.Writer.TryWrite(bcast);
        var snapBcast = await changes.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(3));
        Assert.Equal((ushort)0x0099, snapBcast.HoldingRegisters[0]);
        Assert.False(wire.Outbound.Reader.TryRead(out _));

        // 4. Illegal function code -> exception 01
        var illegalFn = RtuFrame(0x02, 0x07, 0x00, 0x00);
        wire.Inbound.Writer.TryWrite(illegalFn);
        var replyErr = await wire.Outbound.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(3));
        Assert.Equal(RtuFrame(0x02, 0x87, 0x01), replyErr);

        // 5. Complete malformed FC16 frame with byteCount 0 -> exception 03
        var badByteCount = RtuFrame(0x02, 0x10, 0x00, 0x00, 0x00, 0x01, 0x00);
        wire.Inbound.Writer.TryWrite(badByteCount);
        var replyBadCount = await wire.Outbound.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(3));
        Assert.Equal(RtuFrame(0x02, 0x90, 0x03), replyBadCount);
    }
    [Fact]
    public async Task RtuSlaveWaitsInterframeGapBeforeResponding()
    {
        var wire = new MockSerialWire();
        await using var link = new Link(wire, tcp: false, _ => { }, 3000,
            slave: new SlaveDevice(new SlaveConfig(UnitId: 2)), rtuResponseGapMs: 30);

        var started = Stopwatch.GetTimestamp();
        wire.Inbound.Writer.TryWrite(RtuFrame(0x02, 0x03, 0x00, 0x00, 0x00, 0x01));
        await wire.Outbound.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(3));
        Assert.True(Stopwatch.GetElapsedTime(started).TotalMilliseconds >= 25,
            $"response started after {Stopwatch.GetElapsedTime(started).TotalMilliseconds:0.0} ms");
    }

    [Fact]
    public async Task RtuSlaveRecoversAfterBadCrcAndLogsNoiseBytes()
    {
        var wire = new MockSerialWire();
        var events = Channel.CreateUnbounded<LinkEvent>();
        await using var link = new Link(wire, tcp: false, e => events.Writer.TryWrite(e), 3000,
            slave: new SlaveDevice(new SlaveConfig(UnitId: 2)));

        var good = RtuFrame(0x02, 0x03, 0x00, 0x00, 0x00, 0x01);
        var bad = (byte[])good.Clone();
        bad[^1] ^= 0x01;
        wire.Inbound.Writer.TryWrite([.. bad, .. Enumerable.Range(0, 10).SelectMany(_ => good)]);

        for (var i = 0; i < 10; i++)
            await wire.Outbound.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(3));

        var received = new List<LinkEvent>();
        while (events.Reader.TryRead(out var e)) received.Add(e);
        var rx = received.Where(e => e.Type == "rx").ToArray();
        Assert.Equal(11, rx.Length);
        Assert.Equal("invalid", rx[0].Status);
        Assert.Equal(BitConverter.ToString(bad).Replace('-', ' '), rx[0].Hex);
        Assert.Contains("无法解析", rx[0].Note);
        Assert.Equal(10, rx.Count(e => e.Status != "invalid"));
    }

    [Fact]
    public async Task RtuSlaveLogsFullBadCrcFrameAfterIdle()
    {
        var wire = new MockSerialWire();
        var events = Channel.CreateUnbounded<LinkEvent>();
        await using var link = new Link(wire, tcp: false, e => events.Writer.TryWrite(e), 3000,
            slave: new SlaveDevice(new SlaveConfig(UnitId: 2)));

        var bad = RtuFrame(0x02, 0x03, 0x00, 0x00, 0x00, 0x01);
        bad[^1] ^= 0x01;
        wire.Inbound.Writer.TryWrite(bad);

        var invalid = await events.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(2));
        Assert.Equal("rx", invalid.Type);
        Assert.Equal("invalid", invalid.Status);
        Assert.Equal(BitConverter.ToString(bad).Replace('-', ' '), invalid.Hex);
        Assert.Contains("无法解析", invalid.Note);
    }

    [Fact]
    public async Task RtuSlaveLogsPartialResponseWriteFailure()
    {
        var wire = new PartialThenFailingSerialWire();
        var events = Channel.CreateUnbounded<LinkEvent>();
        await using var link = new Link(wire, tcp: false, e => events.Writer.TryWrite(e), 3000,
            slave: new SlaveDevice(new SlaveConfig(UnitId: 2)));

        wire.Inbound.Writer.TryWrite(RtuFrame(0x02, 0x03, 0x00, 0x00, 0x00, 0x01));
        var rx = await events.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(3));
        var partialTx = await events.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(3));
        var failed = await events.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(3));
        var closed = await events.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(3));

        Assert.Equal("rx", rx.Type);
        Assert.Equal("tx", partialTx.Type);
        Assert.Equal("02 03", partialTx.Hex);
        Assert.Equal("", partialTx.Status);
        Assert.Equal("failed", failed.Type);
        Assert.Equal("failed", failed.Status);
        Assert.Contains("已确认发送 2 字节，后续写入结果未知", failed.Note);
        Assert.Equal("closed", closed.Type);
    }

    [Fact]
    public async Task RtuSlaveAppliesSilentDelayAndFixedBusyUnderFragmentedInput()
    {
        static async Task<(MockSerialWire Wire, Link Link)> Start(SlaveResponseSettings policy, List<LinkEvent> events)
        {
            var wire = new MockSerialWire();
            var slave = new SlaveDevice(new SlaveConfig(UnitId: 2, Response: policy));
            var link = new Link(wire, tcp: false, e => events.Add(e), 3000, slave: slave);
            await Task.Yield();
            return (wire, link);
        }

        var events = new List<LinkEvent>();
        var links = new List<Link>();
        var (silentWire, silentLink) = await Start(new SlaveResponseSettings(Mode: SlaveResponseMode.Silent), events);
        links.Add(silentLink);
        var read = RtuFrame(0x02, 0x03, 0x00, 0x00, 0x00, 0x01);
        silentWire.Inbound.Writer.TryWrite(read[..4]);
        silentWire.Inbound.Writer.TryWrite(read[4..]);
        await Task.Delay(160);
        Assert.False(silentWire.Outbound.Reader.TryRead(out _));

        var (delayedWire, delayedLink) = await Start(new SlaveResponseSettings(Mode: SlaveResponseMode.Delay, DelayMilliseconds: 130), events);
        links.Add(delayedLink);
        var started = Stopwatch.GetTimestamp();
        delayedWire.Inbound.Writer.TryWrite(read[..3]);
        delayedWire.Inbound.Writer.TryWrite(read[3..]);
        var delayedReply = await delayedWire.Outbound.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(3));
        Assert.Equal(RtuFrame(0x02, 0x03, 0x02, 0x00, 0x00), delayedReply);
        Assert.True(Stopwatch.GetElapsedTime(started).TotalMilliseconds >= 100);

        var (faultyWire, faultyLink) = await Start(new SlaveResponseSettings(Mode: SlaveResponseMode.Busy), events);
        links.Add(faultyLink);
        faultyWire.Inbound.Writer.TryWrite(read);
        var exception = await faultyWire.Outbound.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(3));
        Assert.Equal(RtuFrame(0x02, 0x83, 0x06), exception);
        foreach (var link in links) await link.DisposeAsync();
    }

    [Fact]
    public async Task TcpSlaveAppliesSilentDelayAndFixedBusyResponse()
    {
        static async Task<(Link Link, int Port)> Start(SlaveResponseSettings policy)
        {
            var port = FindFreePort();
            var slave = new SlaveDevice(new SlaveConfig(UnitId: 1, Response: policy));
            var ep = new Endpoint("TCP", "", 0, "", 9600, 8, "无", 1, Role: "slave", LocalIp: "127.0.0.1", LocalPort: port);
            var link = await Link.OpenAsync(ep, _ => { }, default, slave: slave);
            return (link, port);
        }
        static byte[] ReadRequest() => [0x00, 0x01, 0x00, 0x00, 0x00, 0x06, 0x01, 0x03, 0x00, 0x00, 0x00, 0x01];

        var (silentLink, silentPort) = await Start(new SlaveResponseSettings(Mode: SlaveResponseMode.Silent));
        await using (silentLink)
        {
            using var master = new TcpClient();
            await master.ConnectAsync(IPAddress.Loopback, silentPort);
            var stream = master.GetStream();
            await stream.WriteAsync(ReadRequest());
            await Task.Delay(150);
            Assert.False(stream.DataAvailable);
        }

        var (delayLink, delayPort) = await Start(new SlaveResponseSettings(Mode: SlaveResponseMode.Delay, DelayMilliseconds: 120));
        await using (delayLink)
        {
            using var master = new TcpClient();
            await master.ConnectAsync(IPAddress.Loopback, delayPort);
            var stream = master.GetStream();
            var request = ReadRequest();
            var started = Stopwatch.GetTimestamp();
            await stream.WriteAsync(request.AsMemory(0, 5));
            await stream.WriteAsync(request.AsMemory(5));
            var reply = await ReadExactAsync(stream, 11);
            Assert.Equal(0x03, reply[7]);
            Assert.True(Stopwatch.GetElapsedTime(started).TotalMilliseconds >= 95);
        }

        var (faultLink, faultPort) = await Start(new SlaveResponseSettings(Mode: SlaveResponseMode.Busy));
        await using (faultLink)
        {
            using var master = new TcpClient();
            await master.ConnectAsync(IPAddress.Loopback, faultPort);
            var stream = master.GetStream();
            await stream.WriteAsync(ReadRequest());
            var reply = await ReadExactAsync(stream, 9);
            Assert.Equal(new byte[] { 0x00, 0x01, 0x00, 0x00, 0x00, 0x03, 0x01, 0x83, 0x06 }, reply);
        }
    }

}
