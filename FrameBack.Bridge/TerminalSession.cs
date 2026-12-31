using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

namespace FrameBack.Bridge;

internal sealed record TerminalEvent(string Type, string Text, string Cwd);

internal sealed class TerminalSession(string protocol, string? initialDirectory) : IAsyncDisposable
{
    internal static string DefaultDirectory => Path.TrimEndingDirectorySeparator(AppContext.BaseDirectory);

    internal static string ResolveDirectory(string? value, bool fallback = false)
    {
        if (value is null) return DefaultDirectory;
        try
        {
            if (!string.IsNullOrWhiteSpace(value))
            {
                var path = Path.GetFullPath(value.Trim(), DefaultDirectory);
                if (Directory.Exists(path)) return Path.TrimEndingDirectorySeparator(path);
            }
        }
        catch (Exception ex) when (ex is ArgumentException or IOException or NotSupportedException) { }
        if (fallback) return DefaultDirectory;
        throw new ArgumentException("请选择有效的工作目录");
    }

    private readonly TaskCompletionSource<string> _ready = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly CancellationTokenSource _stop = new();
    private readonly object _inputGate = new();
    private readonly bool _powershell = protocol == "PowerShell";
    private readonly string _marker = "FB" + Guid.NewGuid().ToString("N");
    private readonly Encoding _encoding = ShellEncoding(protocol);
    private Task _lifetime = Task.CompletedTask;
    private volatile ShellProcess? _shell;
    private volatile IReadOnlySet<int>? _beforeCommand;
    private Stream? _input;
    private string _cwd = "";
    private int _running;
    private volatile bool _exited;

    [DllImport("kernel32.dll")]
    private static extern uint GetOEMCP();

    private static Encoding ShellEncoding(string protocol)
    {
        if (protocol == "PowerShell") return new UTF8Encoding(false);
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        // cmd reads redirected input with its OEM code page. Its interactive
        // parser cannot reliably decode multibyte input in UTF-8 mode.
        var page = (int)GetOEMCP();
        return Encoding.GetEncoding(page == 65001 ? 936 : page,
            EncoderFallback.ExceptionFallback, DecoderFallback.ReplacementFallback);
    }

    public async Task<string> StartAsync(Action<TerminalEvent> publish)
    {
        _lifetime = Task.Run(() => RunAsync(publish));
        try { return await _ready.Task.WaitAsync(TimeSpan.FromSeconds(15)).ConfigureAwait(false); }
        catch (TimeoutException) { throw new TimeoutException($"启动 {protocol} 超时"); }
    }

    public async Task SubmitAsync(string? text)
    {
        if (_exited || _stop.IsCancellationRequested) throw new InvalidOperationException("终端已退出");
        if (!_ready.Task.IsCompletedSuccessfully || _input is null)
            throw new InvalidOperationException("终端正在启动");
        if (string.IsNullOrWhiteSpace(text)) throw new ArgumentException("请输入命令");
        if (text.IndexOfAny(['\r', '\n', '\0', '\u001a', '\u0085', '\u2028', '\u2029']) >= 0)
            throw new ArgumentException("请一次输入一行命令");
        byte[] bytes;
        try { bytes = _encoding.GetBytes(text + "\r\n"); }
        catch (EncoderFallbackException)
        {
            throw new ArgumentException("当前 CMD 代码页无法表示这些字符，请使用 PowerShell");
        }
        if (!_powershell && bytes.Length - 2 > 8191) throw new ArgumentException("CMD 命令过长");
        lock (_inputGate)
        {
            if (Interlocked.CompareExchange(ref _running, 1, 0) != 0)
                throw new InvalidOperationException("命令正在运行");
            try { _beforeCommand = _shell?.CaptureProcessIds(); }
            catch (Exception ex) when (ex is Win32Exception or InvalidOperationException or ObjectDisposedException)
            {
                _beforeCommand = null;
            }
        }
        try { await _input.WriteAsync(bytes).ConfigureAwait(false); }
        catch (Exception ex) when (ex is IOException or InvalidOperationException)
        {
            _stop.Cancel();
            throw new IOException("终端输入已关闭", ex);
        }
    }

    public async Task InterruptAsync()
    {
        if (_exited || _stop.IsCancellationRequested) throw new InvalidOperationException("终端已退出");
        if (!_ready.Task.IsCompletedSuccessfully) throw new InvalidOperationException("终端正在启动");
        ShellProcess? shell;
        IReadOnlySet<int>? beforeCommand;
        lock (_inputGate)
        {
            if (Volatile.Read(ref _running) == 0) return;
            shell = _shell;
            beforeCommand = _beforeCommand;
        }

        if (beforeCommand is null) throw new InvalidOperationException("无法确认命令进程，中断已取消");

        // The first Ctrl+C can arrive while the shell is still spawning the
        // command's executable. Briefly retry instead of missing that process.
        for (var attempt = 0; attempt < 20; attempt++)
        {
            if (_exited || _stop.IsCancellationRequested) throw new InvalidOperationException("终端已退出");
            if (Volatile.Read(ref _running) == 0) return;
            int stopped;
            try { stopped = shell?.Interrupt(beforeCommand) ?? 0; }
            catch (Exception ex) when (ex is Win32Exception or InvalidOperationException or ObjectDisposedException)
            {
                if (!_exited) throw new IOException("无法中断正在运行的命令", ex);
                return;
            }
            if (stopped != 0) return;
            await Task.Delay(50).ConfigureAwait(false);
        }
        if (Volatile.Read(ref _running) != 0)
            throw new InvalidOperationException("无法中断该命令，命令仍在运行");
    }

    private ShellProcess Launch()
    {
        var directory = ResolveDirectory(initialDirectory);
        var system = Environment.SystemDirectory;
        if (_powershell)
        {
            // One runspace, one submitted line at a time. Dot-sourcing preserves
            // shell variables, functions and location. No user text is placed on
            // the process command line or interpolated into the bootstrap.
            var script = $$"""
                # Windows PowerShell decodes redirected native tools using Console.OutputEncoding.
                # Keep the host pipes Unicode even when utilities write the system OEM code page.
                $utf8 = [Text.UTF8Encoding]::new($false)
                [Console]::InputEncoding = $utf8
                [Console]::OutputEncoding = $OutputEncoding = [Text.Encoding]::GetEncoding({{GetOEMCP()}})
                $writer = [IO.StreamWriter]::new([Console]::OpenStandardOutput(), $utf8)
                $writer.AutoFlush = $true
                [Console]::SetOut($writer)
                [Console]::SetError($writer)
                $ProgressPreference = 'SilentlyContinue'
                while ($true) {
                    [Console]::Write('{{_marker}}:' + $PWD.Path + ':{{_marker}}')
                    $__framebackLine = [Console]::ReadLine()
                    if ($null -eq $__framebackLine) { break }
                    try {
                        . ([ScriptBlock]::Create($__framebackLine)) *>&1 | ForEach-Object {
                            if ($_ -is [Management.Automation.ErrorRecord]) { $_.ToString() } else { $_ }
                        } | Out-Default
                    }
                    catch { [Console]::WriteLine($_.Exception.Message) }
                }
                """;
            return new(Path.Combine(system, @"WindowsPowerShell\v1.0\powershell.exe"),
                $"-NoLogo -NoProfile -NonInteractive -Command \"{script}\"", directory);
        }
        if (directory.StartsWith(@"\\", StringComparison.Ordinal))
            throw new ArgumentException("CMD 请选择本地工作目录");
        try { _encoding.GetByteCount(directory); }
        catch (EncoderFallbackException)
        {
            throw new ArgumentException("当前 CMD 代码页无法表示工作目录，请使用 PowerShell");
        }
        var setup = GetOEMCP() == 65001 ? $"\"{system}\\chcp.com\" 936>nul & " : "";
        return new(Path.Combine(system, "cmd.exe"),
            $"/D /Q /V:OFF /S /K \"{setup}prompt {_marker}:$P:{_marker}\"", directory);
    }

    private async Task RunAsync(Action<TerminalEvent> publish)
    {
        var reason = "终端已退出";
        try
        {
            using var child = Launch();
            _shell = child;
            _input = child.Input;
            using var stop = _stop.Token.Register(child.Stop);
            var read = Task.Factory.StartNew(() => Read(child.Output, publish),
                CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);
            var exit = child.Process.WaitForExitAsync();
            await Task.WhenAny(exit, read).ConfigureAwait(false);
            if (read.IsFaulted) child.Stop();
            await exit.ConfigureAwait(false);
            // Descendants may still hold copies of stdout. Close the job before
            // waiting for the final buffered characters and end-of-file.
            child.Stop();
            await read.ConfigureAwait(false);
            reason = $"终端已退出，退出代码 {child.Process.ExitCode}";
        }
        catch (Exception ex) when (ex is Win32Exception or InvalidOperationException or IOException
            or UnauthorizedAccessException or ArgumentException)
        {
            reason = ex is ArgumentException ? ex.Message : $"无法运行 {protocol}，请检查工作目录和访问权限";
        }
        finally
        {
            _exited = true;
            if (_stop.IsCancellationRequested) reason = "终端已停止";
            if (!_ready.TrySetException(new IOException(reason)))
                publish(new("exit", reason, _cwd));
        }
    }

    // The prompt is a per-process delimiter. Keep only a partial delimiter or
    // path across reads, and stream the rest even if no newline was printed.
    private void Read(Stream output, Action<TerminalEvent> publish)
    {
        var prefix = (_powershell ? "" : "\r\n") + _marker + ":";
        var suffix = ":" + _marker;
        using var reader = new StreamReader(output, _encoding, false, 4096, leaveOpen: true);
        var buffer = new char[4096];
        var pending = "";
        void Output(string value)
        {
            if (_ready.Task.IsCompletedSuccessfully && value.Length > 0)
                publish(new("output", value, _cwd));
        }

        int count;
        while ((count = reader.Read(buffer, 0, buffer.Length)) != 0)
        {
            pending += new string(buffer, 0, count);
            while (pending.Length > 0)
            {
                var start = pending.IndexOf(prefix, StringComparison.Ordinal);
                if (start < 0)
                {
                    int tail = Math.Min(pending.Length, prefix.Length - 1);
                    while (tail > 0 && !pending.AsSpan(^tail..).SequenceEqual(prefix.AsSpan(0, tail))) tail--;
                    if (char.IsHighSurrogate(pending[^1])) tail = 1;
                    Output(pending[..^tail]);
                    pending = pending[^tail..];
                    break;
                }
                Output(pending[..start]);
                pending = pending[start..];
                var end = pending.IndexOf(suffix, prefix.Length, StringComparison.Ordinal);
                if (end < 0)
                {
                    if (pending.Length > 32768 + prefix.Length) throw new IOException("工作目录过长");
                    break;
                }
                _cwd = pending[prefix.Length..end];
                pending = pending[(end + suffix.Length)..];
                if (!_ready.TrySetResult(_cwd) && Interlocked.Exchange(ref _running, 0) == 1)
                    publish(new("done", "", _cwd));
            }
        }
        Output(pending);
    }

    public async ValueTask DisposeAsync()
    {
        _stop.Cancel();
        await _lifetime.ConfigureAwait(false);
    }
}
