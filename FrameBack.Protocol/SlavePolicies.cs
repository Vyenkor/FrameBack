using System.Text.Json.Serialization;

namespace FrameBack.Protocol;

[JsonConverter(typeof(JsonStringEnumConverter<SlaveDataArea>))]
public enum SlaveDataArea
{
    Coils,
    DiscreteInputs,
    HoldingRegisters,
    InputRegisters
}

[JsonConverter(typeof(JsonStringEnumConverter<SlaveDataRuleKind>))]
public enum SlaveDataRuleKind
{
    Increment,
    Random,
    Toggle
}

[JsonConverter(typeof(JsonStringEnumConverter<SlaveResponseMode>))]
public enum SlaveResponseMode
{
    Normal,
    Delay,
    Silent,
    Exception
}

[JsonConverter(typeof(JsonStringEnumConverter<SlaveResponseAction>))]
public enum SlaveResponseAction
{
    Respond,
    Delay,
    Suppress
}

public sealed record SlaveDataRule(
    SlaveDataArea Area,
    int StartAddress,
    int EndAddress,
    SlaveDataRuleKind Kind,
    int IntervalMs,
    int Step = 1,
    int MinValue = 0,
    int MaxValue = 65535,
    int Seed = 1);

public sealed record SlaveResponsePolicy(
    SlaveResponseMode Mode = SlaveResponseMode.Normal,
    int DelayMilliseconds = 0,
    byte ExceptionCode = SlaveDevice.ExceptionIllegalDataAddress,
    bool WriteProtect = false);
