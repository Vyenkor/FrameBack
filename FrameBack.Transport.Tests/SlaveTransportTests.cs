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

    [Fact]
    public async Task TcpSlaveHandlesPartialStickyAndMultiClientFrames()
    {
        var port = FindFreePort();
        var slave = new SlaveDevice(new SlaveConfig(
            UnitId: 1,
            HoldingRegisters: 16,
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
    public async Task RtuSlaveHandlesFragmentationCrcResyncBroadcastAndExceptions()
    {
        var wire = new MockSerialWire();
        var slave = new SlaveDevice(new SlaveConfig(
            UnitId: 2,
            Coils: 8,
            HoldingRegisters: 8,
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
    }
}
