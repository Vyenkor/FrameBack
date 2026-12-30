using FrameBack.Protocol;
using FrameBack.Transport;

namespace FrameBack.Bridge;

internal sealed class Session(string protocol)
{
    private long _version;
    private Preview? _preview;
    private bool _crcSelected;
    public string Protocol { get; } = protocol;
    public Connection? Connection { get; set; }

    public Preview Edit(Command command)
    {
        if (command.Version <= _version) throw new InvalidOperationException("报文已更新，请核对后发送");
        _preview = null;
        _version = command.Version;
        _crcSelected = command.Kind == "crc";
        _preview = command.Kind switch
        {
            "raw" when command.Text is not null => Modbus.Raw(command.Text),
            "crc" when command.Text is not null => Modbus.Crc(command.Text),
            "decode" when command.Text is not null => Modbus.Decode(Protocol, command.Text),
            "build" when command.Fields is not null => Modbus.Build(Protocol, command.Fields),
            _ => throw new ArgumentException("请检查报文参数")
        };
        return _preview;
    }

    public (byte[] Bytes, bool Write, bool CrcSelected) TakeRequest(Command command)
    {
        if (_version != command.Version || _preview is not { Error: null, Length: > 0 } ready ||
            ready.Hex != command.Text)
            throw new InvalidOperationException("报文已更新，请核对后发送");

        // One confirmed revision authorizes exactly one write, including scheduled sends.
        _preview = null;
        return (Convert.FromHexString(ready.Hex.Replace(" ", "")), ready.Fields?.Fn is "5" or "6" or "15" or "16", _crcSelected);
    }
}

internal sealed class Connection(long generation) : IAsyncDisposable
{
    public long Generation { get; } = generation;
    public CancellationTokenSource Stop { get; } = new();
    public Link? Link { get; set; }
    public List<LinkEvent> Early { get; } = [];
    public bool Waiting { get; set; }

    public async ValueTask DisposeAsync()
    {
        Stop.Cancel();
        if (Link is not null) await Link.DisposeAsync().ConfigureAwait(false);
        Stop.Dispose();
    }
}
