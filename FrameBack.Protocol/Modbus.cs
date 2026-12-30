using System.Globalization;

namespace FrameBack.Protocol;

public sealed record FrameFields(string Unit, string Station, string Fn, string Addr, string Qty, string Coil, string Value, int Tid);

public sealed record Preview(string Hex, int Length, FrameFields? Fields, string? Error, string? InvalidField);

public static class Modbus
{
    private static readonly char[] ValueSeparators = [',', '，', '、', ' ', '\t', '\r', '\n'];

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

    public static Preview Raw(string text)
    {
        if (!TryParseHex(text, out var bytes, out var error))
            return Invalid("", 0, error!, "raw");
        return Valid(bytes, null);
    }

    public static Preview Crc(string text)
    {
        var raw = Raw(text);
        if (raw.Error is not null)
            return raw;

        var bytes = Convert.FromHexString(raw.Hex.Replace(" ", "", StringComparison.Ordinal));
        if (bytes.Length > 2)
        {
            var calculated = Crc16(bytes.AsSpan(0, bytes.Length - 2));
            if (bytes[^2] == (byte)calculated && bytes[^1] == (byte)(calculated >> 8))
                return raw;
        }

        var crc = Crc16(bytes);
        var completed = new byte[bytes.Length + 2];
        bytes.CopyTo(completed, 0);
        completed[^2] = (byte)crc;
        completed[^1] = (byte)(crc >> 8);
        return Valid(completed, null);
    }

    public static Preview Build(string protocol, FrameFields fields)
    {
        if (protocol is not ("TCP" or "RTU"))
            return Invalid("", 0, "协议类型必须为 TCP 或 RTU", "frame");

        var isTcp = protocol == "TCP";
        if (!TryNumber(isTcp ? fields.Unit : fields.Station, out var unit, 0, isTcp ? 255 : 247))
            return Invalid("", 0, isTcp ? "单元标识范围为 0 至 255" : "站号范围为 1 至 247", isTcp ? "unit" : "station");
        if (!isTcp && unit == 0)
            return Invalid("", 0, "站号范围为 1 至 247", "station");
        if (!int.TryParse(fields.Fn, NumberStyles.None, CultureInfo.InvariantCulture, out var function) || !Supported(function))
            return Invalid("", 0, "辅助组帧支持 01 至 06、0F 和 10，其他功能码请用原始报文", "fn");
        if (!TryNumber(fields.Addr, out var address, 0, 65535))
            return Invalid("", 0, "请输入 0 至 65535 的整数地址", "addr");

        var quantity = 0;
        var data = new List<byte>();
        var singleArgument = 0;
        if (function < 5)
        {
            var maximum = Math.Min(function < 3 ? 2000 : 125, 65536 - address);
            if (!TryNumber(fields.Qty, out quantity, 1, maximum))
                return Invalid("", 0, "当前地址可读取的数量为 1 至 " + maximum.ToString(CultureInfo.InvariantCulture), "qty");
        }
        else if (function == 5)
        {
            if (fields.Coil is not ("0" or "1"))
                return Invalid("", 0, "请选择开或关", "coil");
            singleArgument = fields.Coil == "1" ? 0xFF00 : 0;
        }
        else if (function == 6)
        {
            if (!TryNumber(fields.Value, out singleArgument, 0, 65535))
                return Invalid("", 0, "请输入 0 至 65535 的整数值", "value");
        }
        else
        {
            var tokens = fields.Value.Split(ValueSeparators, StringSplitOptions.RemoveEmptyEntries);
            if (tokens.Length == 0)
                return Invalid("", 0, function == 15 ? "请输入线圈值，用逗号分隔" : "请输入寄存器值，用逗号分隔", "value");
            quantity = tokens.Length;
            var maximum = Math.Min(function == 15 ? 1968 : 123, 65536 - address);
            if (quantity > maximum)
                return Invalid("", 0, "当前地址可写入的数量为 1 至 " + maximum.ToString(CultureInfo.InvariantCulture), "value");

            if (function == 15)
            {
                var packed = new byte[(quantity + 7) / 8];
                for (var i = 0; i < tokens.Length; i++)
                {
                    if (tokens[i] is not ("0" or "1"))
                        return Invalid("", 0, "线圈值只允许 0 或 1，用逗号分隔", "value");
                    if (tokens[i] == "1") packed[i / 8] |= (byte)(1 << (i % 8));
                }
                data.Add((byte)packed.Length);
                data.AddRange(packed);
            }
            else
            {
                var values = new List<byte>();
                foreach (var token in tokens)
                {
                    if (!TryNumber(token, out var value, 0, 65535))
                        return Invalid("", 0, "寄存器值只允许 0 至 65535 的整数，用逗号分隔", "value");
                    AddWord(values, value);
                }
                data.Add((byte)values.Count);
                data.AddRange(values);
            }
        }

        var pdu = new List<byte> { (byte)function };
        AddWord(pdu, address);
        if (function < 5) AddWord(pdu, quantity);
        else if (function is 5 or 6) AddWord(pdu, singleArgument);
        else
        {
            AddWord(pdu, quantity);
            pdu.AddRange(data);
        }

        var bytes = new List<byte>();
        if (isTcp)
        {
            if (fields.Tid is < 0 or > 65535)
                return Invalid("", 0, "事务编号范围为 0 至 65535", "frame");
            AddWord(bytes, fields.Tid);
            AddWord(bytes, 0);
            AddWord(bytes, pdu.Count + 1);
            bytes.Add((byte)unit);
        }
        else
        {
            bytes.Add((byte)unit);
        }

        bytes.AddRange(pdu);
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
            function < 5 || function is 15 or 16 ? quantity.ToString(CultureInfo.InvariantCulture) : "",
            function == 5 ? fields.Coil : "",
            function == 6 ? singleArgument.ToString(CultureInfo.InvariantCulture) :
                function is 15 or 16 ? string.Join(',', fields.Value.Split(ValueSeparators, StringSplitOptions.RemoveEmptyEntries)) : "",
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
        var minimum = isTcp ? 12 : 8;
        if (bytes.Length < minimum)
            return Invalid(Format(bytes), bytes.Length, protocol + " 请求至少为 " + minimum + " 字节，当前 " + bytes.Length + " 字节", "frame");

        var offset = isTcp ? 6 : 0;
        if (isTcp)
        {
            if (ReadWord(bytes, 2) != 0)
                return Invalid(Format(bytes), bytes.Length, "协议标识应为 00 00", "frame");
            if (bytes.Length != 6 + ReadWord(bytes, 4))
                return Invalid(Format(bytes), bytes.Length, "报文头长度与请求字节数不一致", "frame");
        }
        var pduLength = bytes.Length - offset - (isTcp ? 0 : 2);
        if (pduLength < 5)
            return Invalid(Format(bytes), bytes.Length, "请求数据不完整", "frame");
        var function = bytes[offset + 1];
        if (!Supported(function))
            return Invalid(Format(bytes), bytes.Length, "辅助组帧支持 01 至 06、0F 和 10，其他功能码请用原始报文", "fn");

        var unit = bytes[offset];
        var address = ReadWord(bytes, offset + 2);
        var argument = ReadWord(bytes, offset + 4);
        var quantity = "";
        var coil = "";
        var value = "";
        if (function < 5)
        {
            if (pduLength != 6) return Invalid(Format(bytes), bytes.Length, "读取请求应为 6 字节数据", "frame");
            quantity = argument.ToString(CultureInfo.InvariantCulture);
        }
        else if (function == 5)
        {
            if (pduLength != 6) return Invalid(Format(bytes), bytes.Length, "写入请求应为 6 字节数据", "frame");
            if (argument is not (0 or 0xFF00))
                return Invalid(Format(bytes), bytes.Length, "线圈值应为 FF 00（开）或 00 00（关）", "coil");
            coil = argument == 0xFF00 ? "1" : "0";
        }
        else if (function == 6)
        {
            if (pduLength != 6) return Invalid(Format(bytes), bytes.Length, "写入请求应为 6 字节数据", "frame");
            value = argument.ToString(CultureInfo.InvariantCulture);
        }
        else
        {
            if (pduLength < 7) return Invalid(Format(bytes), bytes.Length, "批量写入请求缺少字节数", "frame");
            quantity = argument.ToString(CultureInfo.InvariantCulture);
            var byteCount = bytes[offset + 6];
            if (pduLength != 7 + byteCount)
                return Invalid(Format(bytes), bytes.Length, "批量写入的字节数与请求长度不一致", "frame");
            var expectedBytes = function == 15 ? (argument + 7) / 8 : argument * 2;
            if (byteCount != expectedBytes)
                return Invalid(Format(bytes), bytes.Length, "批量写入的字节数应为 " + expectedBytes.ToString(CultureInfo.InvariantCulture), "frame");

            var values = new List<string>();
            if (function == 15)
            {
                for (var i = 0; i < argument; i++)
                    values.Add((bytes[offset + 7 + i / 8] & (1 << (i % 8))) != 0 ? "1" : "0");
            }
            else
            {
                for (var i = 0; i < argument; i++)
                    values.Add(ReadWord(bytes, offset + 7 + i * 2).ToString(CultureInfo.InvariantCulture));
            }
            value = string.Join(',', values);
        }

        var fields = new FrameFields(
            isTcp ? unit.ToString(CultureInfo.InvariantCulture) : "",
            isTcp ? "" : unit.ToString(CultureInfo.InvariantCulture),
            function.ToString(CultureInfo.InvariantCulture),
            address.ToString(CultureInfo.InvariantCulture),
            quantity,
            coil,
            value,
            isTcp ? ReadWord(bytes, 0) : 0);

        var checkedFields = Build(protocol, fields);
        if (checkedFields.Error is not null)
            return Invalid(Format(bytes), bytes.Length, checkedFields.Error, checkedFields.InvalidField);
        if (!isTcp && !HasValidCrc(bytes))
        {
            var expectedCrc = Crc16(bytes.AsSpan(0, bytes.Length - 2));
            var crcHex = Format([(byte)expectedCrc, (byte)(expectedCrc >> 8)]);
            return Invalid(Format(bytes), bytes.Length, "CRC 应为 " + crcHex, "frame");
        }
        if (checkedFields.Hex != Format(bytes))
            return Invalid(Format(bytes), bytes.Length, "请求字节与参数不一致", "frame");
        return Valid(bytes, fields);
    }

    private static bool Supported(int function) => function is >= 1 and <= 6 or 15 or 16;

    private static bool HasValidCrc(byte[] bytes)
    {
        if (bytes.Length < 4) return false;
        var crc = Crc16(bytes.AsSpan(0, bytes.Length - 2));
        return bytes[^2] == (byte)crc && bytes[^1] == (byte)(crc >> 8);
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
