using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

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
    private readonly bool _powershell = protocol == "PowerShell";
    private readonly string _marker = "FB" + Guid.NewGuid().ToString("N");
    private readonly Encoding _encoding = ShellEncoding(protocol);
    private Task _lifetime = Task.CompletedTask;
    private readonly object _gate = new();
    private ShellProcess? _child;
    private EventWaitHandle? _signal;
    private TaskCompletionSource? _running;
    private ShellProcess? _interrupted;
    private string _cwd = "";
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
        if (!_ready.Task.IsCompletedSuccessfully)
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
        ShellProcess child;
        TaskCompletionSource command;
        lock (_gate)
        {
            if (_running != null) throw new InvalidOperationException("命令正在运行");
            child = _child ?? throw new InvalidOperationException("终端已退出");
            try { child.IsolateCommand(); }
            catch (Win32Exception ex) { throw new IOException($"无法隔离 {protocol} 命令，未执行", ex); }
            command = _running = new(TaskCreationOptions.RunContinuationsAsynchronously);
        }
        try { await child.Input.WriteAsync(bytes).ConfigureAwait(false); }
        catch (Exception ex) when (ex is IOException or InvalidOperationException)
        {
            lock (_gate)
                if (command != _running || _interrupted != null) return;
            _stop.Cancel();
            throw new IOException("终端输入已关闭", ex);
        }
    }

    public async Task InterruptAsync()
    {
        Task completed;
        lock (_gate)
        {
            if (_running == null) return;
            if (_interrupted == null && _child != null)
            {
                try
                {
                    if (_powershell) _signal!.Set();
                    else _child.InterruptCmd();
                }
                catch (Win32Exception ex) { throw new IOException("无法中断该命令", ex); }
                _interrupted = _child;
            }
            completed = _running.Task;
        }
        // Only a prompt (or exit) confirms completion. A blocking native call
        // in a PowerShell cmdlet can take time to respond to pipeline stop.
        try { await completed.WaitAsync(TimeSpan.FromSeconds(5)).ConfigureAwait(false); }
        catch (TimeoutException) { throw new TimeoutException("仍在等待中断，如需强制停止请关闭会话"); }
    }

    private ShellProcess Launch(SafeFileHandle session, string directory)
    {
        var system = Environment.SystemDirectory;
        if (_powershell)
        {
            // One persistent user runspace. Dot-sourcing preserves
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
                # The controller waits outside the user runspace so it can stop
                # the active pipeline before any subsequent statements run.
                $signal = [Threading.EventWaitHandle]::OpenExisting('{{_marker}}')
                $rs = [RunspaceFactory]::CreateRunspace($Host)
                $rs.Open()
                $rs.SessionStateProxy.Path.SetLocation($PWD.Path) | Out-Null
                $rs.SessionStateProxy.SetVariable('ProgressPreference', 'SilentlyContinue')
                $rs.SessionStateProxy.SetVariable('OutputEncoding', $OutputEncoding)
                $wrapper = @'
                $global:__framebackDone = $false
                try {
                    # Give top-level break and continue a loop target so they reach the completion flag.
                    do {
                        . ([ScriptBlock]::Create($args[0])) *>&1 | ForEach-Object {
                            if ($_ -is [Management.Automation.ErrorRecord]) { $_.ToString() } else { $_ }
                        } | Out-Default
                    } while ($false)
                }
                catch { [Console]::WriteLine($_.Exception.Message) }
                $global:__framebackDone = $true
                '@
                $stopped = ''
                while ($true) {
                    [Console]::Write('{{_marker}}:' + $stopped + $rs.SessionStateProxy.Path.CurrentLocation.Path + ':{{_marker}}')
                    $stopped = ''
                    $line = [Console]::ReadLine()
                    if ($null -eq $line) { break }
                    if ($signal.WaitOne(0)) { $stopped = [char]3; continue }
                    $pipeline = [PowerShell]::Create()
                    $pipeline.Runspace = $rs
                    try {
                        $null = $pipeline.AddScript($wrapper, $false).AddArgument($line)
                        $result = $pipeline.BeginInvoke()
                        $handles = [Threading.WaitHandle[]]@($result.AsyncWaitHandle, $signal)
                        if ([Threading.WaitHandle]::WaitAny($handles) -eq 1) { $pipeline.Stop() }
                        try { $null = $pipeline.EndInvoke($result) }
                        catch [Management.Automation.PipelineStoppedException] { $stopped = [char]3; continue }
                        # An explicit exit sets the host exit code and skips the wrapper tail.
                        if (!$rs.SessionStateProxy.GetVariable('__framebackDone')) { break }
                    }
                    finally { $pipeline.Dispose() }
                }
                $rs.Dispose()
                $signal.Dispose()
                """;
            return new(session, Path.Combine(system, @"WindowsPowerShell\v1.0\powershell.exe"),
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
        return new(session, Path.Combine(system, "cmd.exe"),
            $"/D /Q /V:OFF /S /K \"{setup}prompt {_marker}:$P:{_marker}\"", directory);
    }

    private ShellProcess RestartCmd(SafeFileHandle session, string directory)
    {
        foreach (var path in new[] { directory, DefaultDirectory }.Distinct(StringComparer.OrdinalIgnoreCase))
        {
            if (!Directory.Exists(path)) continue;
            try { return Launch(session, path); }
            catch (Exception ex) when (!_stop.IsCancellationRequested &&
                ex is ArgumentException or Win32Exception)
            {
                // CMD may reject the path, or it may disappear during CreateProcess.
            }
        }
        return Launch(session, Path.GetPathRoot(Environment.SystemDirectory)!);
    }

    private async Task RunAsync(Action<TerminalEvent> publish)
    {
        var reason = "终端已退出";
        var drains = new List<Task>();
        try
        {
            using var session = ShellProcess.CreateSessionJob();
            using var signal = _powershell ? new EventWaitHandle(false, EventResetMode.ManualReset, _marker) : null;
            _signal = signal;
            using var stop = _stop.Token.Register(session.Dispose);
            var directory = ResolveDirectory(initialDirectory);
            while (!_stop.IsCancellationRequested)
            {
                var child = _ready.Task.IsCompletedSuccessfully
                    ? RestartCmd(session, directory) : Launch(session, directory);
                lock (_gate) _child = child;
                var read = Task.Factory.StartNew(() => Read(child, publish),
                    CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);
                var exit = child.Process.WaitForExitAsync();
                await Task.WhenAny(exit, read).ConfigureAwait(false);
                if (read.IsFaulted) session.Dispose();
                await exit.ConfigureAwait(false);
                lock (_gate)
                {
                    if (!_powershell && _interrupted == child && !_stop.IsCancellationRequested && !read.IsFaulted)
                    {
                        _child = null;
                        directory = _cwd;
                        // A previous background process may still own stdout.
                        // Drain that pipe separately until it or the session exits.
                        drains.RemoveAll(task => task.IsCompletedSuccessfully);
                        drains.Add(DisposeAfterReadAsync(child, read));
                        continue;
                    }
                }
                session.Dispose();
                using (child)
                {
                    await read.ConfigureAwait(false);
                    reason = $"终端已退出，退出代码 {child.Process.ExitCode}";
                }
                break;
            }
        }
        catch (Exception ex) when (ex is Win32Exception or InvalidOperationException or IOException
            or UnauthorizedAccessException or ArgumentException)
        {
            reason = ex is ArgumentException ? ex.Message : $"无法运行 {protocol}，请检查工作目录和访问权限";
        }
        finally
        {
            // Closing the session job ends the last inherited writers. Finish
            // delivering their output before publishing the terminal exit.
            await Task.WhenAll(drains).ConfigureAwait(false);
            lock (_gate)
            {
                _child = null;
                _interrupted = null;
                _exited = true;
                _running?.TrySetResult();
                _running = null;
            }
            if (_stop.IsCancellationRequested) reason = "终端已停止";
            if (!_ready.TrySetException(new IOException(reason)))
                publish(new("exit", reason, _cwd));
        }
    }

    private static async Task DisposeAfterReadAsync(ShellProcess child, Task read)
    {
        using (child)
        {
            try { await read.ConfigureAwait(false); }
            catch (IOException) { } // The interrupted shell no longer owns the session.
        }
    }

    // The prompt is a per-session delimiter. Keep only a partial delimiter or
    // path across reads, and stream the rest even if no newline was printed.
    private void Read(ShellProcess child, Action<TerminalEvent> publish)
    {
        var prefix = (_powershell ? "" : "\r\n") + _marker + ":";
        var suffix = ":" + _marker;
        using var reader = new StreamReader(child.Output, _encoding, false, 4096, leaveOpen: true);
        var buffer = new char[4096];
        var pending = "";
        bool firstPrompt = true;
        void Output(string value)
        {
            if (!firstPrompt && value.Length > 0 && !_stop.IsCancellationRequested)
                publish(new("output", value, Volatile.Read(ref _cwd)));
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
                var directory = pending[prefix.Length..end];
                pending = pending[(end + suffix.Length)..];
                // ETX is an acknowledgement from the controller. A late Ctrl+C
                // for a completed line must not kill its background processes.
                bool stopped = _powershell && directory.StartsWith('\u0003');
                bool childrenStopped = true;
                if (stopped)
                {
                    directory = directory[1..];
                    bool requested;
                    lock (_gate) requested = _interrupted == child;
                    if (requested) childrenStopped = child.StopPowerShellChildren();
                }
                string notice;
                lock (_gate)
                {
                    if (_child != child || (!_powershell && _interrupted == child)) continue;
                    firstPrompt = false;
                    var previousDirectory = _cwd;
                    _cwd = directory;
                    if (_ready.TrySetResult(_cwd) || _running == null) continue;
                    notice = stopped ? "^C\r\n" : "";
                    if (!childrenStopped)
                        notice += "部分子进程可能仍在运行，请关闭会话以结束它们。\r\n";
                    if (!_powershell && _interrupted != null)
                    {
                        notice = "^C\r\nCMD 已重新启动，临时环境变量已重置。\r\n";
                        if (!directory.Equals(previousDirectory, StringComparison.OrdinalIgnoreCase))
                            notice += $"原工作目录不可用，已切换到 {directory}。\r\n";
                    }
                    _signal?.Reset();
                    _interrupted = null;
                    _running.TrySetResult();
                    _running = null;
                }
                publish(new("done", notice, directory));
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
