using System.Buffers.Binary;
using FrameBack.Protocol;

namespace FrameBack.Transport;

// Framing affects only the request result. The caller records every read unchanged.
internal sealed class ReplyTracker(bool tcp)
{
    private readonly byte[] frame = new byte[260];
    private int count;
    private long frameStart;
    private long sent;
    private Request? current;
    private readonly List<Request> expired = [];
    private bool uncertain;
    private bool needsReconnect;
    private const string Ambiguous = "无法确认回复对应的请求，请重新连接";
    private const int MaxExpired = 128;

    private static ushort Word(ReadOnlySpan<byte> bytes) => BinaryPrimitives.ReadUInt16BigEndian(bytes);
    private static bool HasCrc(ReadOnlySpan<byte> data) => data.Length >= 4 &&
        Modbus.Crc16(data[..^2]) == BinaryPrimitives.ReadUInt16LittleEndian(data[^2..]);

    private static bool Header(ReadOnlySpan<byte> bytes) =>
        bytes.Length >= 6 && Word(bytes[2..]) == 0 && Word(bytes[4..]) is >= 2 and <= 254;

    // The address of a read is absent from a normal response. Requests to different
    // addresses with the same response shape can therefore be indistinguishable.
    private sealed record Request(int Transaction, byte Unit, byte Function, int Size, uint? Echo)
    {
        public static Request Parse(bool tcp, ReadOnlySpan<byte> data, bool crcSelected)
        {
            // A short RTU frame with start address 0 and quantity 2 also looks
            // like an MBAP header with length 2. Its CRC is not a unit and
            // function code. A raw TCP transfer must accept the peer's bytes.
            if (tcp && (crcSelected || (data.Length == 8 && data[1] is >= 1 and <= 6 && HasCrc(data))))
                return new(-1, data[0], data.Length > 1 ? data[1] : (byte)0, 0, null);
            if (tcp ? !Header(data) || data.Length != 6 + Word(data[4..]) : !HasCrc(data))
                return new(-1, 0, 0, 0, null);
            var body = tcp ? data[6..] : data[..^2];
            int size = -1;
            uint? echo = null;
            if (body.Length == 6)
            {
                var quantity = Word(body[4..]);
                if (body[1] is 1 or 2) size = (quantity + 7) / 8;
                if (body[1] is 3 or 4) size = quantity * 2;
                if (body[1] is 5 or 6) echo = BinaryPrimitives.ReadUInt32BigEndian(body[2..]);
            }
            if (body.Length >= 6 && body[1] is 15 or 16)
                echo = BinaryPrimitives.ReadUInt32BigEndian(body[2..]);
            return new(tcp ? Word(data) : 0, body[0], body[1], size, echo);
        }

        public bool Matches(int transaction, ReadOnlySpan<byte> body)
        {
            if (Transaction < 0) return true;
            if (Transaction != transaction || Unit != body[0]) return false;
            if (body[1] != Function) return body.Length == 3 && body[1] == (Function | 0x80);
            if (Echo.HasValue) return body.Length == 6 && BinaryPrimitives.ReadUInt32BigEndian(body[2..]) == Echo;
            return Size < 0 || body.Length == 3 + Size && body[2] == Size;
        }
    }

    public void Begin(byte[] data, long start, bool crcSelected = false)
    {
        sent = start;
        current = Request.Parse(tcp, data, crcSelected);
        uncertain = false;
        count = 0;
    }

    public void Timeout()
    {
        if (current != null)
        {
            // Unknown formats cannot be safely retired by guessing which bytes are late.
            if (current.Transaction < 0 || expired.Count == MaxExpired) needsReconnect = true;
            else expired.Add(current);
        }
        current = null;
        count = 0;
    }

    // Preserve the matched frame independently of read boundaries.
    public string? MatchedHex { get; private set; }

    public (string Status, string Note) Receive(ReadOnlySpan<byte> bytes, long received)
    {
        MatchedHex = null;
        var status = "";
        var notes = new List<string>();
        if (needsReconnect && current != null) notes.Add(Ambiguous);
        var unframed = current is { Transaction: -1 } && received >= sent;
        if (unframed)
        {
            // Proprietary data has no reliable frame boundary or transaction ID.
            // Never consume an outstanding timeout on the strength of a raw fragment.
            if (!needsReconnect && expired.Count == 0)
            {
                status = "reply";
                if (tcp && bytes.Length == 5 && current!.Function is > 0 and <= 127 &&
                    bytes[0] == current.Unit && bytes[1] == (current.Function | 0x80) && HasCrc(bytes))
                {
                    status = "exception";
                    notes.Add($"设备异常，异常码 {bytes[2]:X2}");
                }
            }
            else notes.Add(Ambiguous);
        }
        foreach (var b in bytes)
        {
            if (count == 0) frameStart = received;
            frame[count++] = b;
            var data = frame.AsSpan(0, count);
            if (tcp)
            {
                if (count < 6) continue;
                if (!Header(data))
                {
                    if (current is { Transaction: >= 0 }) notes.Add("未识别到有效的 TCP 报文头");
                    data[1..].CopyTo(data);
                    count--;
                    continue;
                }
                if (count < 6 + Word(data[4..])) continue;
            }
            else
            {
                if (count < 4) continue;
                var length = data[1] switch
                {
                    >= 128 => 5,
                    1 or 2 or 3 or 4 => 5 + data[2],
                    5 or 6 or 15 or 16 => 8,
                    _ => 0
                };
                // A corrupt byte count can declare up to 260 bytes. Consume its
                // declared extent without accepting an oversized RTU response.
                if (count < length || length > 256 || !HasCrc(data))
                {
                    if (count == length || length == 0 && count == 256) count = 0;
                    continue;
                }
            }

            count = 0;
            var body = tcp ? data[6..] : data[..^2];
            var transaction = tcp ? Word(data) : 0;
            var exception = body.Length == 3 && body[1] > 128;
            if (exception) notes.Add($"设备异常，异常码 {body[2]:X2}");
            var match = current != null && frameStart >= sent && current.Matches(transaction, body);
            int old = -1;
            for (int i = 0; i < expired.Count; i++)
            {
                if (expired[i].Matches(transaction, body)) { old = i; break; }
            }
            if (old >= 0)
            {
                if (match)
                {
                    uncertain = true;
                    notes.Add(Ambiguous);
                }
                else
                {
                    expired.RemoveAt(old);
                    notes.Add("迟到的回复");
                }
            }
            else if (match && !uncertain && !needsReconnect && (!unframed || expired.Count == 0))
            {
                MatchedHex = BitConverter.ToString(data.ToArray()).Replace('-', ' ');
                status = exception ? "exception" : "reply";
                current = null;
            }
        }
        if (status.Length != 0) current = null;
        return (status, string.Join("，", notes.Distinct()));
    }
}
