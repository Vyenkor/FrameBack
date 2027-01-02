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
    private readonly Channel<JsonElement> _slaveEvents = Channel.CreateUnbounded<JsonElement>();
    private readonly List<string> _window = [];
    private readonly TcpListener _server = new(IPAddress.Loopback, 0);

    public BridgeTests()
    {
        _bridge = new(json =>
        {
            var message = JsonSerializer.Deserialize<JsonElement>(json);
            var type = message.GetProperty("type").GetString();
            if (type == "event")
                _events.Writer.TryWrite(message);
            else if (type == "slave")
                _slaveEvents.Writer.TryWrite(message);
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

    [Fact]
    public async Task SlaveResponseRejectsInvalidRtuStation()
    {
        await Call(new { id = 1, action = "create", protocol = "RTU", session = "rtupol" });
        await Call(new
        {
            id = 2,
            action = "slaveResponse",
            session = "rtupol",
            slave = new
            {
                unitId = 0,
                areas = new
                {
                    coils = new { start = 0, quantity = 1 },
                    discreteInputs = new { start = 0, quantity = 1 },
                    holdingRegisters = new { start = 0, quantity = 1 },
                    inputRegisters = new { start = 0, quantity = 1 }
                },
                response = new { mode = "Normal", delayMilliseconds = 0 }
            }
        }, "RTU 从站站号范围为 1 至 247");
        await Call(new { id = 3, action = "closeSession", session = "rtupol" });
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

    private sealed class ControlledSerialWire : IWire
    {
        public readonly List<byte[]> Written = [];
        public readonly Channel<byte[]> Inbound = Channel.CreateUnbounded<byte[]>();
        public bool Disposed;

        public async ValueTask<int> ReadAsync(byte[] buffer, CancellationToken token)
        {
            var chunk = await Inbound.Reader.ReadAsync(token);
            chunk.CopyTo(buffer, 0);
            return chunk.Length;
        }

        public ValueTask<int> WriteAsync(ReadOnlyMemory<byte> bytes, CancellationToken token)
        {
            Written.Add(bytes.ToArray());
            return new(bytes.Length);
        }

        public readonly List<(bool Dtr, bool Rts)> Signals = [];
        public void SetSignals(bool dtr, bool rts) => Signals.Add((dtr, rts));

        public void Dispose()
        {
            Disposed = true;
            Inbound.Writer.TryComplete();
        }
    }

    [Fact]
    public async Task RtuLibraryRawSendWritesExactSavedBytesOnceWithoutAppendingCrc()
    {
        var wire = new ControlledSerialWire();
        var responses = new ConcurrentDictionary<long, JsonElement>();
        var events = Channel.CreateUnbounded<JsonElement>();
        await using var bridge = new DesktopBridge(json =>
        {
            var message = JsonSerializer.Deserialize<JsonElement>(json);
            if (message.GetProperty("type").GetString() == "event")
                events.Writer.TryWrite(message);
            else responses[message.GetProperty("id").GetInt64()] = message;
        }, _ => { }, null, (endpoint, publish, _) =>
        {
            Assert.Equal("RTU", endpoint.Protocol);
            Assert.Equal("COM3", endpoint.Serial);
            Assert.True(endpoint.Dtr);
            Assert.False(endpoint.Rts);
            return Task.FromResult(new Link(wire, tcp: false, publish, 3000));
        });

        async Task<JsonElement> SendCmd(object command, string? error = null)
        {
            var json = JsonSerializer.Serialize(command);
            var id = JsonSerializer.Deserialize<JsonElement>(json).GetProperty("id").GetInt64();
            await bridge.DispatchAsync(Origin.Page, json).WaitAsync(TimeSpan.FromSeconds(6));
            Assert.True(responses.TryRemove(id, out var response));
            Assert.Equal(error, response.GetProperty("error").GetString());
            return response.GetProperty("data");
        }

        async Task<JsonElement> NextEvent(string kind)
        {
            var message = await events.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(4));
            Assert.Equal("rtu1", message.GetProperty("session").GetString());
            Assert.Equal(2, message.GetProperty("generation").GetInt32());
            var data = message.GetProperty("data");
            Assert.Equal(kind, data.GetProperty("type").GetString());
            return data;
        }

        var rtuEndpoint = new
        {
            protocol = "RTU", ip = "", port = 0,
            serial = "COM3", speed = 9600, bits = 8, parity = "无", stop = 1, dtr = true, rts = false
        };
        await SendCmd(new { id = 1, action = "create", protocol = "RTU", session = "rtu1" });
        var generation = await SendCmd(new { id = 2, action = "open", session = "rtu1", endpoint = rtuEndpoint });
        Assert.Equal(2, generation.GetInt32());

        // Editor draft has CRC enabled and computes CRC-16/MODBUS.
        var draftWithCrc = await SendCmd(new { id = 3, action = "preview", session = "rtu1", kind = "crc", version = 1, text = "01 03 00 00 00 02" });
        Assert.Equal("01 03 00 00 00 02 C4 0B", draftWithCrc.GetProperty("hex").GetString());

        // Library send submits its own raw revision without auto-CRC.
        const string savedHex = "01 03 00 00 00 02";
        var libraryPreview = await SendCmd(new { id = 4, action = "preview", session = "rtu1", kind = "raw", version = 2, text = savedHex });
        Assert.Equal(savedHex, libraryPreview.GetProperty("hex").GetString());
        await SendCmd(new { id = 5, action = "send", session = "rtu1", generation = 2, version = 2, text = savedHex });

        Assert.Single(wire.Written);
        Assert.Equal("010300000002", Convert.ToHexString(wire.Written[0]));
        Assert.Equal(savedHex, (await NextEvent("tx")).GetProperty("hex").GetString());

        // Duplicate send of the same confirmed revision is rejected while waiting and after reply.
        await SendCmd(new { id = 6, action = "send", session = "rtu1", generation = 2, version = 2, text = savedHex }, "等待回复");
        await wire.Inbound.Writer.WriteAsync(Convert.FromHexString("010304000A0014DA35"));
        var rx = await NextEvent("rx");
        Assert.Equal("01 03 04 00 0A 00 14 DA 35", rx.GetProperty("hex").GetString());
        Assert.Equal("reply", rx.GetProperty("status").GetString());
        await SendCmd(new { id = 7, action = "send", session = "rtu1", generation = 2, version = 2, text = savedHex }, "报文已更新，请核对后发送");

        // Re-validating the editor draft still appends CRC as configured.
        var restoredDraft = await SendCmd(new { id = 8, action = "preview", session = "rtu1", kind = "crc", version = 3, text = "01 03 00 00 00 02" });
        Assert.Equal("01 03 00 00 00 02 C4 0B", restoredDraft.GetProperty("hex").GetString());
        Assert.Single(wire.Written);

        await SendCmd(new { id = 9, action = "signals", session = "rtu1", generation = 2, dtr = false, rts = true });
        Assert.Equal([(false, true)], wire.Signals);

        await SendCmd(new { id = 10, action = "closeSession", session = "rtu1" });
        Assert.True(wire.Disposed);
    }

    [Fact]
    public async Task BridgeEnumeratesLocalIpsReturnsLinkInfoAndRoutesTcpServerSend()
    {
        var ips = await Call(new { id = 1, action = "localIps" });
        Assert.Contains("127.0.0.1", ips.EnumerateArray().Select(e => e.GetString()));

        using var probe = new TcpListener(IPAddress.Loopback, 0);
        probe.Start();
        var port = ((IPEndPoint)probe.LocalEndpoint).Port;
        probe.Stop();

        await Call(new { id = 2, action = "create", protocol = "TCP", session = "srv1" });
        var serverEp = new
        {
            protocol = "TCP", role = "server", ip = "", port = 0, localIp = "127.0.0.1", localPort = port,
            serial = "", speed = 9600, bits = 8, parity = "无", stop = 1
        };
        var gen = await Call(new { id = 3, action = "open", session = "srv1", endpoint = serverEp });
        var info = await Call(new { id = 4, action = "linkInfo", session = "srv1", generation = gen.GetInt64() });
        Assert.Equal($"127.0.0.1:{port}", info.GetProperty("local").GetString());

        using var client = new TcpClient();
        await client.ConnectAsync(IPAddress.Loopback, port);
        var peersEv = await Event("peers", "srv1", gen.GetInt32());
        var peerId = peersEv.GetProperty("peers")[0].GetProperty("id").GetString();
        Assert.False(string.IsNullOrEmpty(peerId));

        await Call(new { id = 5, action = "preview", session = "srv1", kind = "raw", version = 1, text = "48 49" });
        await Call(new { id = 6, action = "send", session = "srv1", generation = gen.GetInt64(), version = 1, text = "48 49", target = peerId });
        var buf = new byte[8];
        var read = await client.GetStream().ReadAsync(buf).AsTask().WaitAsync(TimeSpan.FromSeconds(3));
        Assert.Equal(new byte[] { 0x48, 0x49 }, buf[..read]);

        await Call(new { id = 7, action = "closeSession", session = "srv1" });
    }

    [Fact]
    public async Task BridgeConfiguresEditsResetsAndPushesModbusSlaveState()
    {
        using var probe = new TcpListener(IPAddress.Loopback, 0);
        probe.Start();
        var port = ((IPEndPoint)probe.LocalEndpoint).Port;
        probe.Stop();

        await Call(new { id = 1, action = "create", protocol = "TCP", session = "slv1" });
        var configured = await Call(new
        {
            id = 2,
            action = "slaveConfig",
            session = "slv1",
            slave = new
            {
                unitId = 3,
                areas = new
                {
                    coils = new { start = 0, quantity = 16 },
                    discreteInputs = new { start = 0, quantity = 16 },
                    holdingRegisters = new { start = 0, quantity = 16 },
                    inputRegisters = new { start = 0, quantity = 16 }
                },
                initialValues = new object[]
                {
                    new { area = "holdingRegisters", address = 0, value = 123 },
                    new { area = "coils", address = 1, value = 1 },
                }
            }
        });
        Assert.Equal(3, configured.GetProperty("unitId").GetInt32());
        Assert.Equal(123, configured.GetProperty("holdingRegisters")[0].GetInt32());
        Assert.True(configured.GetProperty("coils")[1].GetBoolean());

        var queried = await Call(new { id = 3, action = "slaveState", session = "slv1" });
        Assert.Equal(123, queried.GetProperty("holdingRegisters")[0].GetInt32());

        var edited = await Call(new
        {
            id = 4,
            action = "slaveEdit",
            session = "slv1",
            edits = new object[] { new { area = "holdingRegisters", address = 0, value = 456 } },
            persistInitial = true
        });
        Assert.Equal(456, edited.GetProperty("holdingRegisters")[0].GetInt32());

        var responseUpdate = await Call(new
        {
            id = 40,
            action = "slaveResponse",
            session = "slv1",
            slave = new
            {
                unitId = 3,
                areas = new
                {
                    coils = new { start = 0, quantity = 16 },
                    discreteInputs = new { start = 0, quantity = 16 },
                    holdingRegisters = new { start = 0, quantity = 16 },
                    inputRegisters = new { start = 0, quantity = 16 }
                },
                response = new { mode = "Normal", delayMilliseconds = 0 }
            }
        });
        Assert.Equal(456, responseUpdate.GetProperty("holdingRegisters")[0].GetInt32());
        Assert.Equal(0, responseUpdate.GetProperty("areas").GetProperty("holdingRegisters").GetProperty("start").GetInt32());
        Assert.Equal(16, responseUpdate.GetProperty("areas").GetProperty("holdingRegisters").GetProperty("quantity").GetInt32());

        var slaveEp = new
        {
            protocol = "TCP", role = "slave", ip = "", port = 0, localIp = "127.0.0.1", localPort = port,
            serial = "", speed = 9600, bits = 8, parity = "无", stop = 1
        };
        var gen = await Call(new { id = 41, action = "open", session = "slv1", endpoint = slaveEp });

        using var master = new TcpClient();
        await master.ConnectAsync(IPAddress.Loopback, port);
        await Event("peers", "slv1", gen.GetInt32());

        // Master reads holding register 0 -> sees user-edited 456 (0x01C8)
        byte[] readReq = [0x00, 0x01, 0x00, 0x00, 0x00, 0x06, 0x03, 0x03, 0x00, 0x00, 0x00, 0x01];
        await master.GetStream().WriteAsync(readReq);
        var replyBuf = new byte[11];
        var n = await master.GetStream().ReadAsync(replyBuf).AsTask().WaitAsync(TimeSpan.FromSeconds(3));
        Assert.Equal(11, n);
        Assert.Equal(new byte[] { 0x00, 0x01, 0x00, 0x00, 0x00, 0x05, 0x03, 0x03, 0x02, 0x01, 0xC8 }, replyBuf);

        var rxEv = await Event("rx", "slv1", gen.GetInt32());
        Assert.Equal("00 01 00 00 00 06 03 03 00 00 00 01", rxEv.GetProperty("hex").GetString());
        var txEv = await Event("tx", "slv1", gen.GetInt32());
        Assert.Equal("00 01 00 00 00 05 03 03 02 01 C8", txEv.GetProperty("hex").GetString());

        // Master writes holding register 1 = 789 (0x0315) -> Bridge pushes slave state event
        byte[] writeReq = [0x00, 0x02, 0x00, 0x00, 0x00, 0x06, 0x03, 0x06, 0x00, 0x01, 0x03, 0x15];
        await master.GetStream().WriteAsync(writeReq);
        var writeReply = new byte[12];
        var wn = await master.GetStream().ReadAsync(writeReply).AsTask().WaitAsync(TimeSpan.FromSeconds(3));
        Assert.Equal(12, wn);
        Assert.Equal(writeReq, writeReply);

        var pushed = await _slaveEvents.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(3));
        Assert.Equal("slv1", pushed.GetProperty("session").GetString());
        Assert.Equal(789, pushed.GetProperty("data").GetProperty("holdingRegisters")[1].GetInt32());

        // Reset restores the persisted edit as the current initial value.
        var reset = await Call(new { id = 42, action = "slaveReset", session = "slv1" });
        Assert.Equal(456, reset.GetProperty("holdingRegisters")[0].GetInt32());
        Assert.Equal(0, reset.GetProperty("holdingRegisters")[1].GetInt32());

        await Call(new { id = 43, action = "closeSession", session = "slv1" });
    }
    [Fact]
    public async Task BridgeAcceptsNestedSlaveConfigurationAndRejectsUnknownNestedFields()
    {
        await Call(new { id = 1, action = "create", protocol = "TCP", session = "pol1" });
        var configured = await Call(new
        {
            id = 2,
            action = "slaveConfig",
            session = "pol1",
            slave = new
            {
                unitId = 4,
                areas = new
                {
                    coils = new { start = 20, quantity = 8 },
                    discreteInputs = new { start = 30, quantity = 8 },
                    holdingRegisters = new { start = 10, quantity = 20 },
                    inputRegisters = new { start = 100, quantity = 8 }
                },
                initialValues = new object[]
                {
                    new { area = "holdingRegisters", address = 10, value = 321 },
                    new { area = "coils", address = 20, value = 1 }
                },
                response = new { mode = "Delay", delayMilliseconds = 25 }
            }
        });
        Assert.Equal(4, configured.GetProperty("unitId").GetInt32());
        Assert.Equal(10, configured.GetProperty("areas").GetProperty("holdingRegisters").GetProperty("start").GetInt32());
        Assert.Equal(20, configured.GetProperty("areas").GetProperty("holdingRegisters").GetProperty("quantity").GetInt32());
        Assert.Equal(321, configured.GetProperty("holdingRegisters")[0].GetInt32());
        Assert.True(configured.GetProperty("coils")[0].GetBoolean());

        var updated = await Call(new
        {
            id = 3,
            action = "slaveResponse",
            session = "pol1",
            slave = new
            {
                unitId = 4,
                areas = new
                {
                    coils = new { start = 20, quantity = 8 },
                    discreteInputs = new { start = 30, quantity = 8 },
                    holdingRegisters = new { start = 10, quantity = 20 },
                    inputRegisters = new { start = 100, quantity = 8 }
                },
                response = new { mode = "Busy", delayMilliseconds = 0 }
            }
        });
        Assert.Equal(321, updated.GetProperty("holdingRegisters")[0].GetInt32());

        const string badWindow = """{"id":4,"action":"slaveConfig","session":"pol1","slave":{"unitId":4,"areas":{"coils":{"start":0,"quantity":1,"unknown":1}},"response":{"mode":"Normal","delayMilliseconds":0}}}""";
        await _bridge.DispatchAsync(Origin.Page, badWindow);
        Assert.False(_responses.ContainsKey(4));
        const string badResponse = """{"id":5,"action":"slaveConfig","session":"pol1","slave":{"unitId":4,"areas":{"coils":{"start":0,"quantity":1}},"response":{"mode":"Busy","delayMilliseconds":0,"writeProtect":true}}}""";
        await _bridge.DispatchAsync(Origin.Page, badResponse);
        Assert.False(_responses.ContainsKey(5));
        const string numericResponse = """{"id":6,"action":"slaveConfig","session":"pol1","slave":{"unitId":4,"areas":{"coils":{"start":0,"quantity":1}},"response":{"mode":1,"delayMilliseconds":0}}}""";
        await _bridge.DispatchAsync(Origin.Page, numericResponse);
        Assert.False(_responses.ContainsKey(6));
        await Call(new { id = 7, action = "closeSession", session = "pol1" });
    }

}
