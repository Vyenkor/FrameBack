using System;
using System.IO;
using System.Security.Cryptography;

public static class FrameBackRuntimePayload
{
    // The standalone installer is intentionally stored uncompressed by Inno.
    // Locate the header across block boundaries, then hash the entire payload.
    public static string Verify(Stream setup, Stream signedFile)
    {
        const int headerLength = 1024;
        if (signedFile.Length < headerLength) throw new InvalidDataException("Invalid reference file.");
        signedFile.Position = 0;
        var expected = SHA256.HashData(signedFile);
        signedFile.Position = 0;
        var prefix = new byte[headerLength];
        int pos = 0;
        while (pos < prefix.Length)
        {
            int n = signedFile.Read(prefix, pos, prefix.Length - pos);
            if (n == 0) throw new EndOfStreamException();
            pos += n;
        }
        var chunk = new byte[1024 * 1024];
        setup.Position = 0;
        int kept = 0;
        while (true)
        {
            int n = setup.Read(chunk, kept, chunk.Length - kept);
            if (n == 0) throw new InvalidDataException("No embedded WebView2 installer.");
            int length = kept + n;
            int index = chunk.AsSpan(0, length).IndexOf(prefix.AsSpan());
            if (index >= 0)
            {
                setup.Position -= length - index;
                break;
            }
            kept = Math.Min(headerLength - 1, length);
            Array.Copy(chunk, length - kept, chunk, 0, kept);
        }
        using var actual = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        long remaining = signedFile.Length;
        while (remaining > 0)
        {
            int n = setup.Read(chunk, 0, (int)Math.Min(remaining, chunk.Length));
            if (n == 0) throw new InvalidDataException("Truncated WebView2 installer.");
            actual.AppendData(chunk, 0, n);
            remaining -= n;
        }
        if (!actual.GetHashAndReset().AsSpan().SequenceEqual(expected.AsSpan()))
            throw new InvalidDataException("The embedded WebView2 installer differs from the signed file.");
        return Convert.ToHexString(expected).ToLowerInvariant();
    }
}
