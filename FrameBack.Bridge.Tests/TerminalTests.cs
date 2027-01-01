using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;
using Xunit;

namespace FrameBack.Bridge.Tests;

public sealed partial class TerminalTests : IAsyncLifetime
{
    [System.Runtime.InteropServices.DllImport("kernel32.dll")]
    private static extern uint GetOEMCP();

    private readonly DesktopBridge _bridge;
    private readonly Channel<JsonElement> _events = Channel.CreateUnbounded<JsonElement>();
    private readonly ConcurrentDictionary<int, JsonElement> _responses = [];
    private int _id;
    private string? _initialDirectory;
    private string? _selectedDirectory;
    private static readonly string DefaultPath = Path.TrimEndingDirectorySeparator(AppContext.BaseDirectory);
    private static readonly string SpacePath = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);

    public TerminalTests()
    {
        _bridge = new(value =>
        {
            var message = JsonSerializer.Deserialize<JsonElement>(value);
            if (message.GetProperty("type").GetString() == "terminal") _events.Writer.TryWrite(message);
            else _responses[message.GetProperty("id").GetInt32()] = message;
        }, _ => Assert.Fail(), initial =>
        {
            _initialDirectory = initial;
            return Task.FromResult(_selectedDirectory);
        });
    }

    public Task InitializeAsync() => Task.CompletedTask;
    public async Task DisposeAsync() => await _bridge.DisposeAsync();

    private async Task<string?> Call(string action, string session = "term", string? protocol = null,
        string? text = null, string? error = null)
    {
        var id = Interlocked.Increment(ref _id);
        var json = JsonSerializer.Serialize(new { id, action, session, protocol, text });
        await _bridge.DispatchAsync(Origin.Page, json).WaitAsync(TimeSpan.FromSeconds(20));
        Assert.True(_responses.TryRemove(id, out var response));
        Assert.Equal(session, response.GetProperty("session").GetString());
        Assert.Equal(error, response.GetProperty("error").GetString());
        return response.GetProperty("data").GetString();
    }

    private async Task<(string Type, string Text, string Directory)> Next(string session = "term")
    {
        var message = await _events.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(8));
        Assert.Equal(session, message.GetProperty("session").GetString());
        var data = message.GetProperty("data");
        return (data.GetProperty("type").GetString()!, data.GetProperty("text").GetString()!,
            data.GetProperty("cwd").GetString()!);
    }

    private async Task<(string Output, string Directory)> Run(string command, string session = "term")
    {
        await Call("command", session, text: command);
        var result = new StringBuilder();
        while (true)
        {
            var (type, text, directory) = await Next(session);
            if (type == "done")
            {
                Assert.Empty(text);
                return (result.ToString(), directory);
            }
            Assert.Equal("output", type);
            result.Append(text);
        }
    }

    [Fact]
    public async Task DefaultAndNativeFolderPickerUseAbsolutePathsAndSupportCancel()
    {
        Assert.Equal(DefaultPath, await Call("defaultDir", ""));
        Assert.Null(await Call("browseDir", "", text: "FrameBack_Missing_753a89"));
        Assert.Equal(DefaultPath, _initialDirectory);
        _selectedDirectory = SpacePath;
        Assert.Equal(SpacePath, await Call("browseDir", "", text: ".."));
        Assert.Equal(Path.GetDirectoryName(DefaultPath), _initialDirectory);
    }

    [Theory]
    [InlineData("PowerShell")]
    [InlineData("CMD")]
    public async Task RealShellKeepsDirectoryAndEnvironmentAndStreamsBothOutputs(string protocol)
    {
        bool ps = protocol == "PowerShell";
        Assert.Equal(DefaultPath, await Call("create", protocol: protocol, text: "."));
        var greeting = ps || GetOEMCP() is 936 or 65001 ? "你好" : "Hello";
        var command = ps ? $"echo '{greeting} & A|B <C> !'" : $"echo {greeting} ^& A^|B ^<C^> !";
        Assert.Equal($"{greeting} & A|B <C> !\r\n", (await Run(command)).Output);
        var cd = await Run(ps ? $"Set-Location -LiteralPath '{SpacePath}'" : $"cd /d \"{SpacePath}\"");
        Assert.Equal(SpacePath, cd.Directory);
        Assert.Empty(cd.Output);
        Assert.Equal(SpacePath, (await Run(ps ? "$PWD.Path" : "cd")).Output.Trim());
        Assert.Empty((await Run(ps ? "$env:FB_TEST = 'alpha beta'" : "set \"FB_TEST=alpha beta\"")).Output);
        Assert.Equal("alpha beta", (await Run(ps ? "echo $env:FB_TEST" : "echo %FB_TEST%")).Output.Trim());
        var both = await Run(ps ? "[Console]::Write('stdout'); [Console]::Error.WriteLine('stderr')"
            : "echo stdout&echo stderr1>&2");
        Assert.Contains("stdout", both.Output);
        Assert.Contains("stderr", both.Output);
        Assert.False(_events.Reader.TryPeek(out _));
    }

    [Theory]
    [InlineData("PowerShell")]
    [InlineData("CMD")]
    public async Task RejectsMalformedInputAndRetainsIndependentProcessState(string protocol)
    {
        bool ps = protocol == "PowerShell";
        await Call("create", protocol: protocol, text: "FrameBack_Missing_753a89", error: "请选择有效的工作目录");
        Assert.Equal(SpacePath, await Call("create", protocol: protocol, text: SpacePath));
        await Call("create", protocol: "TCP", error: "会话已存在");
        await Call("preview", error: "操作无效");
        await Call("command", text: "echo 1\necho 2", error: "请一次输入一行命令");
        await Call("command", text: "echo 1\u2028echo 2", error: "请一次输入一行命令");
        await Call("command", text: " ", error: "请输入命令");
        Assert.Equal(DefaultPath, await Call("create", "other", protocol));
        await Run(ps ? "$env:FB_TEST='first'" : "set FB_TEST=first");
        await Run(ps ? "$env:FB_TEST='second'" : "set FB_TEST=second", "other");
        var read = ps ? "echo $env:FB_TEST" : "echo %FB_TEST%";
        Assert.Equal(("first\r\n", SpacePath), await Run(read));
        await Call("closeSession");
        await Call("command", text: read, error: "会话已关闭");
        Assert.Equal(("second\r\n", DefaultPath), await Run(read, "other"));
    }

    [Theory]
    [InlineData("PowerShell")]
    [InlineData("CMD")]
    public async Task ExitCodeIsReportedOnceAndClosedIdCanBeReused(string protocol)
    {
        await Call("create", protocol: protocol);
        await Call("command", text: "exit 7");
        var exit = await Next();
        Assert.Equal("exit", exit.Type);
        Assert.Contains("7", exit.Text);
        await Call("command", text: "echo 0", error: "终端已退出");
        await Call("closeSession");
        await Call("create", protocol: protocol);
        Assert.Equal("OK", (await Run("echo OK")).Output.Trim());
    }

    [Fact]
    public async Task PowerShellDecodesNativeOutputWithoutLosingUnicode()
    {
        await Call("create", protocol: "PowerShell");
        var text = (await Run("$lines = ipconfig; if ($lines.Count -gt 1 -and !($lines -match [char]0xfffd)) { '成功 😀' }")).Output;
        Assert.Equal("成功 😀", text.Trim());
    }

    [Fact]
    public async Task PowerShellSupportsUnicodeNoNewlineAndPersistentVariables()
    {
        await Call("create", protocol: "PowerShell");
        await Run("$terminalValue = '完整 😀 <&> ''引号'''");
        Assert.Equal("完整 😀 <&> '引号'", (await Run("[Console]::Write($terminalValue)")).Output);
    }

    [Fact]
    public async Task CmdRejectsUnrepresentableCharactersWithoutRunningAlteredText()
    {
        await Call("create", protocol: "CMD");
        await Call("command", text: "echo 😀", error: "当前 CMD 代码页无法表示这些字符，请使用 PowerShell");
        await Call("command", text: "echo " + new string('x', 8192), error: "CMD 命令过长");
        if (GetOEMCP() is 936 or 65001)
            Assert.Equal("正常", (await Run("echo 正常")).Output.Trim());
        else if (GetOEMCP() == 437)
            await Call("command", text: "echo 正常", error: "当前 CMD 代码页无法表示这些字符，请使用 PowerShell");
        Assert.Equal("ok", (await Run("echo ok")).Output.Trim());
    }

    [Fact]
    public async Task PowerShellErrorsDoNotExposeInternalScriptsOrBreakTheNextCommand()
    {
        await Call("create", protocol: "PowerShell");
        var error = await Run("Write-Error '命令失败'");
        Assert.Equal("命令失败", error.Output.Trim());
        var syntax = await Run("echo '");
        Assert.NotEmpty(syntax.Output);
        Assert.DoesNotContain("__framebackLine", syntax.Output);
        Assert.Equal("正常", (await Run("echo 正常")).Output.Trim());
    }

    private async Task InterruptAndWait()
    {
        await Call("interrupt");
        while (true)
        {
            var (type, text, _) = await Next();
            if (type == "done")
            {
                Assert.Contains("^C", text);
                return;
            }
            Assert.Equal("output", type);
        }
    }

    [Theory]
    [InlineData("PowerShell", "ping -n 30 127.0.0.1; echo AFTER")]
    [InlineData("PowerShell", "[Console]::Write('ready'); Start-Sleep 30; echo AFTER")]
    [InlineData("PowerShell", "[Console]::Write('ready'); while ($true) {}; echo AFTER")]
    [InlineData("CMD", "ping -n 30 127.0.0.1 & echo AFTER")]
    [InlineData("CMD", "echo ready & pause & echo AFTER")]
    public async Task InterruptCancelsTheWholeLineAndKeepsTheSession(string protocol, string line)
    {
        await Call("create", protocol: protocol);
        bool ps = protocol == "PowerShell";
        await Run(ps ? $"Set-Location -LiteralPath '{SpacePath}'; $saved = 42" : $"cd /d \"{SpacePath}\"");
        // Verify an actual side effect too. A discarded stdout pipe alone
        // cannot prove that a trailing command did not execute.
        var sentinel = Path.Combine(Path.GetTempPath(), Path.GetRandomFileName());
        try
        {
            var redirect = ps ? $" > '{sentinel.Replace("'", "''")}'" : $" > \"{sentinel}\"";
            await Call("command", text: line + redirect);
            Assert.Equal("output", (await Next()).Type);
            await InterruptAndWait();
            Assert.False(File.Exists(sentinel));
        }
        finally { File.Delete(sentinel); }
        var next = await Run(ps ? "echo $saved" : "echo OK");
        Assert.Equal(ps ? "42" : "OK", next.Output.Trim());
        Assert.Equal(SpacePath, next.Directory);
    }

    [Theory]
    [InlineData("PowerShell")]
    [InlineData("CMD")]
    public async Task ImmediateInterruptDoesNotSpillIntoTheNextCommand(string protocol)
    {
        await Call("create", protocol: protocol);
        for (int i = 0; i < 2; i++)
        {
            await Call("command", text: protocol == "PowerShell" ? "Start-Sleep 30" : "ping -n 30 127.0.0.1");
            await InterruptAndWait();
            await Call("interrupt"); // idle
            Assert.Equal("OK", (await Run("echo OK")).Output.Trim());
        }
    }

    [Theory]
    [InlineData("PowerShell")]
    [InlineData("CMD")]
    public async Task InterruptPreservesEarlierBackgroundProcessAndItsLaterChild(string protocol)
    {
        // The background shell starts its child only after the next command is running.
        var name = "FBTest" + Guid.NewGuid().ToString("N");
        using var go = new EventWaitHandle(false, EventResetMode.ManualReset, name);
        using var ready = new EventWaitHandle(false, EventResetMode.ManualReset, name + "Ready");
        var file = Path.GetTempFileName();
        try
        {
            var script = $$"""
                $go = [Threading.EventWaitHandle]::OpenExisting('{{name}}')
                if (!$go.WaitOne(15000)) { exit }
                $p = Start-Process ping.exe -ArgumentList '-n 30 127.0.0.1' -WindowStyle Hidden -PassThru
                [IO.File]::WriteAllText('{{file.Replace("'", "''")}}', "$PID $($p.Id)")
                $null = [Threading.EventWaitHandle]::OpenExisting('{{name}}Ready').Set()
                Start-Sleep 30
                """;
            var args = "-NoProfile -NonInteractive -EncodedCommand " + Convert.ToBase64String(Encoding.Unicode.GetBytes(script));
            await Call("create", protocol: protocol);
            await Run(protocol == "PowerShell"
                ? $"Start-Process powershell.exe -WindowStyle Hidden -ArgumentList '{args}'"
                : $"start \"\" /b powershell.exe {args}");
            await Call("command", text: "ping -n 30 127.0.0.1");
            Assert.Equal("output", (await Next()).Type);
            go.Set();
            Assert.True(await Task.Run(() => ready.WaitOne(TimeSpan.FromSeconds(10))));
            var ids = (await File.ReadAllTextAsync(file)).Split(' ');
            using var parent = Process.GetProcessById(int.Parse(ids[0]));
            using var child = Process.GetProcessById(int.Parse(ids[1]));
            await InterruptAndWait();
            Assert.Equal("OK", (await Run("echo OK")).Output.Trim());
            Assert.False(parent.HasExited);
            Assert.False(child.HasExited);
            await Call("closeSession");
            await Task.WhenAll(parent.WaitForExitAsync(), child.WaitForExitAsync()).WaitAsync(TimeSpan.FromSeconds(5));
        }
        finally { File.Delete(file); }
    }

    [Fact]
    public async Task InterruptReapsWaitedPowerShellChildBeforeAcceptingAnotherCommand()
    {
        await Call("create", protocol: "PowerShell");
        var root = (await Run("$PID")).Output.Trim();
        var previous = await Run("(Start-Process ping.exe -ArgumentList '-n 30 127.0.0.1' -WindowStyle Hidden -PassThru).Id");
        using var background = Process.GetProcessById(int.Parse(previous.Output.Trim()));

        // A stopped Start-Process -Wait pipeline can leave its process alive.
        // Have the waited child report its own ID before interrupting it.
        var name = "FBWait" + Guid.NewGuid().ToString("N");
        using var ready = new EventWaitHandle(false, EventResetMode.ManualReset, name);
        var file = Path.GetTempFileName();
        try
        {
            var script = $$"""
                [IO.File]::WriteAllText('{{file.Replace("'", "''")}}', [string]$PID)
                $null = [Threading.EventWaitHandle]::OpenExisting('{{name}}').Set()
                Start-Sleep 30
                """;
            var args = "-NoProfile -NonInteractive -EncodedCommand " + Convert.ToBase64String(Encoding.Unicode.GetBytes(script));
            await Call("command", text: $"Start-Process powershell.exe -ArgumentList '{args}' -WindowStyle Hidden -Wait; echo AFTER");
            Assert.True(await Task.Run(() => ready.WaitOne(TimeSpan.FromSeconds(10))));
            using var waited = Process.GetProcessById(int.Parse(await File.ReadAllTextAsync(file)));
            Assert.False(waited.HasExited);
            await InterruptAndWait();
            Assert.True(waited.HasExited);
            Assert.False(background.HasExited);
            Assert.Equal(root, (await Run("$PID")).Output.Trim());
        }
        finally { File.Delete(file); }
    }

    [Theory]
    [InlineData("PowerShell", "closeSession")]
    [InlineData("PowerShell", "dispose")]
    [InlineData("CMD", "closeSession")]
    [InlineData("CMD", "dispose")]
    public async Task OutputArrivesWhileBusyAndShutdownReapsShellOrChild(string protocol, string action)
    {
        await Call("create", protocol: protocol);
        // In CMD the pid belongs to a child. Its inherited output pipe would keep
        // the session alive if shutdown terminated only the immediate shell.
        const string writeAndWait = "[Console]::Write($PID); Start-Sleep -Seconds 30";
        string command = protocol == "PowerShell" ? writeAndWait :
            $"\"{Environment.SystemDirectory}\\WindowsPowerShell\\v1.0\\powershell.exe\" " +
            $"-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -Command \"{writeAndWait}\"";
        await Call("command", text: command);
        var progress = await Next();
        Assert.Equal("output", progress.Type);
        using var process = Process.GetProcessById(int.Parse(progress.Text.Trim()));
        Assert.False(process.HasExited);
        await Call("command", text: "echo duplicate", error: "命令正在运行");

        var shutdown = action == "dispose" ? _bridge.DisposeAsync().AsTask() : (Task)Call(action);
        await shutdown.WaitAsync(TimeSpan.FromSeconds(5));
        await process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(3));
        Assert.True(process.HasExited);
        Assert.False(_events.Reader.TryPeek(out _));
    }

    [Fact]
    public async Task UntrustedOrReplayedCommandsNeverReachRunningShell()
    {
        await Call("create", protocol: "PowerShell");
        const string payload = """{"id":2,"action":"command","session":"term","text":"$env:FB_TEST='unexpected'"}""";
        await _bridge.DispatchAsync("https://example.invalid/index.html", payload);
        Assert.Empty(_responses);
        await Run("$env:FB_TEST='original'");
        await _bridge.DispatchAsync(Origin.Page, payload);
        Assert.Empty(_responses);
        Assert.Equal("original", (await Run("echo $env:FB_TEST")).Output.Trim());
    }

    [Fact]
    public async Task LongOutputPreservesEveryCharacterAndPromptSeparation()
    {
        await Call("create", protocol: "PowerShell");
        var output = await Run("[Console]::Write('中文😀' * 16000)");
        Assert.Equal(string.Concat(Enumerable.Repeat("中文😀", 16000)), output.Output);
        Assert.Equal("尾", (await Run("echo 尾")).Output.Trim());
    }
}
