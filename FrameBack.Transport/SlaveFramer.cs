using System.Buffers.Binary;
using FrameBack.Protocol;

namespace FrameBack.Transport;

internal sealed record TcpSlaveFrame(byte[] RawFrame, ushort TransactionId, byte UnitId, byte[] Pdu);

internal abstract record RtuSlaveInput;

internal sealed record RtuSlaveFrame(byte[] RawFrame, byte UnitId, byte[] Pdu) : RtuSlaveInput;

internal sealed record RtuSlaveNoise(byte[] Raw) : RtuSlaveInput;

internal sealed class TcpSlaveFramer
{
    private byte[] _buffer = new byte[1024];
    private int _count;

    public void Append(ReadOnlySpan<byte> data, List<TcpSlaveFrame> output)
    {
        if (data.IsEmpty) return;
        EnsureCapacity(_count + data.Length);
        data.CopyTo(_buffer.AsSpan(_count));
        _count += data.Length;

        while (_count >= 6)
        {
            var span = _buffer.AsSpan(0, _count);
            var protoId = BinaryPrimitives.ReadUInt16BigEndian(span[2..4]);
            var length = BinaryPrimitives.ReadUInt16BigEndian(span[4..6]);
            if (protoId != 0 || length is < 2 or > 254)
            {
                ShiftLeft(1);
                continue;
            }

            var total = 6 + length;
            if (_count < total) break;

            var raw = span[..total].ToArray();
            var tid = BinaryPrimitives.ReadUInt16BigEndian(span[0..2]);
            var unitId = span[6];
            var pdu = span[7..total].ToArray();
            ShiftLeft(total);
            output.Add(new(raw, tid, unitId, pdu));
        }
    }

    public static byte[] BuildResponse(ushort transactionId, byte unitId, ReadOnlySpan<byte> responsePdu)
    {
        var frame = new byte[7 + responsePdu.Length];
        BinaryPrimitives.WriteUInt16BigEndian(frame.AsSpan(0, 2), transactionId);
        frame[2] = 0;
        frame[3] = 0;
        BinaryPrimitives.WriteUInt16BigEndian(frame.AsSpan(4, 2), (ushort)(1 + responsePdu.Length));
        frame[6] = unitId;
        responsePdu.CopyTo(frame.AsSpan(7));
        return frame;
    }

    private void EnsureCapacity(int required)
    {
        if (_buffer.Length >= required) return;
        var next = Math.Max(_buffer.Length * 2, required);
        Array.Resize(ref _buffer, next);
    }

    private void ShiftLeft(int count)
    {
        var remaining = _count - count;
        if (remaining > 0)
            _buffer.AsSpan(count, remaining).CopyTo(_buffer);
        _count = remaining;
    }
}

internal sealed class RtuSlaveFramer
{
    private readonly object sync = new();
    private readonly List<byte> noise = [];
    private byte[] _buffer = new byte[512];
    private int _count;

    private static bool HasCrc(ReadOnlySpan<byte> frame) =>
        frame.Length >= 4 &&
        Modbus.Crc16(frame[..^2]) == BinaryPrimitives.ReadUInt16LittleEndian(frame[^2..]);

    public void Append(ReadOnlySpan<byte> data, List<RtuSlaveInput> output)
    {
        if (data.IsEmpty) return;
        lock (sync) AppendCore(data, output);
    }

    public void Flush(List<RtuSlaveInput> output)
    {
        lock (sync)
        {
            if (_count > 0)
            {
                AddNoise(_buffer.AsSpan(0, _count));
                _count = 0;
            }
            EmitPendingNoise(output);
        }
    }

    private void AppendCore(ReadOnlySpan<byte> data, List<RtuSlaveInput> output)
    {
        EnsureCapacity(_count + data.Length);
        data.CopyTo(_buffer.AsSpan(_count));
        _count += data.Length;

        while (_count >= 4)
        {
            var span = _buffer.AsSpan(0, _count);
            // Modbus RTU requests only use unit IDs 0..247 and function codes 1..127.
            if (span[0] > 247 || span[1] is 0 or > 127)
            {
                Discard(1, output);
                continue;
            }
            var fn = span[1];
            var expected = ExpectedLength(span, fn);
            if (expected == -1)
            {
                // Need more bytes before we can determine frame length.
                break;
            }
            if (expected == -2)
            {
                // Known function code has an impossible byte count; resync.
                Discard(1, output);
                continue;
            }

            if (expected > 0)
            {
                if (_count < expected) break;
                if (HasCrc(span[..expected]))
                {
                    EmitFrame(span[..expected], output);
                    ShiftLeft(expected);
                    continue;
                }
                if (TryFindFrame(span, 1, out var next))
                {
                    AddNoise(span[..next]);
                    ShiftLeft(next);
                }
                else Discard(1, output);
                continue;
            }

            // Unknown function code (e.g. 0x07): scan for a valid CRC boundary.
            var matched = ScanCrcAt(span, 0);
            if (matched > 0)
            {
                EmitFrame(span[..matched], output);
                ShiftLeft(matched);
                continue;
            }
            if (TryFindFrame(span, 1, out var synchronized))
            {
                AddNoise(span[..synchronized]);
                ShiftLeft(synchronized);
                continue;
            }
            if (_count >= 256)
            {
                Discard(1, output);
                continue;
            }
            break;
        }
    }

    private static int ExpectedLength(ReadOnlySpan<byte> span, byte fn)
    {
        if (fn is 0x01 or 0x02 or 0x03 or 0x04 or 0x05 or 0x06)
            return 8;
        if (fn is 0x0F or 0x10)
        {
            if (span.Length < 7) return -1;
            var byteCount = span[6];
            if (byteCount > 247) return -2;
            return 9 + byteCount;
        }
        return 0;
    }

    private static int ScanCrcAt(ReadOnlySpan<byte> span, int offset)
    {
        var available = span.Length - offset;
        var limit = Math.Min(available, 256);
        for (var len = 4; len <= limit; len++)
        {
            if (HasCrc(span.Slice(offset, len))) return len;
        }
        return 0;
    }

    private static bool TryFindFrame(ReadOnlySpan<byte> span, int startOffset, out int offset)
    {
        for (var candidate = startOffset; candidate <= span.Length - 4; candidate++)
        {
            if (span[candidate] > 247 || span[candidate + 1] is 0 or > 127) continue;
            var rest = span[candidate..];
            var fn = span[candidate + 1];
            var expected = ExpectedLength(rest, fn);
            if (expected > 0)
            {
                if (rest.Length >= expected && HasCrc(rest[..expected]))
                {
                    offset = candidate;
                    return true;
                }
            }
            else if (expected == 0 && ScanCrcAt(span, candidate) > 0)
            {
                offset = candidate;
                return true;
            }
        }
        offset = 0;
        return false;
    }

    private void Discard(int count, List<RtuSlaveInput> output)
    {
        AddNoise(_buffer.AsSpan(0, count));
        ShiftLeft(count);
        if (noise.Count >= 256) EmitPendingNoise(output);
    }

    private void AddNoise(ReadOnlySpan<byte> raw)
    {
        foreach (var b in raw) noise.Add(b);
    }

    private void EmitPendingNoise(List<RtuSlaveInput> output)
    {
        if (noise.Count == 0) return;
        var raw = noise.ToArray();
        noise.Clear();
        if (output.Count > 0 && output[^1] is RtuSlaveNoise previous)
        {
            output[^1] = new RtuSlaveNoise([.. previous.Raw, .. raw]);
            return;
        }
        output.Add(new RtuSlaveNoise(raw));
    }

    private void EmitFrame(ReadOnlySpan<byte> raw, List<RtuSlaveInput> output)
    {
        EmitPendingNoise(output);
        var copy = raw.ToArray();
        output.Add(new RtuSlaveFrame(copy, copy[0], copy[1..^2]));
    }

    public static byte[] BuildResponse(byte unitId, ReadOnlySpan<byte> responsePdu)
    {
        var frame = new byte[3 + responsePdu.Length];
        frame[0] = unitId;
        responsePdu.CopyTo(frame.AsSpan(1));
        var crc = Modbus.Crc16(frame.AsSpan(0, 1 + responsePdu.Length));
        frame[^2] = (byte)crc;
        frame[^1] = (byte)(crc >> 8);
        return frame;
    }

    private void EnsureCapacity(int required)
    {
        if (_buffer.Length >= required) return;
        var next = Math.Max(_buffer.Length * 2, required);
        Array.Resize(ref _buffer, next);
    }

    private void ShiftLeft(int count)
    {
        var remaining = _count - count;
        if (remaining > 0)
            _buffer.AsSpan(count, remaining).CopyTo(_buffer);
        _count = remaining;
    }
}
