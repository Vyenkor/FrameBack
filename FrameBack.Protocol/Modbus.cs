using System.Globalization;

namespace FrameBack.Protocol;

public sealed record FrameFields(string Unit, string Station, string Fn, string Addr, string Qty, string Coil, string Value, int Tid);

public sealed record Preview(string Hex, int Length, FrameFields? Fields, string? Error, string? InvalidField);

public static class Modbus
{
    public static ushort Crc16(ReadOnlySpan<byte> data)
    {
        ushort crc = 0xFFFF;
        foreach (var value in data)
        {
            crc ^= value;
            for (var bit = 0; bit < 8; bit++)
                crc = (crc & 1) != 0 ? (ushort)((crc >> 1) ^ 0xA001) : (ushort)(crc >> 1);
        }
        return crc;
    }

    public static ushort Crc16Ccitt(ReadOnlySpan<byte> data)
    {
        ushort crc = 0xFFFF;
        foreach (var value in data)
        {
            crc ^= (ushort)(value << 8);
            for (var bit = 0; bit < 8; bit++)
                crc = (crc & 0x8000) != 0 ? (ushort)((crc << 1) ^ 0x1021) : (ushort)(crc << 1);
        }
        return crc;
    }

    public static uint Crc32(ReadOnlySpan<byte> data)
    {
        uint crc = 0xFFFFFFFF;
        foreach (var value in data)
        {
            crc ^= value;
            for (var bit = 0; bit < 8; bit++)
                crc = (crc & 1) != 0 ? (crc >> 1) ^ 0xEDB88320u : crc >> 1;
        }
        return ~crc;
    }

    public static Preview Raw(string text)
    {
        if (!TryParseHex(text, out var bytes, out var error))
            return Invalid("", 0, error!, "raw");
        return Valid(bytes, null);
    }

    public static Preview Crc(string text) => Checksum("crc", text);

    public static Preview Checksum(string kind, string text)
    {
        var raw = Raw(text);
        if (raw.Error is not null)
            return raw;

        var bytes = Convert.FromHexString(raw.Hex.Replace(" ", "", StringComparison.Ordinal));
        if (kind is "crc" or "modbus16")
        {
            if (bytes.Length > 2)
            {
                var calculated = Crc16(bytes.AsSpan(0, bytes.Length - 2));
                if (bytes[^2] == (byte)calculated && bytes[^1] == (byte)(calculated >> 8))
                    return raw;
            }
            var crc = Crc16(bytes);
            return Append(bytes, [(byte)crc, (byte)(crc >> 8)]);
        }
        if (kind == "ccitt16")
        {
            var crc = Crc16Ccitt(bytes);
            return Append(bytes, [(byte)(crc >> 8), (byte)crc]);
        }
        if (kind == "crc32")
        {
            var crc = Crc32(bytes);
            return Append(bytes, [(byte)(crc >> 24), (byte)(crc >> 16), (byte)(crc >> 8), (byte)crc]);
        }
        if (kind == "0-add8")
        {
            var sum = 0;
            foreach (var b in bytes) sum += b;
            return Append(bytes, [(byte)(0 - sum)]);
        }
        if (kind == "add8")
        {
            var sum = 0;
            foreach (var b in bytes) sum += b;
            return Append(bytes, [(byte)sum]);
        }
        if (kind == "xor8")
        {
            byte xor = 0;
            foreach (var b in bytes) xor ^= b;
            return Append(bytes, [xor]);
        }
        if (kind == "add16")
        {
            var sum = 0;
            foreach (var b in bytes) sum += b;
            return Append(bytes, [(byte)(sum >> 8), (byte)sum]);
        }
        throw new ArgumentException("请检查校验算法");
    }

    private static Preview Append(byte[] bytes, ReadOnlySpan<byte> tail)
    {
        var completed = new byte[bytes.Length + tail.Length];
        bytes.CopyTo(completed, 0);
        tail.CopyTo(completed.AsSpan(bytes.Length));
        return Valid(completed, null);
    }

    public static Preview Build(string protocol, FrameFields fields)
    {
        if (protocol is not ("TCP" or "RTU"))
            return Invalid("", 0, "协议类型必须为 TCP 或 RTU", "frame");

        var isTcp = protocol == "TCP";
        if (!TryNumber(isTcp ? fields.Unit : fields.Station, out var unit, 0, isTcp ? 255 : 247))
            return Invalid("", 0, isTcp ? "站号范围为 0 至 255" : "站号范围为 1 至 247", isTcp ? "unit" : "station");
        if (!isTcp && unit == 0)
            return Invalid("", 0, "站号范围为 1 至 247", "station");
        if (!int.TryParse(fields.Fn, NumberStyles.None, CultureInfo.InvariantCulture, out var function) || function is < 1 or > 6)
            return Invalid("", 0, "辅助组帧支持 01 至 06，其他功能码请用原始报文", "fn");
        if (!TryNumber(fields.Addr, out var address, 0, 65535))
            return Invalid("", 0, "请输入 0 至 65535 的整数地址", "addr");

        var argument = 0;
        if (function < 5)
        {
            var maximum = Math.Min(function < 3 ? 2000 : 125, 65536 - address);
            if (!TryNumber(fields.Qty, out argument, 1, maximum))
                return Invalid("", 0, "当前地址可读取的数量为 1 至 " + maximum.ToString(CultureInfo.InvariantCulture), "qty");
        }
        else if (function == 5)
        {
            if (fields.Coil is not ("0" or "1"))
                return Invalid("", 0, "请选择 0 关或 1 开", "coil");
            argument = fields.Coil == "1" ? 0xFF00 : 0;
        }
        else if (!TryNumber(fields.Value, out argument, 0, 65535))
        {
            return Invalid("", 0, "请输入 0 至 65535 的整数值", "value");
        }

        var bytes = new List<byte>();
        if (isTcp)
        {
            if (fields.Tid is < 0 or > 65535)
                return Invalid("", 0, "事务编号范围为 0 至 65535", "frame");
            AddWord(bytes, fields.Tid);
            bytes.AddRange([0, 0, 0, 6, (byte)unit]);
        }
        else
        {
            bytes.Add((byte)unit);
        }

        bytes.Add((byte)function);
        AddWord(bytes, address);
        AddWord(bytes, argument);
        if (!isTcp)
        {
            var crc = Crc16(bytes.ToArray());
            bytes.Add((byte)crc);
            bytes.Add((byte)(crc >> 8));
        }

        var resultFields = new FrameFields(
            isTcp ? unit.ToString(CultureInfo.InvariantCulture) : "",
            isTcp ? "" : unit.ToString(CultureInfo.InvariantCulture),
            function.ToString(CultureInfo.InvariantCulture),
            address.ToString(CultureInfo.InvariantCulture),
            function < 5 ? argument.ToString(CultureInfo.InvariantCulture) : "",
            function == 5 ? fields.Coil : "",
            function == 6 ? argument.ToString(CultureInfo.InvariantCulture) : "",
            isTcp ? fields.Tid : 0);
        return Valid(bytes.ToArray(), resultFields);
    }

    public static Preview Decode(string protocol, string text)
    {
        if (protocol is not ("TCP" or "RTU"))
            return Invalid("", 0, "协议类型必须为 TCP 或 RTU", "frame");
        if (!TryParseHex(text, out var bytes, out var error))
            return Invalid("", 0, error!, "raw");

        var isTcp = protocol == "TCP";
        var expectedLength = isTcp ? 12 : 8;
        if (bytes.Length != expectedLength)
            return Invalid(Format(bytes), bytes.Length, protocol + " 请求应为 " + expectedLength + " 字节，当前 " + bytes.Length + " 字节", "frame");

        var offset = isTcp ? 6 : 0;
        if (isTcp)
        {
            if (ReadWord(bytes, 2) != 0)
                return Invalid(Format(bytes), bytes.Length, "协议标识应为 00 00", "frame");
            if (ReadWord(bytes, 4) != 6)
                return Invalid(Format(bytes), bytes.Length, "报文头的长度字段应为 00 06", "frame");
        }

        var function = bytes[offset + 1];
        if (function is < 1 or > 6)
            return Invalid(Format(bytes), bytes.Length, "辅助组帧支持 01 至 06，其他功能码请用原始报文", "fn");

        var unit = bytes[offset];
        var address = ReadWord(bytes, offset + 2);
        var argument = ReadWord(bytes, offset + 4);
        if (function == 5 && argument is not (0 or 0xFF00))
            return Invalid(Format(bytes), bytes.Length, "线圈值应为 FF 00（1 开）或 00 00（0 关）", "coil");
        var fields = new FrameFields(
            isTcp ? unit.ToString(CultureInfo.InvariantCulture) : "",
            isTcp ? "" : unit.ToString(CultureInfo.InvariantCulture),
            function.ToString(CultureInfo.InvariantCulture),
            address.ToString(CultureInfo.InvariantCulture),
            function < 5 ? argument.ToString(CultureInfo.InvariantCulture) : "",
            function == 5 && argument == 0xFF00 ? "1" : function == 5 ? "0" : "",
            function == 6 ? argument.ToString(CultureInfo.InvariantCulture) : "",
            isTcp ? ReadWord(bytes, 0) : 0);

        var checkedFields = Build(protocol, fields);
        if (checkedFields.Error is not null)
            return Invalid(Format(bytes), bytes.Length, checkedFields.Error, checkedFields.InvalidField);
        if (!isTcp)
        {
            var expectedCrc = Crc16(bytes.AsSpan(0, 6));
            if (bytes[6] != (byte)expectedCrc || bytes[7] != (byte)(expectedCrc >> 8))
            {
                var crcHex = Format([(byte)expectedCrc, (byte)(expectedCrc >> 8)]);
                return Invalid(Format(bytes), bytes.Length, "CRC 应为 " + crcHex, "frame");
            }
        }

        return Valid(bytes, fields);
    }

    private static bool TryParseHex(string text, out byte[] bytes, out string? error)
    {
        bytes = [];
        error = null;
        if (string.IsNullOrWhiteSpace(text))
        {
            error = "请输入十六进制报文";
            return false;
        }

        var compact = new System.Text.StringBuilder(text.Length);
        var splitByte = false;
        foreach (var character in text)
        {
            if (char.IsWhiteSpace(character))
            {
                splitByte |= compact.Length % 2 != 0;
                continue;
            }
            if (!Uri.IsHexDigit(character))
            {
                error = "只允许十六进制字符 0–9、A–F 和空白";
                return false;
            }
            compact.Append(character);
        }

        if (splitByte || compact.Length % 2 != 0)
        {
            error = "每个字节需要两位十六进制字符";
            return false;
        }

        bytes = Convert.FromHexString(compact.ToString());
        return true;
    }

    private static bool TryNumber(string text, out int value, int minimum, int maximum) =>
        int.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out value) && value >= minimum && value <= maximum;

    private static void AddWord(List<byte> bytes, int value)
    {
        bytes.Add((byte)(value >> 8));
        bytes.Add((byte)value);
    }

    private static int ReadWord(byte[] bytes, int index) => bytes[index] * 256 + bytes[index + 1];

    private static string Format(byte[] bytes) => BitConverter.ToString(bytes).Replace('-', ' ');

    private static Preview Valid(byte[] bytes, FrameFields? fields) => new(Format(bytes), bytes.Length, fields, null, null);

    private static Preview Invalid(string hex, int length, string error, string? invalidField) => new(hex, length, null, error, invalidField);
}
