using System.Text.Json.Serialization;

namespace FrameBack.Protocol;

public sealed class StrictSlaveResponseModeConverter : JsonStringEnumConverter<SlaveResponseMode>
{
    public StrictSlaveResponseModeConverter() : base(namingPolicy: null, allowIntegerValues: false) { }
}

[JsonConverter(typeof(StrictSlaveResponseModeConverter))]
public enum SlaveResponseMode
{
    Normal,
    Silent,
    Delay,
    Busy
}

[JsonConverter(typeof(JsonStringEnumConverter<SlaveResponseAction>))]
public enum SlaveResponseAction
{
    Respond,
    Delay,
    Suppress
}

public sealed record SlaveAreaWindow(int Start = 0, int Quantity = 100);

public sealed record SlaveAreaWindows
{
    public SlaveAreaWindows()
    {
    }

    public SlaveAreaWindows(SlaveAreaWindow coils, SlaveAreaWindow discreteInputs,
        SlaveAreaWindow holdingRegisters, SlaveAreaWindow inputRegisters)
    {
        Coils = coils;
        DiscreteInputs = discreteInputs;
        HoldingRegisters = holdingRegisters;
        InputRegisters = inputRegisters;
    }

    public SlaveAreaWindow Coils { get; init; } = new();
    public SlaveAreaWindow DiscreteInputs { get; init; } = new();
    public SlaveAreaWindow HoldingRegisters { get; init; } = new();
    public SlaveAreaWindow InputRegisters { get; init; } = new();
}

public sealed record SlaveResponseSettings(
    SlaveResponseMode Mode = SlaveResponseMode.Normal,
    int DelayMilliseconds = 0);
