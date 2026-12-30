using FrameBack.Protocol;
using Xunit;

namespace FrameBack.Protocol.Tests;

public sealed class ModbusTests
{
    [Fact]
    public void Crc16_matches_modbus_reference_vector()
    {
        var crc = Modbus.Crc16([0x01, 0x03, 0x00, 0x00, 0x00, 0x0A]);
        Assert.Equal((ushort)0xCDC5, crc);
    }

    [Theory]
    [InlineData("01 03 00 00 00 02 C4 0B", "01 03 00 00 00 02 C4 0B", 8)]
    [InlineData("000100000006010300000002", "00 01 00 00 00 06 01 03 00 00 00 02", 12)]
    [InlineData("de ad be ef 99", "DE AD BE EF 99", 5)]
    [InlineData(" \t0001\nFF  0000 ", "00 01 FF 00 00", 5)]
    public void Raw_normalizes_display_without_restricting_function_codes(string input, string expectedHex, int expectedLength)
    {
        var result = Modbus.Raw(input);
        Assert.Null(result.Error);
        Assert.Null(result.InvalidField);
        Assert.Null(result.Fields);
        Assert.Equal(expectedHex, result.Hex);
        Assert.Equal(expectedLength, result.Length);
    }

    [Theory]
    [InlineData("", "请输入十六进制报文")]
    [InlineData("  \r\n\t", "请输入十六进制报文")]
    [InlineData("01 0G", "只允许十六进制字符 0–9、A–F 和空白")]
    [InlineData("01 3", "每个字节需要两位十六进制字符")]
    [InlineData("0 1", "每个字节需要两位十六进制字符")]
    [InlineData("000\tA BB", "每个字节需要两位十六进制字符")]
    public void Raw_returns_prototype_errors(string text, string expectedError)
    {
        var result = Modbus.Raw(text);
        Assert.Equal(expectedError, result.Error);
        Assert.Equal("raw", result.InvalidField);
        Assert.Null(result.Fields);
    }

    [Theory]
    [InlineData("01 03 00 00 00 02", "01 03 00 00 00 02 C4 0B", 8)]
    [InlineData("01 03 00 00 00 02 C4 0B", "01 03 00 00 00 02 C4 0B", 8)]
    [InlineData("AA BB", "AA BB 3F 63", 4)]
    [InlineData("A1", "A1 7E F8", 3)]
    public void Crc_appends_modbus_crc_unless_a_valid_suffix_is_present(string input, string expectedHex, int expectedLength)
    {
        var result = Modbus.Crc(input);
        Assert.Null(result.Error);
        Assert.Null(result.InvalidField);
        Assert.Null(result.Fields);
        Assert.Equal(expectedHex, result.Hex);
        Assert.Equal(expectedLength, result.Length);
    }

    [Fact]
    public void Crc_appends_after_an_invalid_suffix_and_preserves_raw_validation_errors()
    {
        var replaced = Modbus.Crc("01 03 00 00 00 02 00 00");
        Assert.Equal("01 03 00 00 00 02 00 00 13 07", replaced.Hex);
        var invalid = Modbus.Crc("01 0G");
        Assert.Equal("只允许十六进制字符 0–9、A–F 和空白", invalid.Error);
        Assert.Equal("raw", invalid.InvalidField);
    }

    [Theory]
    [InlineData("TCP", "1", "1", "00 2A 00 00 00 06 01 01 00 10 00 02")]
    [InlineData("TCP", "2", "2", "00 2A 00 00 00 06 02 02 00 20 00 02")]
    [InlineData("TCP", "3", "3", "00 2A 00 00 00 06 03 03 00 30 00 02")]
    [InlineData("TCP", "4", "4", "00 2A 00 00 00 06 04 04 00 40 00 02")]
    [InlineData("RTU", "5", "5", "05 05 00 50 00 00")]
    [InlineData("RTU", "6", "6", "06 06 00 60 00 0A")]
    public void Build_and_decode_round_trip_each_function(string protocol, string unit, string function, string expectedTcpOrPdu)
    {
        var address = function switch { "1" => "16", "2" => "32", "3" => "48", "4" => "64", "5" => "80", _ => "96" };
        var fields = Fields(protocol, unit, function, function is "5" or "6" ? "" : "2", function == "5" ? "0" : "", function == "6" ? "10" : "", addr: address, tid: 42);
        var result = Modbus.Build(protocol, fields);
        Assert.Null(result.Error);
        Assert.Equal(protocol == "TCP" ? 12 : 8, result.Length);
        Assert.Equal(expectedTcpOrPdu, protocol == "TCP" ? result.Hex : result.Hex[..17]);

        var decoded = Modbus.Decode(protocol, result.Hex.ToLowerInvariant());
        Assert.Null(decoded.Error);
        Assert.Equal(result.Hex, decoded.Hex);
        Assert.Equal(result.Fields, decoded.Fields);
    }

    [Theory]
    [InlineData("TCP")]
    [InlineData("RTU")]
    public void Both_protocols_round_trip_all_six_operations(string protocol)
    {
        foreach (var fn in new[] { "1", "2", "3", "4", "5", "6" })
        {
            var input = Fields(protocol, "247", fn, "1", "1", "65535", "65535", 65535);
            var built = Modbus.Build(protocol, input);
            Assert.Null(built.Error);
            var decoded = Modbus.Decode(protocol, built.Hex.Replace(" ", ""));
            Assert.Equal(built, decoded);
            Assert.Equal(fn, decoded.Fields!.Fn);
            Assert.Equal("65535", decoded.Fields.Addr);
        }
    }

    [Fact]
    public void Build_preserves_zero_values_and_emits_rtu_crc_low_byte_first()
    {
        var result = Modbus.Build("RTU", Fields("RTU", "1", "3", "2", "", "", addr: "0", tid: 0));
        Assert.Equal("01 03 00 00 00 02 C4 0B", result.Hex);
        Assert.Equal(8, result.Length);
        Assert.Equal("0", result.Fields!.Addr);
        Assert.Equal("2", result.Fields.Qty);
    }

    [Theory]
    [InlineData("1", "65535", "1", "", "", "", "qty", "当前地址可读取的数量为 1 至 1")]
    [InlineData("1", "65535", "1", "2", "", "", "qty", "当前地址可读取的数量为 1 至 1")]
    [InlineData("1", "65535", "3", "2", "", "", "qty", "当前地址可读取的数量为 1 至 1")]
    [InlineData("1", "1", "5", "", "", "", "coil", "请选择开或关")]
    [InlineData("1", "1", "6", "", "", "65536", "value", "请输入 0 至 65535 的整数值")]
    [InlineData("1", "65536", "3", "1", "", "", "addr", "请输入 0 至 65535 的整数地址")]
    public void Build_validates_range_boundaries_and_invalid_fields(string unit, string addr, string fn, string qty, string coil, string value, string invalidField, string error)
    {
        var result = Modbus.Build("TCP", Fields("TCP", unit, fn, qty, coil, value, addr));
        Assert.Equal(error, result.Error);
        Assert.Equal(invalidField, result.InvalidField);
    }

    [Theory]
    [InlineData("TCP", "0", "0", "1", "2000", "", null)]
    [InlineData("TCP", "0", "65535", "3", "1", "", null)]
    [InlineData("TCP", "256", "0", "3", "1", "unit", "单元标识范围为 0 至 255")]
    [InlineData("RTU", "0", "0", "3", "1", "station", "站号范围为 1 至 247")]
    [InlineData("RTU", "248", "0", "3", "1", "station", "站号范围为 1 至 247")]
    public void Build_checks_unit_and_quantity_boundaries(string protocol, string unit, string addr, string fn, string qty, string invalidField, string? error)
    {
        var fields = protocol == "TCP"
            ? Fields(protocol, unit, fn, qty, "", "", addr: addr)
            : Fields(protocol, "", unit, fn, qty, "", addr: addr);
        var result = Modbus.Build(protocol, fields);
        Assert.Equal(error, result.Error);
        Assert.Equal(invalidField.Length == 0 ? null : invalidField, result.InvalidField);
    }

    [Theory]
    [InlineData("tcp")]
    [InlineData("RTU ")]
    [InlineData("UDP")]
    public void Protocol_name_is_exact(string protocol)
    {
        var result = Modbus.Build(protocol, Fields("TCP", "1", "3", "1", "", "", tid: 0));
        Assert.Equal("协议类型必须为 TCP 或 RTU", result.Error);
        Assert.Equal("frame", result.InvalidField);
    }

    [Theory]
    [InlineData("TCP", "00 01 00 00 00 05 01 03 00 00 00 02", "报文头长度与请求字节数不一致")]
    [InlineData("TCP", "00 01 00 01 00 06 01 03 00 00 00 02", "协议标识应为 00 00")]
    [InlineData("RTU", "01 03 00 00 00 02 C5 0B", "CRC 应为 C4 0B")]
    [InlineData("RTU", "01 05 00 00 12 34 00 00", "线圈值应为 FF 00（开）或 00 00（关）")]
    [InlineData("TCP", "00 01 00 00 00 06 01 07 00 00 00 02", "辅助组帧支持 01 至 06、0F 和 10，其他功能码请用原始报文")]
    [InlineData("TCP", "00 01 00 00 00 06 01 03 00 00 00", "TCP 请求至少为 12 字节，当前 11 字节")]
    public void Decode_checks_protocol_headers_crc_and_request_shape(string protocol, string text, string error)
    {
        var result = Modbus.Decode(protocol, text);
        Assert.Equal(error, result.Error);
        Assert.Null(result.Fields);
    }

    [Fact]
    public void Build_and_decode_write_multiple_registers()
    {
        var fields = Fields("TCP", "1", "16", "", "", "10,20", addr: "96", tid: 42);
        var result = Modbus.Build("TCP", fields);
        Assert.Null(result.Error);
        Assert.Equal("00 2A 00 00 00 0B 01 10 00 60 00 02 04 00 0A 00 14", result.Hex);
        Assert.Equal("2", result.Fields!.Qty);

        var decoded = Modbus.Decode("TCP", result.Hex.ToLowerInvariant());
        Assert.Null(decoded.Error);
        Assert.Equal(result.Fields, decoded.Fields);
        Assert.Equal("10,20", decoded.Fields!.Value);
    }

    [Fact]
    public void Build_and_decode_write_multiple_coils_packs_lsb_first()
    {
        var fields = Fields("RTU", "5", "15", "", "", "1,0,1,1,0,0,1,1,1", addr: "80", tid: 0);
        var result = Modbus.Build("RTU", fields);
        Assert.Null(result.Error);
        Assert.StartsWith("05 0F 00 50 00 09 02 CD 01", result.Hex);
        Assert.Equal("9", result.Fields!.Qty);

        var decoded = Modbus.Decode("RTU", result.Hex.Replace(" ", ""));
        Assert.Null(decoded.Error);
        Assert.Equal(result.Fields, decoded.Fields);
        Assert.Equal("1,0,1,1,0,0,1,1,1", decoded.Fields!.Value);
    }

    [Theory]
    [InlineData("15", "2", "线圈值只允许 0 或 1，用逗号分隔")]
    [InlineData("16", "65536", "寄存器值只允许 0 至 65535 的整数，用逗号分隔")]
    [InlineData("16", "", "请输入寄存器值，用逗号分隔")]
    public void Build_validates_multiple_write_values(string fn, string value, string error)
    {
        var result = Modbus.Build("TCP", Fields("TCP", "1", fn, "", "", value));
        Assert.Equal(error, result.Error);
        Assert.Equal("value", result.InvalidField);
    }

    private static FrameFields Fields(string protocol, string unit, string fn, string qty, string coil, string value, string addr = "0", int tid = 42, string station = "1") =>
        new(protocol == "TCP" ? unit : "", protocol == "RTU" ? unit : station, fn, addr, qty, coil, value, tid);
}
