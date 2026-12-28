using System.IO.Ports;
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
        using var other = (Serial with { Parity = "奇", Stop = 2, Bits = 7 }).CreatePort();
        Assert.Equal(Parity.Odd, other.Parity);
        Assert.Equal(StopBits.Two, other.StopBits);
        Assert.Equal(7, other.DataBits);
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
        public readonly Channel<byte[]> Inbound = Channel.CreateUnbounded<byte[]>();
        public bool IsDisposed;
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
}
