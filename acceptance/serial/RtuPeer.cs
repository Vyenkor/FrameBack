namespace FrameBack.SerialAcceptance;

public sealed record BatchAnalysis(int ValidRequests, int ExtraBytes)
{
    public bool CanReply => ValidRequests > 0 && ExtraBytes == 0;
}

public static class RtuPeer
{
    public static bool TryReadRegisters(TextReader input, TextWriter output, out ushort first, out ushort second)
    {
        output.Write("寄存器 1（0 至 65535） ");
        second = 0;
        if (!ushort.TryParse(input.ReadLine(), System.Globalization.NumberStyles.None, null, out first)) return false;
        output.Write("寄存器 2（0 至 65535） ");
        return ushort.TryParse(input.ReadLine(), System.Globalization.NumberStyles.None, null, out second);
    }

    public static ReadOnlySpan<byte> ExpectedRequest => [0x01, 0x03, 0x00, 0x00, 0x00, 0x02, 0xC4, 0x0B];

    public static BatchAnalysis Analyze(ReadOnlySpan<byte> received)
    {
        var validRequests = 0;
        var offset = 0;
        while (offset + ExpectedRequest.Length <= received.Length)
        {
            if (received.Slice(offset, ExpectedRequest.Length).SequenceEqual(ExpectedRequest))
                validRequests++;
            offset += ExpectedRequest.Length;
        }

        var extraBytes = received.Length - (validRequests * ExpectedRequest.Length);
        return new BatchAnalysis(validRequests, extraBytes);
    }

    public static byte[] BuildResponse(ushort register1, ushort register2)
    {
        Span<byte> response = stackalloc byte[9]
        {
            0x01, 0x03, 0x04,
            (byte)(register1 >> 8), (byte)register1,
            (byte)(register2 >> 8), (byte)register2,
            0, 0
        };
        var crc = Crc16(response[..7]);
        response[7] = (byte)crc;
        response[8] = (byte)(crc >> 8);
        return response.ToArray();
    }

    public static async Task<BatchAnalysis> ProcessBatchAsync(
        Stream input,
        Stream output,
        ushort register1,
        ushort register2,
        bool silent,
        CancellationToken cancellationToken = default)
    {
        using var received = new MemoryStream();
        await input.CopyToAsync(received, cancellationToken);
        var bytes = received.ToArray();
        var analysis = Analyze(bytes);
        if (!silent && analysis.CanReply)
        {
            var response = BuildResponse(register1, register2);
            for (var index = 0; index < analysis.ValidRequests; index++)
                await output.WriteAsync(response, cancellationToken);
            await output.FlushAsync(cancellationToken);
        }
        return analysis;
    }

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
}
