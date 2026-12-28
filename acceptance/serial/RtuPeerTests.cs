using Xunit;

namespace FrameBack.SerialAcceptance.Tests;

public sealed class RtuPeerTests
{
    [Theory]
    [InlineData("0\n65535\n", true)]
    [InlineData("65536\n0\n", false)]
    [InlineData("12\n", false)]
    [InlineData("12\n-1\n", false)]
    public void Reads_both_registers_before_the_exchange(string values, bool expected)
    {
        using var input = new StringReader(values);
        Assert.Equal(expected, RtuPeer.TryReadRegisters(input, TextWriter.Null, out var first, out var second));
        if (!expected) return;
        Assert.Equal(0, first);
        Assert.Equal(65535, second);
    }

    [Fact]
    public async Task Memory_stream_exchange_uses_manual_values_and_valid_crc()
    {
        await using var input = new MemoryStream(RtuPeer.ExpectedRequest.ToArray());
        await using var output = new MemoryStream();
        var result = await RtuPeer.ProcessBatchAsync(input, output, 12, 1, silent: false);

        Assert.Equal(new BatchAnalysis(1, 0), result);
        Assert.Equal(new byte[] { 1, 3, 4, 0, 12, 0, 1, 0xFB, 0xF0 }, output.ToArray());
        Assert.Equal(RtuPeer.Crc16(output.ToArray().AsSpan(0, 7)), (ushort)(output.ToArray()[7] | output.ToArray()[8] << 8));
    }

    [Fact]
    public async Task Silent_mode_records_request_without_writing_a_response()
    {
        await using var input = new MemoryStream(RtuPeer.ExpectedRequest.ToArray());
        await using var output = new MemoryStream();
        var result = await RtuPeer.ProcessBatchAsync(input, output, 0, 0, silent: true);
        Assert.Equal(new BatchAnalysis(1, 0), result);
        Assert.Empty(output.ToArray());
    }

    [Fact]
    public async Task Duplicate_frames_are_counted_and_get_one_reply_each()
    {
        var request = RtuPeer.ExpectedRequest.ToArray();
        await using var input = new MemoryStream(request.Concat(request).ToArray());
        await using var output = new MemoryStream();
        var result = await RtuPeer.ProcessBatchAsync(input, output, 0x1234, 0xABCD, silent: false);
        Assert.Equal(new BatchAnalysis(2, 0), result);
        Assert.Equal(18, output.Length);
        Assert.Equal(2, output.ToArray().Chunk(9).Count());
    }

    [Theory]
    [InlineData(1)]
    [InlineData(9)]
    [InlineData(16)]
    public async Task Extra_or_invalid_bytes_prevent_reply(int extraByteCount)
    {
        var received = RtuPeer.ExpectedRequest.ToArray().Concat(Enumerable.Repeat((byte)0xAA, extraByteCount)).ToArray();
        await using var input = new MemoryStream(received);
        await using var output = new MemoryStream();
        var result = await RtuPeer.ProcessBatchAsync(input, output, 12, 1, silent: false);
        Assert.True(result.ExtraBytes > 0);
        Assert.Empty(output.ToArray());
    }

    [Fact]
    public async Task Different_request_is_logged_as_nonmatching_and_gets_no_reply()
    {
        var wrong = RtuPeer.ExpectedRequest.ToArray();
        wrong[5] = 3;
        await using var input = new MemoryStream(wrong);
        await using var output = new MemoryStream();
        var result = await RtuPeer.ProcessBatchAsync(input, output, 12, 1, silent: false);
        Assert.Equal(new BatchAnalysis(0, 8), result);
        Assert.Empty(output.ToArray());
    }
}
