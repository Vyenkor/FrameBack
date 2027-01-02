using System.Text.Json;
using System.Text.Json.Serialization;
using FrameBack.Protocol;
using FrameBack.Transport;

namespace FrameBack.Bridge;

// Only this document can exchange commands with the native process.
public static class Origin
{
    public const string Host = "frameback.local";
    public const string Page = "https://" + Host + "/index.html";
    public static bool Trusted(string? uri) => uri == Page;
}

internal sealed record Command(
    long Id, string Action, string Session = "", string? Protocol = null,
    string? Kind = null, string? Text = null, FrameFields? Fields = null,
    Endpoint? Endpoint = null, long Version = 0, long Generation = 0,
    bool? Dtr = null, bool? Rts = null, string? Target = null, string[]? TargetIds = null,
    SlaveConfig? Slave = null, SlaveCell[]? Edits = null, bool PersistInitial = false);

internal static class Message
{
    private static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        RespectNullableAnnotations = true,
        RespectRequiredConstructorParameters = true,
        AllowDuplicateProperties = false,
        MaxDepth = 8
    };

    internal static Command? Read(string json) => JsonSerializer.Deserialize<Command>(json, Options);

    internal static string Response(Command command, object? data = null, string? error = null)
        => JsonSerializer.Serialize(new { type = "result", command.Id, command.Session, data, error }, Options);

    internal static string Event(string session, long generation, LinkEvent data)
        => JsonSerializer.Serialize(new { type = "event", session, generation, data }, Options);

    internal static string Terminal(string session, TerminalEvent data)
        => JsonSerializer.Serialize(new { type = "terminal", session, data }, Options);

    internal static string Slave(string session, SlaveSnapshot data)
        => JsonSerializer.Serialize(new { type = "slave", session, data }, Options);
}
