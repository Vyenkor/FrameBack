using System.Text;
using Xunit;

namespace FrameBack.Bridge.Tests;

public sealed partial class TerminalTests
{
    [Fact]
    public async Task CmdRestartsInDefaultDirectoryWhenLastPromptDirectoryDisappears()
    {
        var previous = Directory.CreateTempSubdirectory();
        try
        {
            await Call("create", protocol: "CMD", text: previous.FullName);
            // CMD has left the directory, but it hasn't printed a new prompt yet.
            await Call("command", text: "cd .. && echo left&& pause >nul");
            Assert.Contains("left", (await Next()).Text);
            previous.Delete();
            await Call("interrupt");
            var result = await Next();
            while (result.Type == "output") result = await Next();
            Assert.Equal("done", result.Type);
            Assert.Contains("^C", result.Text);
            Assert.Contains("工作目录", result.Text);
            Assert.Contains(DefaultPath, result.Text);
            Assert.Equal(DefaultPath, result.Directory);
            Assert.Equal(DefaultPath, (await Run("cd")).Output.Trim());
        }
        finally
        {
            if (Directory.Exists(previous.FullName))
            {
                await _bridge.DisposeAsync();
                previous.Delete();
            }
        }
    }

    [Fact]
    public async Task CmdKeepsBackgroundOutputWithoutAcceptingOldPromptsAfterRestart()
    {
        var name = "FBTest" + Guid.NewGuid().ToString("N");
        using var go = new EventWaitHandle(false, EventResetMode.ManualReset, name);
        var script = $$"""
            if (![Threading.EventWaitHandle]::OpenExisting('{{name}}').WaitOne(15000)) { exit }
            $oldPrompt = $env:PROMPT.Replace('$P', 'C:\stale')
            [Console]::Write("`r`n" + $oldPrompt + "survived`r`n")
            Start-Sleep 30
            """;
        var encoded = Convert.ToBase64String(Encoding.Unicode.GetBytes(script));
        await Call("create", protocol: "CMD");
        await Run($"start \"\" /b powershell.exe -NoProfile -NonInteractive -EncodedCommand {encoded}");
        await Call("command", text: "pause >nul");
        await InterruptAndWait();
        await Run($"cd /d \"{SpacePath}\"");
        await Call("command", text: "pause >nul");
        go.Set();
        var output = await Next();
        Assert.Equal("output", output.Type);
        Assert.Equal("survived", output.Text);
        Assert.Equal(SpacePath, output.Directory);
        await Call("command", text: "echo duplicate", error: "命令正在运行");
        await InterruptAndWait();
        Assert.Equal(SpacePath, (await Run("cd")).Output.Trim());

        // The old pipe still has a buffered CRLF when the session job closes.
        await Call("command", text: "exit 7");
        var result = await Next();
        if (result.Type == "output")
        {
            Assert.Equal("\r\n", result.Text);
            result = await Next();
        }
        Assert.Equal("exit", result.Type);
        await Call("closeSession");
        Assert.False(_events.Reader.TryPeek(out _));
    }
}
