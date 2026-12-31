using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;
using Xunit;

namespace FrameBack.Bridge.Tests;

public sealed class TerminalTests : IAsyncLifetime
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

    [Theory]
    [InlineData("PowerShell")]
    [InlineData("CMD")]
    public async Task InterruptStopsOnlyTheRunningCommandAndTheShellAcceptsInput(string protocol)
    {
        await Call("create", protocol: protocol);
        await Call("command", text: "ping -n 30 127.0.0.1");
        var progress = await Next();
        Assert.Equal("output", progress.Type);
        Assert.NotEmpty(progress.Text);

        await Call("interrupt");
        while (true)
        {
            var (type, _, _) = await Next();
            if (type == "done") break;
            Assert.Equal("output", type);
        }
        Assert.Equal("OK", (await Run("echo OK")).Output.Trim());
    }

    [Fact]
    public async Task InProcessCommandReportsFailedInterruptInsteadOfSilentSuccess()
    {
        await Call("create", protocol: "PowerShell");
        await Call("command", text: "Start-Sleep -Seconds 30");
        await Call("interrupt", error: "无法中断该命令，命令仍在运行");
    }

    [Fact]
    public async Task InterruptDoesNotKillBackgroundProcessesStartedByEarlierCommands()
    {
        await Call("create", protocol: "PowerShell");
        const string startBackground = "$p = Start-Process -PassThru powershell -ArgumentList " +
            "'-NoLogo','-NoProfile','-Command','Start-Sleep -Seconds 30'; echo $p.Id";
        var started = await Run(startBackground);
        using var background = Process.GetProcessById(int.Parse(started.Output.Trim()));
        Assert.False(background.HasExited);

        try
        {
            await Call("command", text: "ping -n 30 127.0.0.1");
            var progress = await Next();
            Assert.Equal("output", progress.Type);
            Assert.NotEmpty(progress.Text);
            await Call("interrupt");
            while (true)
            {
                var (type, _, _) = await Next();
                if (type == "done") break;
                Assert.Equal("output", type);
            }
            Assert.False(background.HasExited);
            Assert.Equal("OK", (await Run("echo OK")).Output.Trim());
        }
        finally
        {
            if (!background.HasExited) background.Kill(entireProcessTree: true);
        }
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
