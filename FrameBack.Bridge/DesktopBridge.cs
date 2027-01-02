using System.Text.Json;
using FrameBack.Protocol;
using FrameBack.Transport;

namespace FrameBack.Bridge;

/// <summary>One instance per WebView, one independent link and preview per session.</summary>
public sealed class DesktopBridge : IAsyncDisposable
{
    private readonly Action<string> post;
    private readonly Action<string> window;
    private readonly Func<string, Task<string?>>? browseDirectory;
    private readonly Func<Endpoint, Action<LinkEvent>, CancellationToken, SlaveDevice?, Action<SlaveSnapshot>?, Task<Link>> openLink;
    private readonly object _gate = new();
    private readonly Dictionary<string, Session> _sessions = [];
    private readonly Dictionary<string, TerminalSession> _terminals = [];
    private long _lastId;
    private bool _disposed;

    public DesktopBridge(Action<string> post, Action<string> window,
        Func<string, Task<string?>>? browseDirectory = null)
        : this(post, window, browseDirectory, null)
    {
    }

    internal DesktopBridge(Action<string> post, Action<string> window,
        Func<string, Task<string?>>? browseDirectory,
        Func<Endpoint, Action<LinkEvent>, CancellationToken, Task<Link>>? openLink)
    {
        this.post = post;
        this.window = window;
        this.browseDirectory = browseDirectory;
        this.openLink = openLink is not null
            ? (endpoint, publish, token, _, _) => openLink(endpoint, publish, token)
            : (endpoint, publish, token, slave, onSlaveChanged) =>
                Link.OpenAsync(endpoint, publish, token, slave: slave, onSlaveChanged: onSlaveChanged);
    }

    // post only enqueues on the UI thread. Never wait on WebView from a link callback.
    public async Task DispatchAsync(string source, string json)
    {
        if (!Origin.Trusted(source)) return;
        Command? command;
        try { command = Message.Read(json); }
        catch (JsonException) { return; }
        if (command is null) return;

        try
        {
            Task pending;
            lock (_gate)
            {
                if (_disposed || command.Id <= _lastId || command.Id > 9007199254740991) return;
                _lastId = command.Id;
                pending = Start(command);
            }
            await pending.ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is ArgumentException or IOException or InvalidOperationException
            or UnauthorizedAccessException or OperationCanceledException or TimeoutException)
        {
            var reason = ex switch
            {
                OperationCanceledException => "操作已取消",
                UnauthorizedAccessException => "请检查串口访问权限",
                ObjectDisposedException => "连接已关闭",
                _ => ex.Message
            };
            lock (_gate) Reply(command, error: reason);
        }
    }

    private Task Start(Command cmd)
    {
        switch (cmd.Action)
        {
            case "defaultDir":
                Reply(cmd, TerminalSession.DefaultDirectory);
                return Task.CompletedTask;
            case "browseDir":
                return BrowseAsync(cmd);
            case "ports":
                Reply(cmd, Link.GetPorts());
                return Task.CompletedTask;
            case "localIps":
                Reply(cmd, Link.GetLocalAddresses());
                return Task.CompletedTask;
            case "minimize" or "maximize" or "close":
                Reply(cmd);
                window(cmd.Action);
                return Task.CompletedTask;
        }

        if (cmd.Session.Length is 0 or > 64 || !cmd.Session.All(char.IsAsciiLetterOrDigit))
            throw new ArgumentException("会话标识无效");
        if (cmd.Action == "create")
        {
            if (_sessions.ContainsKey(cmd.Session) || _terminals.ContainsKey(cmd.Session))
                throw new ArgumentException("会话已存在");
            if (cmd.Protocol is "PowerShell" or "CMD")
            {
                var shell = new TerminalSession(cmd.Protocol, cmd.Text);
                _terminals.Add(cmd.Session, shell);
                return StartTerminalAsync(cmd, shell);
            }
            if (cmd.Protocol is not ("TCP" or "RTU")) throw new ArgumentException("请选择会话类型");
            _sessions.Add(cmd.Session, new(cmd.Protocol));
            Reply(cmd);
            return Task.CompletedTask;
        }
        if (_terminals.TryGetValue(cmd.Session, out var terminal))
        {
            switch (cmd.Action)
            {
                case "command": return CommandAsync(cmd, terminal);
                case "closeSession":
                    _terminals.Remove(cmd.Session);
                    return StopTerminalAsync(cmd, terminal);
                case "interrupt": return StopTerminalAsync(cmd, terminal);
                default: throw new ArgumentException("操作无效");
            }
        }
        if (!_sessions.TryGetValue(cmd.Session, out var session)) throw new ArgumentException("会话已关闭");

        var current = session.Connection;
        switch (cmd.Action)
        {
            case "open":
                if (current is not null) throw new InvalidOperationException("请先关闭当前连接");
                if (cmd.Endpoint is null || cmd.Endpoint.Protocol != session.Protocol)
                    throw new ArgumentException("连接参数与会话协议不一致");
                session.Connection = new(cmd.Id);
                return OpenAsync(cmd, session, session.Connection);
            case "closeSession":
                _sessions.Remove(cmd.Session);
                goto case "disconnect";
            case "disconnect":
                if (cmd.Action == "disconnect" && current?.Generation != cmd.Generation)
                    throw new InvalidOperationException("连接已变更");
                session.Connection = null;
                return DisconnectAsync(cmd, current);
            case "preview":
                if (current?.Waiting == true) throw new InvalidOperationException("等待回复");
                Reply(cmd, session.Edit(cmd));
                return Task.CompletedTask;
            case "linkInfo":
                if (current?.Link is null || current.Generation != cmd.Generation)
                    throw new InvalidOperationException("连接已变更");
                Reply(cmd, current.Link.GetInfo());
                return Task.CompletedTask;
            case "signals":
                if (session.Protocol != "RTU") throw new ArgumentException("仅串口会话支持设置 DTR/RTS");
                if (current?.Link is null || current.Generation != cmd.Generation)
                    throw new InvalidOperationException("请先打开串口");
                if (cmd.Dtr is null || cmd.Rts is null) throw new ArgumentException("请提供 DTR 和 RTS 状态");
                return SignalsAsync(cmd, current, cmd.Dtr.Value, cmd.Rts.Value);
            case "slaveState":
                Reply(cmd, session.Slave.Snapshot());
                return Task.CompletedTask;
            case "slaveConfig":
                if (cmd.Slave is null) throw new ArgumentException("请提供从站配置");
                if (session.Protocol == "RTU" && cmd.Slave.UnitId is < 1 or > 247)
                    throw new ArgumentException("RTU 从站站号范围为 1 至 247");
                Reply(cmd, session.Slave.Configure(cmd.Slave));
                return Task.CompletedTask;
            case "slaveResponse":
                if (cmd.Slave is null) throw new ArgumentException("请提供从站响应设置");
                if (session.Protocol == "RTU" && cmd.Slave.UnitId is < 1 or > 247)
                    throw new ArgumentException("RTU 从站站号范围为 1 至 247");
                Reply(cmd, session.Slave.ConfigureResponse(cmd.Slave));
                return Task.CompletedTask;
            case "slaveReset":
                Reply(cmd, session.Slave.Reset());
                return Task.CompletedTask;
            case "slaveEdit":
                if (cmd.Edits is null || cmd.Edits.Length == 0)
                    throw new ArgumentException("请提供要修改的数据项");
                Reply(cmd, session.Slave.SetValues(cmd.Edits, persistInitial: cmd.PersistInitial));
                return Task.CompletedTask;
            case "send":
                if (current?.Link is null || current.Generation != cmd.Generation)
                    throw new InvalidOperationException(session.Protocol == "TCP" ? "请先连接" : "请先打开串口");
                if (current.Waiting) throw new InvalidOperationException("等待回复");
                var request = session.TakeRequest(cmd);
                if (!current.Link.IsServer) current.Waiting = true;
                return SendAsync(cmd, current, request, cmd.Target);
            default:
                throw new ArgumentException("操作无效");
        }
    }

    private void Reply(Command cmd, object? data = null, string? error = null)
    {
        if (!_disposed) post(Message.Response(cmd, data, error));
    }

    private async Task BrowseAsync(Command cmd)
    {
        if (browseDirectory is null) throw new InvalidOperationException("无法选择文件夹");
        var initial = TerminalSession.ResolveDirectory(cmd.Text, fallback: true);
        var selected = await browseDirectory(initial).ConfigureAwait(false);
        lock (_gate) Reply(cmd, selected);
    }

    private async Task StartTerminalAsync(Command cmd, TerminalSession shell)
    {
        try
        {
            var directory = await shell.StartAsync(data =>
            {
                lock (_gate)
                    if (!_disposed && _terminals.GetValueOrDefault(cmd.Session) == shell)
                        post(Message.Terminal(cmd.Session, data));
            }).ConfigureAwait(false);
            lock (_gate)
            {
                if (_terminals.GetValueOrDefault(cmd.Session) != shell)
                    throw new OperationCanceledException();
                Reply(cmd, directory);
            }
        }
        catch
        {
            lock (_gate)
                if (_terminals.GetValueOrDefault(cmd.Session) == shell) _terminals.Remove(cmd.Session);
            await shell.DisposeAsync().ConfigureAwait(false);
            throw;
        }
    }

    private async Task CommandAsync(Command cmd, TerminalSession shell)
    {
        await shell.SubmitAsync(cmd.Text).ConfigureAwait(false);
        lock (_gate) Reply(cmd);
    }

    private async Task StopTerminalAsync(Command cmd, TerminalSession shell)
    {
        await shell.DisposeAsync().ConfigureAwait(false);
        lock (_gate) Reply(cmd);
    }

    private async Task OpenAsync(Command cmd, Session session, Connection connection)
    {
        var token = connection.Stop.Token;
        Link opened;
        try
        {
            var isSlave = cmd.Endpoint!.IsSlave;
            opened = await openLink(cmd.Endpoint!, data =>
            {
                lock (_gate)
                {
                    if (_disposed || session.Connection != connection) return;
                    // An unsolicited packet or FIN can race with ConnectAsync's continuation.
                    if (connection.Link is null) connection.Early.Add(data);
                    else Publish(cmd.Session, session, connection, data);
                }
            }, token, isSlave ? session.Slave : null, isSlave ? snapshot =>
            {
                lock (_gate)
                {
                    if (!_disposed && session.Connection == connection)
                        post(Message.Slave(cmd.Session, snapshot));
                }
            } : null).ConfigureAwait(false);
        }
        catch
        {
            lock (_gate)
            {
                if (session.Connection == connection)
                {
                    session.Connection = null;
                    connection.Stop.Dispose();
                }
            }
            throw;
        }

        lock (_gate)
        {
            if (!_disposed && session.Connection == connection)
            {
                connection.Link = opened;
                Reply(cmd, connection.Generation);
                foreach (var data in connection.Early) Publish(cmd.Session, session, connection, data);
                connection.Early.Clear();
                return;
            }
        }
        await opened.DisposeAsync().ConfigureAwait(false);
        lock (_gate) Reply(cmd, error: "操作已取消");
    }

    private void Publish(string id, Session session, Connection connection, LinkEvent data)
    {
        if (data.Status.Length != 0) connection.Waiting = false;
        post(Message.Event(id, connection.Generation, data));
        if (data.Type == "closed")
        {
            session.Connection = null;
            _ = connection.DisposeAsync();
        }
    }

    private async Task SignalsAsync(Command cmd, Connection connection, bool dtr, bool rts)
    {
        await connection.Link!.SetSignalsAsync(dtr, rts, connection.Stop.Token).ConfigureAwait(false);
        lock (_gate) Reply(cmd);
    }

    private async Task SendAsync(Command cmd, Connection connection, (byte[] Bytes, bool Write, bool CrcSelected) request, string? target)
    {
        try
        {
            await connection.Link!.SendAsync(request.Bytes, request.Write, connection.Stop.Token,
                request.CrcSelected, target, cmd.TargetIds).ConfigureAwait(false);
            lock (_gate) Reply(cmd);
        }
        catch
        {
            lock (_gate) connection.Waiting = false;
            throw;
        }
    }

    private async Task DisconnectAsync(Command cmd, Connection? connection)
    {
        if (connection is not null) await connection.DisposeAsync().ConfigureAwait(false);
        lock (_gate) Reply(cmd);
    }

    public async ValueTask DisposeAsync()
    {
        Connection[] connections;
        TerminalSession[] terminals;
        lock (_gate)
        {
            if (_disposed) return;
            _disposed = true;
            connections = _sessions.Values.Select(s => s.Connection).OfType<Connection>().ToArray();
            foreach (var session in _sessions.Values) session.Connection = null;
            _sessions.Clear();
            terminals = _terminals.Values.ToArray();
            _terminals.Clear();
        }
        await Task.WhenAll(connections.Select(c => c.DisposeAsync().AsTask())
            .Concat(terminals.Select(t => t.DisposeAsync().AsTask()))).ConfigureAwait(false);
    }
}
