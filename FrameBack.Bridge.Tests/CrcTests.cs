using System.Text.Json;
using FrameBack.Bridge;
using Xunit;

namespace FrameBack.Bridge.Tests;

public sealed class CrcTests
{
    [Fact]
    public async Task Preview_crc_uses_session_revision_and_returns_complete_bytes()
    {
        JsonElement? last = null;
        await using var bridge = new DesktopBridge(json => last = JsonDocument.Parse(json).RootElement.Clone(), _ => { });
        await bridge.DispatchAsync(Origin.Page, """{"id":1,"action":"create","protocol":"RTU","session":"s1"}""");
        await bridge.DispatchAsync(Origin.Page, """{"id":2,"action":"preview","kind":"crc","version":1,"session":"s1","text":"01 03 00 00 00 02"}""");

        Assert.NotNull(last);
        var preview = last!.Value.GetProperty("data");
        Assert.Equal("01 03 00 00 00 02 C4 0B", preview.GetProperty("hex").GetString());
        Assert.Equal(8, preview.GetProperty("length").GetInt32());
        Assert.Null(preview.GetProperty("fields").GetString());
        Assert.Null(preview.GetProperty("error").GetString());
    }

    [Fact]
    public async Task Preview_crc_returns_raw_validation_error_without_throwing()
    {
        JsonElement? last = null;
        await using var bridge = new DesktopBridge(json => last = JsonDocument.Parse(json).RootElement.Clone(), _ => { });
        await bridge.DispatchAsync(Origin.Page, """{"id":1,"action":"create","protocol":"TCP","session":"s1"}""");
        await bridge.DispatchAsync(Origin.Page, """{"id":2,"action":"preview","kind":"crc","version":1,"session":"s1","text":"GG"}""");

        Assert.NotNull(last);
        var preview = last!.Value.GetProperty("data");
        Assert.Equal("只允许十六进制字符 0–9、A–F 和空白", preview.GetProperty("error").GetString());
        Assert.Equal("raw", preview.GetProperty("invalidField").GetString());
    }
}
