using FrameBack.Protocol;
using FrameBack.Transport;
using Xunit;

namespace FrameBack.Transport.Tests;

public class MultipleWriteReplyTests
{
    private static byte[] Request(bool tcp, byte function) => function == 15
        ? Frame(tcp, 1, 15, 0, 0x10, 0, 2, 1, 3)
        : Frame(tcp, 1, 16, 0, 0x10, 0, 2, 4, 0, 1, 0, 2);

    private static byte[] Frame(bool tcp, params byte[] body)
    {
        if (tcp) return [0, 1, 0, 0, 0, (byte)body.Length, .. body];
        var crc = Modbus.Crc16(body);
        return [.. body, (byte)crc, (byte)(crc >> 8)];
    }

    [Theory]
    [InlineData(true, 15)]
    [InlineData(true, 16)]
    [InlineData(false, 15)]
    [InlineData(false, 16)]
    public void MultipleWriteRequiresCompleteMatchingEcho(bool tcp, byte function)
    {
        var tracker = new ReplyTracker(tcp);
        tracker.Begin(Request(tcp, function), 1);
        Assert.Equal("", tracker.Receive(Frame(tcp, 1, function, 0, 0x20, 0, 2), 2).Status);
        Assert.Equal("", tracker.Receive(Frame(tcp, 1, function, 0, 0x10, 0, 3), 3).Status);
        if (tcp)
        {
            Assert.Equal("", tracker.Receive(Frame(true, 1, function, 0, 0x10, 0), 4).Status);
            Assert.Equal("", tracker.Receive(Frame(true, 1, function, 0, 0x10, 0, 2, 0), 5).Status);
        }
        var response = Frame(tcp, 1, function, 0, 0x10, 0, 2);
        Assert.Equal("", tracker.Receive(response[..^1], 6).Status);
        Assert.Equal("reply", tracker.Receive(response[^1..], 7).Status);
    }

    [Theory]
    [InlineData(true, 15)]
    [InlineData(true, 16)]
    [InlineData(false, 15)]
    [InlineData(false, 16)]
    public void MultipleWriteAcceptsMatchingException(bool tcp, byte function)
    {
        var tracker = new ReplyTracker(tcp);
        tracker.Begin(Request(tcp, function), 1);
        Assert.Equal("exception", tracker.Receive(Frame(tcp, 1, (byte)(function | 0x80), 2), 2).Status);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void MultipleWriteLateReplyDoesNotCompleteDifferentCurrentRequest(bool tcp)
    {
        var tracker = new ReplyTracker(tcp);
        tracker.Begin(Frame(tcp, 1, 16, 0, 0x10, 0, 2, 4, 0, 1, 0, 2), 1);
        tracker.Timeout();
        tracker.Begin(Frame(tcp, 1, 16, 0, 0x20, 0, 3, 6, 0, 1, 0, 2, 0, 3), 2);
        var late = tracker.Receive(Frame(tcp, 1, 16, 0, 0x10, 0, 2), 3);
        Assert.Equal("", late.Status);
        Assert.Contains("迟到的回复", late.Note);
        Assert.Equal("reply", tracker.Receive(Frame(tcp, 1, 16, 0, 0x20, 0, 3), 4).Status);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void MultipleWriteIdenticalLateReplyRemainsAmbiguous(bool tcp)
    {
        var tracker = new ReplyTracker(tcp);
        var request = Frame(tcp, 1, 15, 0, 0x10, 0, 2, 1, 3);
        tracker.Begin(request, 1);
        tracker.Timeout();
        tracker.Begin(request, 2);
        var result = tracker.Receive(Frame(tcp, 1, 15, 0, 0x10, 0, 2), 3);
        Assert.Equal("", result.Status);
        Assert.Contains("无法确认", result.Note);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void RawMultipleWriteWithOnlyEchoFieldsStillRequiresMatchingEcho(bool tcp)
    {
        var tracker = new ReplyTracker(tcp);
        tracker.Begin(Frame(tcp, 1, 16, 0, 0x10, 0, 2), 1);
        Assert.Equal("", tracker.Receive(Frame(tcp, 1, 16, 0, 0x20, 0, 2), 2).Status);
        Assert.Equal("reply", tracker.Receive(Frame(tcp, 1, 16, 0, 0x10, 0, 2), 3).Status);
    }

    [Theory]
    [InlineData(15)]
    [InlineData(16)]
    public void RtuMultipleWriteRejectsWrongResponseLengths(byte function)
    {
        foreach (var response in new[]
        {
            Frame(false, 1, function, 0, 0x10, 0),
            Frame(false, 1, function, 0, 0x10, 0, 2, 0)
        })
        {
            var tracker = new ReplyTracker(false);
            tracker.Begin(Request(false, function), 1);
            Assert.Equal("", tracker.Receive(response, 2).Status);
        }
    }

    [Fact]
    public void FramedCustomFunctionRemainsAccepted()
    {
        var tracker = new ReplyTracker(true);
        tracker.Begin(Frame(true, 1, 0x41, 0x12), 1);
        Assert.Equal("reply", tracker.Receive(Frame(true, 1, 0x41, 0x99, 0x88), 2).Status);
    }
}
