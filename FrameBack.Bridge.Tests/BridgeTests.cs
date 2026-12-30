using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using System.Text.Json;
using System.Threading.Channels;
using FrameBack.Transport;
using Xunit;

namespace FrameBack.Bridge.Tests;

public sealed class BridgeTests : IAsyncLifetime
{
    private readonly DesktopBridge _bridge;
    private readonly ConcurrentDictionary<long, JsonElement> _responses = new();
    private readonly Channel<JsonElement> _events = Channel.CreateUnbounded<JsonElement>();
    private readonly List<string> _window = [];
    private readonly TcpListener _server = new(IPAddress.Loopback, 0);

    public BridgeTests()
    {
        _bridge = new(json =>
        {
            var message = JsonSerializer.Deserialize<JsonElement>(json);
            if (message.GetProperty("type").GetString() == "event")
                _events.Writer.TryWrite(message);
            else _responses[message.GetProperty("id").GetInt64()] = message;
        }, _window.Add);
        _server.Start();
    }

    public Task InitializeAsync() => Task.CompletedTask;

    public async Task DisposeAsync()
    {
        await _bridge.DisposeAsync();
        _server.Stop();
    }

    private object Endpoint => new
    {
        protocol = "TCP", ip = "127.0.0.1", port = ((IPEndPoint)_server.LocalEndpoint).Port,
        serial = "", speed = 9600, bits = 8, parity = "无", stop = 1
    };

    private async Task<JsonElement> Call(object command, string? error = null)
    {
        var json = JsonSerializer.Serialize(command);
        var id = JsonSerializer.Deserialize<JsonElement>(json).GetProperty("id").GetInt64();
        await _bridge.DispatchAsync(Origin.Page, json).WaitAsync(TimeSpan.FromSeconds(6));
        Assert.True(_responses.TryRemove(id, out var response));
        Assert.Equal(error, response.GetProperty("error").GetString());
        return response.GetProperty("data");
    }

    private async Task<JsonElement> Event(string kind, string session = "s1", int generation = 2)
    {
        var message = await _events.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(4));
        Assert.Equal(session, message.GetProperty("session").GetString());
        Assert.Equal(generation, message.GetProperty("generation").GetInt32());
        var data = message.GetProperty("data");
        Assert.Equal(kind, data.GetProperty("type").GetString());
        Assert.Matches(@"^\d\d:\d\d:\d\d\.\d{3}$", data.GetProperty("time").GetString());
        return data;
    }

    [Fact]
    public async Task RejectsUnknownOriginMalformedCommandsAndReplays()
    {
        const string payload = """{"id":1,"action":"close"}""";
        foreach (var url in new[] { "about:blank", Origin.Page + "#state", "http://frameback.local/index.html",
                      "https://frameback.local.bad/index.html", "https://frameback.local/test.html" })
            await _bridge.DispatchAsync(url, payload);
        foreach (var message in new[] { "{}", "null", """{"action":"close","id":1,"extra":5}""",
            """{"id":1,"id":2,"action":"close"}""", """{"id":1,"action":null}""", "{ bad" })
            await _bridge.DispatchAsync(Origin.Page, message);
        Assert.Empty(_responses);
        Assert.Empty(_window);
        await _bridge.DispatchAsync(Origin.Page, payload);
        await _bridge.DispatchAsync(Origin.Page, payload);
        Assert.Equal(["close"], _window);
        Assert.Single(_responses);
    }

    [Fact]
    public async Task OnlyEnumeratesOsPortsAndFreezesProtocol()
    {
        var ports = await Call(new { id = 1, action = "ports" });
        Assert.Equal(Link.GetPorts(), ports.Deserialize<string[]>());
        await Call(new { id = 2, action = "create", protocol = "RTU", session = "s1" });
        await Call(new { id = 3, action = "create", protocol = "TCP", session = "s1" }, "会话已存在");
        await Call(new { id = 4, action = "open", session = "s1", endpoint = Endpoint }, "连接参数与会话协议不一致");
        var preview = await Call(new { id = 5, action = "preview", session = "s1", kind = "build", version = 1,
            fields = new { unit = "1", station = "1", fn = "3", addr = "0", qty = "2", value = "", coil = "", tid = 1 } });
        Assert.Equal("01 03 00 00 00 02 C4 0B", preview.GetProperty("hex").GetString());
        await Call(new { id = 6, action = "send", session = "s1", version = 1, text = "01" }, "请先打开串口");
        await Call(new { id = 7, action = "closeSession", session = "s1" });
        await Call(new { id = 8, action = "preview", session = "s1" }, "会话已关闭");
    }

    private async Task<TcpClient> Connect()
    {
        await Call(new { id = 1, action = "create", protocol = "TCP", session = "s1" });
        var generation = await Call(new { id = 2, action = "open", session = "s1", endpoint = Endpoint });
        Assert.Equal(2, generation.GetInt32());
        return await _server.AcceptTcpClientAsync().WaitAsync(TimeSpan.FromSeconds(3));
    }

    [Fact]
    public async Task OnlyLatestValidRevisionMayBeSentAndOnlyOnce()
    {
        using var client = await Connect();
        const string changed = "报文已更新，请核对后发送";
        await Call(new { id = 3, action = "preview", session = "s1", kind = "raw", version = 1, text = "00FF" });
        var invalid = await Call(new { id = 4, action = "preview", session = "s1", kind = "raw", version = 2, text = "0" });
        Assert.Equal("raw", invalid.GetProperty("invalidField").GetString());
        await Call(new { id = 5, action = "send", session = "s1", version = 1, generation = 2, text = "00 FF" }, changed);
        await Call(new { id = 6, action = "preview", session = "s1", kind = "raw", version = 1, text = "00FF" }, changed);
        var valid = await Call(new { id = 7, action = "preview", session = "s1", kind = "raw", version = 3, text = "00aB 00" });
        Assert.Equal("00 AB 00", valid.GetProperty("hex").GetString());
        await Call(new { id = 8, action = "send", session = "s1", generation = 2, version = 3, text = "00 AC 00" }, changed);
        await Call(new { id = 9, action = "send", session = "s1", generation = 2, version = 3, text = "00 AB 00" });
        var peer = client.GetStream();
        var received = new byte[3];
        await peer.ReadExactlyAsync(received).AsTask().WaitAsync(TimeSpan.FromSeconds(2));
        Assert.Equal("00AB00", Convert.ToHexString(received));
        Assert.Equal("00 AB 00", (await Event("tx")).GetProperty("hex").GetString());
        await Call(new { id = 10, action = "send", session = "s1", generation = 2, version = 3, text = "00 AB 00" }, "等待回复");
        await peer.WriteAsync(new byte[] { 4, 9 });
        Assert.Equal("04 09", (await Event("rx")).GetProperty("hex").GetString());
        await Call(new { id = 11, action = "send", session = "s1", generation = 2, version = 3, text = "00 AB 00" }, changed);
        await Call(new { id = 12, action = "disconnect", session = "s1", generation = 2 });
        Assert.Equal(0, await peer.ReadAsync(received).AsTask().WaitAsync(TimeSpan.FromSeconds(3)));
    }

    [Fact]
    public async Task MonitorSendBuildsOneReadWithoutConsumingDraft()
    {
        using var client = await Connect();
        await Call(new { id = 3, action = "monitorSend", session = "s1", generation = 2,
            fields = new { unit = "1", station = "", fn = "6", addr = "0", qty = "1", value = "1", coil = "", tid = 9 } }, "变量监控只支持读取功能码");
        await Call(new { id = 4, action = "monitorSend", session = "s1", generation = 2,
            fields = new { unit = "1", station = "", fn = "3", addr = "0", qty = "2", value = "", coil = "", tid = 9 } });

        var peer = client.GetStream();
        var received = new byte[12];
        await peer.ReadExactlyAsync(received).AsTask().WaitAsync(TimeSpan.FromSeconds(2));
        Assert.Equal("000900000006010300000002", Convert.ToHexString(received));
        Assert.Equal("00 09 00 00 00 06 01 03 00 00 00 02", (await Event("tx")).GetProperty("hex").GetString());
        await peer.WriteAsync(Convert.FromHexString("00090000000701030400010002"));
        var rx = await Event("rx");
        Assert.Equal("reply", rx.GetProperty("status").GetString());
        Assert.Equal("00 09 00 00 00 07 01 03 04 00 01 00 02", rx.GetProperty("matchedHex").GetString());
        await Call(new { id = 5, action = "disconnect", session = "s1", generation = 2 });
    }

    [Fact]
    public async Task ReconnectedSessionRejectsOldConnectionAndReleasesOnClose()
    {
        using var first = await Connect();
        await Call(new { id = 3, action = "disconnect", session = "s1", generation = 2 });
        Assert.Equal(0, await first.GetStream().ReadAsync(new byte[1]).AsTask().WaitAsync(TimeSpan.FromSeconds(2)));
        await Call(new { id = 4, action = "open", session = "s1", endpoint = Endpoint });
        using var second = await _server.AcceptTcpClientAsync().WaitAsync(TimeSpan.FromSeconds(2));
        await Call(new { id = 5, action = "preview", session = "s1", kind = "raw", version = 1, text = "AA" });
        await Call(new { id = 6, action = "send", session = "s1", generation = 2, version = 1, text = "AA" }, "请先连接");
        await Call(new { id = 7, action = "disconnect", session = "s1", generation = 2 }, "连接已变更");
        await second.GetStream().WriteAsync(new byte[] { 0x81 });
        Assert.Equal("81", (await Event("rx", generation: 4)).GetProperty("hex").GetString());
        await Call(new { id = 8, action = "closeSession", session = "s1" });
        Assert.Equal(0, await second.GetStream().ReadAsync(new byte[1]).AsTask().WaitAsync(TimeSpan.FromSeconds(2)));
    }
}
