using Xunit;

namespace FrameBack.Bridge.Tests;

public sealed partial class TerminalTests
{
    [Theory]
    [InlineData("continue")]
    [InlineData("break")]
    public async Task PowerShellTopLevelLoopControlEndsOnlyTheCurrentLine(string statement)
    {
        await Call("create", protocol: "PowerShell");
        await Run($"$saved = 42; {statement}; $saved = 0");
        Assert.Equal("42", (await Run("echo $saved")).Output.Trim());
    }
}
