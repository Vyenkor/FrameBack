using System.Net;
using System.Net.Sockets;
using System.Threading.Channels;
using Xunit;

namespace FrameBack.Transport.Tests;

public class LoopbackTests
{
    private static readonly byte[] Read = Convert.FromHexString("000100000006010300000002");
    private static readonly byte[] Reply = Convert.FromHexString("000100000007010304000C0001");
    private static readonly byte[] Error = Convert.FromHexString("000100000003018302");
    private static readonly Endpoint Target = new("TCP", "127.0.0.1", 0, "", 0, 0, "", 0);

    private sealed record Peer(Link Client, TcpClient Server, ChannelReader<LinkEvent> Events) : IAsyncDisposable
    {
        internal static async Task<Peer> Open(int timeout = 2000)
        {
            using var listener = new TcpListener(IPAddress.Loopback, 0);
            listener.Start();
            var incoming = listener.AcceptTcpClientAsync();
            var channel = Channel.CreateUnbounded<LinkEvent>();
            var target = Target with { Port = ((IPEndPoint)listener.LocalEndpoint).Port };
            var client = await Link.OpenAsync(target, e => channel.Writer.TryWrite(e), default, timeout);
            return new(client, await incoming.WaitAsync(TimeSpan.FromSeconds(3)), channel.Reader);
        }

        internal async Task<LinkEvent> Next(string type, string status = "")
        {
            var e = await Events.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(5));
            Assert.Equal(type, e.Type);
            Assert.Equal(status, e.Status);
            Assert.Matches(@"^\d\d:\d\d:\d\d\.\d{3}$", e.Time);
            return e;
        }

        internal async Task Send(byte[] data, bool write = false, bool crcSelected = false)
        {
            await Client.SendAsync(data, write, default, crcSelected);
            var seen = new byte[data.Length];
            await Server.GetStream().ReadExactlyAsync(seen).AsTask().WaitAsync(TimeSpan.FromSeconds(3));
            Assert.Equal(data, seen);
            Assert.Equal(BitConverter.ToString(data).Replace('-', ' '), (await Next("tx")).Hex);
        }

        internal async Task Return(byte[] data) => await Server.GetStream().WriteAsync(data);

        public async ValueTask DisposeAsync()
        {
            await Client.DisposeAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(3));
            Server.Dispose();
        }
    }

    [Fact]
    public async Task IndependentPeerSeesOneUnmodifiedRequestAndControlsReplies()
    {
        await using var peer = await Peer.Open();
        foreach (byte b in new byte[] { 0xA1, 0xFE })
        {
            await peer.Send([0, 0, 0x91, 0xFF]);
            await peer.Return([0, b]);
            Assert.Equal($"00 {b:X2}", (await peer.Next("rx", "reply")).Hex);
        }
        await peer.Client.DisposeAsync();
        Assert.Equal(0, await peer.Server.GetStream().ReadAsync(new byte[1]));
        Assert.False(peer.Events.TryRead(out _));
    }

    [Fact]
    public async Task KeepsIdleAndFragmentedDataInReadOrderAndRejectsConcurrentRequests()
    {
        await using var peer = await Peer.Open();
        await peer.Return([0xFA]);
        Assert.Equal("FA", (await peer.Next("rx")).Hex);
        await peer.Send(Read);
        await peer.Return(Reply[..4]);
        Assert.Equal("00 01 00 00", (await peer.Next("rx")).Hex);
        await Assert.ThrowsAsync<InvalidOperationException>(() => peer.Client.SendAsync(Read, false, default));
        await peer.Return(Reply[4..]);
        Assert.Equal("00 07 01 03 04 00 0C 00 01", (await peer.Next("rx", "reply")).Hex);
        await peer.Send(Read);
        await peer.Return(Error[..8]);
        Assert.Empty((await peer.Next("rx")).Note);
        await peer.Return(Error[8..]);
        Assert.Equal("设备异常，异常码 02", (await peer.Next("rx", "exception")).Note);
        peer.Server.Dispose();
        Assert.NotEmpty((await peer.Next("closed", "closed")).Note);
    }

    [Fact]
    public async Task TimeoutDoesNotRetryOrInventBytesAndLateDataNeverResolvesDifferentRequest()
    {
        await using var peer = await Peer.Open(400);
        await peer.Send(Read);
        Assert.Empty((await peer.Next("timeout", "timeout")).Hex);
        var second = Read.ToArray();
        second[1] = 2;
        await peer.Send(second);
        await peer.Return(Reply);
        Assert.Equal("迟到的回复", (await peer.Next("rx")).Note);
        var actual = Reply.ToArray();
        actual[1] = 2;
        await peer.Return(actual);
        await peer.Next("rx", "reply");
        await peer.Client.DisposeAsync();
        Assert.Equal(0, await peer.Server.GetStream().ReadAsync(new byte[1]));
    }

    [Fact]
    public async Task WriteRequiresEchoOfEntireTargetAndValue()
    {
        await using var peer = await Peer.Open(400);
        byte[] data = Convert.FromHexString("00010000000601060000ABCD");
        await peer.Send(data, true);
        await peer.Return([.. data[..^1], 0]);
        await peer.Next("rx");
        await peer.Return(data);
        Assert.Empty((await peer.Next("rx", "reply")).Note);
        await peer.Send(data, true);
        Assert.Equal("未收到回复，请先读取核对", (await peer.Next("timeout", "timeout")).Note);
        await peer.Send(data, true);
        await peer.Return(data);
        Assert.Equal("无法确认回复对应的请求，请重新连接", (await peer.Next("rx")).Note);
        await peer.Next("timeout", "timeout");
    }

    [Fact]
    public async Task DisposeStopsPendingReadWithoutFailureOrTimeout()
    {
        await using var peer = await Peer.Open(200);
        await peer.Send(Read);
        await peer.Client.DisposeAsync();
        await Task.Delay(300);
        Assert.False(peer.Events.TryRead(out _));
        await Assert.ThrowsAsync<InvalidOperationException>(() => peer.Client.SendAsync(Read, false, default));
    }

    [Fact]
    public async Task TwoOpenLinksDoNotShareWaitingStateOrReplies()
    {
        await using var a = await Peer.Open();
        await using var b = await Peer.Open();
        await Task.WhenAll(a.Send(Read), b.Send(Read));
        await b.Return(Error);
        await b.Next("rx", "exception");
        Assert.False(a.Events.TryRead(out _));
        await a.Return(Reply);
        await a.Next("rx", "reply");
    }

    [Fact]
    public async Task RepeatedOpenAndConcurrentCloseReleaseTheRemoteSocket()
    {
        for (int i = 0; i < 10; i++)
        {
            await using var peer = await Peer.Open();
            if (i % 2 == 0) await peer.Send(Read);
            await Task.WhenAll(peer.Client.DisposeAsync().AsTask(), peer.Client.DisposeAsync().AsTask())
                .WaitAsync(TimeSpan.FromSeconds(2));
            var eof = peer.Server.GetStream().ReadAsync(new byte[1]).AsTask();
            Assert.Equal(0, await eof.WaitAsync(TimeSpan.FromSeconds(2)));
            Assert.False(peer.Events.TryRead(out _));
        }
    }

    [Fact]
    public async Task CustomFunctionWithMbapLogsArbitraryDataAndWaitsForCorrectHeader()
    {
        await using var peer = await Peer.Open();
        await peer.Send(Convert.FromHexString("0007000000030141FF"));
        await peer.Return([0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]);
        Assert.Equal("FF FF FF FF FF FF", (await peer.Next("rx")).Hex);
        await peer.Return(Convert.FromHexString("000700000003014100"));
        await peer.Next("rx", "reply");
    }

    [Fact]
    public async Task CrcBytesOnTcpCannotBeMistakenForUnitAndFunction()
    {
        await using var peer = await Peer.Open(500);
        var frame = Convert.FromHexString("010300000002C40B");
        foreach (bool selected in new[] { true, false })
        {
            await peer.Send(frame, crcSelected: selected);
            await peer.Return([0x00, 0xA0, 0xFF]);
            Assert.Equal("00 A0 FF", (await peer.Next("rx", "reply")).Hex);
            await peer.Send(frame, crcSelected: selected);
            await peer.Return(Convert.FromHexString("018302C0F1"));
            Assert.Equal("设备异常，异常码 02", (await peer.Next("rx", "exception")).Note);
        }
        await peer.Send(Read);
        await peer.Return(Reply[..3]);
        await peer.Next("rx");
        await peer.Return(Reply[3..]);
        await peer.Next("rx", "reply");
    }

    [Fact]
    public async Task ClosedLoopbackPortFailsInChinese()
    {
        using var socket = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp);
        socket.Bind(new IPEndPoint(IPAddress.Loopback, 0));
        var target = Target with { Port = ((IPEndPoint)socket.LocalEndPoint!).Port };
        var error = await Assert.ThrowsAsync<IOException>(() => Link.OpenAsync(target, _ => Assert.Fail(), default));
        Assert.Contains("端口", error.Message);
    }
}
