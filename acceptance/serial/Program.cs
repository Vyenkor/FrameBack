using System.Globalization;
using System.IO.Ports;
using System.Text;

namespace FrameBack.SerialAcceptance;

internal static class Program
{
    private static int Main(string[] args)
    {
        if (args.Length == 0 || args.Contains("--help", StringComparer.OrdinalIgnoreCase) || args.Contains("-h", StringComparer.OrdinalIgnoreCase))
        {
            PrintHelp();
            return 0;
        }
        if (args.Length == 1 && args[0] == "--self-test")
            return SelfTest();

        if (!TryOptions(args, out var options, out var error))
        {
            Console.Error.WriteLine(error);
            Console.Error.WriteLine("运行 --help 查看参数。程序不会扫描串口。");
            return 2;
        }

        try
        {
            return Run(options!);
        }
        catch (UnauthorizedAccessException exception)
        {
            Console.Error.WriteLine($"打开 {options!.Port} 失败：串口可能已被占用。{exception.Message}");
            return 3;
        }
        catch (Exception exception) when (exception is IOException or InvalidOperationException or ArgumentException)
        {
            Console.Error.WriteLine($"串口验收工具错误：{exception.Message}");
            return 4;
        }
    }

    private static int Run(Options options)
    {
        // Ask before opening the port. The operator's typing time must not
        // compete with FrameBack's three-second reply deadline.
        ushort first = 0, second = 0;
        if (options.Mode == RunMode.Reply &&
            !RtuPeer.TryReadRegisters(Console.In, Console.Out, out first, out second))
        {
            Console.Error.WriteLine("请输入 0 至 65535 的整数值。");
            return 2;
        }
        var logDirectory = Path.GetDirectoryName(Path.GetFullPath(options.LogPath));
        if (!string.IsNullOrEmpty(logDirectory))
            Directory.CreateDirectory(logDirectory);

        using var log = new StreamWriter(options.LogPath, append: true, new UTF8Encoding(false)) { AutoFlush = true };
        using var port = new SerialPort(options.Port, options.Baud, options.Parity, options.DataBits, options.StopBits)
        {
            ReadTimeout = 120,
            WriteTimeout = 1500,
            Handshake = Handshake.None
        };

        Console.CancelKeyPress += (_, eventArgs) =>
        {
            eventArgs.Cancel = true;
            _stop = true;
        };

        port.Open();
        WriteLog(log, $"{Stamp(DateTimeOffset.Now)} OPEN port={options.Port} baud={options.Baud} data={options.DataBits} parity={options.Parity} stop={options.StopBits} mode={options.Mode}");
        Console.WriteLine($"已打开 {options.Port}，日志保存在 {Path.GetFullPath(options.LogPath)}");

        if (options.Mode == RunMode.OccupyOnly)
        {
            Console.WriteLine("占用模式只保持串口打开，不读取和写入。按 Enter 关闭。");
            Console.ReadLine();
            WriteLog(log, "CLOSE occupy-only");
            return 0;
        }

        Console.WriteLine(options.Mode == RunMode.Silent
            ? "静默模式只记录收到的字节，不发送回复。按 Ctrl+C 停止。"
            : $"等待 8 字节读取请求，寄存器值为 {first} 和 {second}。按 Ctrl+C 停止。");
        var totals = new Totals();
        while (!_stop)
        {
            var batch = ReadUntilIdle(port);
            if (batch.Length == 0)
                continue;

            totals.Batches++;
            totals.RequestBytes += batch.Length;
            var timestamp = DateTimeOffset.Now;
            WriteLog(log, $"{Stamp(timestamp)} Peer RX length={batch.Length} hex={Format(batch)}");
            Console.WriteLine($"{Stamp(timestamp)} Peer RX {batch.Length} 字节：{Format(batch)}");

            var analysis = RtuPeer.Analyze(batch);
            if (analysis.ExtraBytes > 0)
            {
                totals.ExtraBytes += analysis.ExtraBytes;
                WriteLog(log, $"{Stamp(DateTimeOffset.Now)} CHECK extra-bytes={analysis.ExtraBytes} request-candidates={analysis.ValidRequests} action=no-reply");
                Console.WriteLine($"收到额外或不匹配数据 {analysis.ExtraBytes} 字节，本组不回复。");
                continue;
            }
            if (analysis.ValidRequests == 0)
            {
                WriteLog(log, $"{Stamp(DateTimeOffset.Now)} CHECK invalid-request action=no-reply");
                Console.WriteLine("报文与验收请求不一致，本组不回复。");
                continue;
            }

            totals.ValidRequests += analysis.ValidRequests;
            if (analysis.ValidRequests > 1)
            {
                totals.Repeats += analysis.ValidRequests - 1;
                WriteLog(log, $"{Stamp(DateTimeOffset.Now)} CHECK repeated-requests count={analysis.ValidRequests}");
                Console.WriteLine($"检测到同组重复请求：{analysis.ValidRequests} 次。");
            }

            if (options.Mode == RunMode.Silent)
            {
                WriteLog(log, $"{Stamp(DateTimeOffset.Now)} ACTION silent-no-reply");
                continue;
            }

            var response = RtuPeer.BuildResponse(first, second);
            for (var index = 0; index < analysis.ValidRequests; index++)
            {
                port.Write(response, 0, response.Length);
                totals.ResponseBytes += response.Length;
                var txTime = DateTimeOffset.Now;
                WriteLog(log, $"{Stamp(txTime)} Peer TX length={response.Length} hex={Format(response)} register1={first} register2={second} request-index={index + 1}/{analysis.ValidRequests}");
                Console.WriteLine($"{Stamp(txTime)} Peer TX {response.Length} 字节：{Format(response)}");
            }
        }

        WriteLog(log, $"{Stamp(DateTimeOffset.Now)} CLOSE batches={totals.Batches} request-bytes={totals.RequestBytes} valid-requests={totals.ValidRequests} repeats={totals.Repeats} extra-bytes={totals.ExtraBytes} response-bytes={totals.ResponseBytes}");
        return 0;
    }

    private static byte[] ReadUntilIdle(SerialPort port)
    {
        using var batch = new MemoryStream();
        var buffer = new byte[256];
        var sawData = false;
        while (!_stop)
        {
            try
            {
                var count = port.Read(buffer, 0, buffer.Length);
                if (count > 0)
                {
                    batch.Write(buffer, 0, count);
                    sawData = true;
                }
            }
            catch (TimeoutException)
            {
                if (sawData)
                    break;
            }
        }
        return batch.ToArray();
    }

    private static bool TryOptions(string[] args, out Options? options, out string error)
    {
        options = null;
        error = "";
        string? port = null;
        string? logPath = null;
        var baud = 9600;
        var dataBits = 8;
        var parity = Parity.None;
        var stopBits = StopBits.One;
        var mode = RunMode.Reply;
        var modeChosen = false;

        for (var index = 0; index < args.Length; index++)
        {
            string NeedValue()
            {
                if (++index >= args.Length)
                    throw new ArgumentException($"参数 {args[index - 1]} 缺少值。");
                return args[index];
            }

            try
            {
                switch (args[index])
                {
                    case "--port": port = NeedValue(); break;
                    case "--log": logPath = NeedValue(); break;
                    case "--baud":
                        if (!int.TryParse(NeedValue(), NumberStyles.None, CultureInfo.InvariantCulture, out baud) || baud < 1)
                            throw new ArgumentException("波特率需要是正整数。");
                        break;
                    case "--data-bits":
                        if (!int.TryParse(NeedValue(), NumberStyles.None, CultureInfo.InvariantCulture, out dataBits) || dataBits is < 5 or > 8)
                            throw new ArgumentException("数据位范围为 5 至 8。");
                        break;
                    case "--parity": parity = ParseParity(NeedValue()); break;
                    case "--stop-bits": stopBits = ParseStopBits(NeedValue()); break;
                    case "--silent":
                        if (modeChosen) throw new ArgumentException("--silent 与 --occupy-only 不能同时使用。");
                        mode = RunMode.Silent; modeChosen = true; break;
                    case "--occupy-only":
                        if (modeChosen) throw new ArgumentException("--silent 与 --occupy-only 不能同时使用。");
                        mode = RunMode.OccupyOnly; modeChosen = true; break;
                    default: throw new ArgumentException($"未知参数：{args[index]}");
                }
            }
            catch (ArgumentException exception)
            {
                error = exception.Message;
                return false;
            }
        }

        if (string.IsNullOrWhiteSpace(port))
        {
            error = "必须通过 --port 手动指定一个串口，例如 COM7。";
            return false;
        }
        if (string.IsNullOrWhiteSpace(logPath))
        {
            error = "必须通过 --log 指定验收日志文件。";
            return false;
        }
        options = new Options(port, logPath, baud, dataBits, parity, stopBits, mode);
        return true;
    }

    private static Parity ParseParity(string value) => value.ToLowerInvariant() switch
    {
        "none" => Parity.None,
        "even" => Parity.Even,
        "odd" => Parity.Odd,
        "mark" => Parity.Mark,
        "space" => Parity.Space,
        _ => throw new ArgumentException("校验位可用 none、even、odd、mark 或 space。")
    };

    private static StopBits ParseStopBits(string value) => value switch
    {
        "1" => StopBits.One,
        "1.5" => StopBits.OnePointFive,
        "2" => StopBits.Two,
        _ => throw new ArgumentException("停止位可用 1、1.5 或 2。")
    };

    private static int SelfTest()
    {
        var request = RtuPeer.ExpectedRequest;
        var analysis = RtuPeer.Analyze(request);
        var response = RtuPeer.BuildResponse(12, 1);
        var validCrc = RtuPeer.Crc16(response.AsSpan(0, 7));
        var passed = analysis.ValidRequests == 1 && analysis.ExtraBytes == 0 &&
            response.AsSpan(0, 7).SequenceEqual(new byte[] { 0x01, 0x03, 0x04, 0x00, 0x0C, 0x00, 0x01 }) &&
            response[7] == (byte)validCrc && response[8] == (byte)(validCrc >> 8);
        Console.WriteLine(passed ? "自检通过；未打开串口。" : "自检失败。未打开串口。");
        return passed ? 0 : 1;
    }

    private static void PrintHelp()
    {
        Console.WriteLine("FrameBack RTU 串口验收对端");
        Console.WriteLine("默认只显示帮助；未提供 --port 时不会打开或扫描串口。");
        Console.WriteLine("  dotnet run --project SerialPeer.csproj -- --self-test");
        Console.WriteLine("  dotnet run --project SerialPeer.csproj -- --port COM7 --log .\\rtu-acceptance.log");
        Console.WriteLine("  dotnet run --project SerialPeer.csproj -- --port COM7 --log .\\rtu-silent.log --silent");
        Console.WriteLine("  dotnet run --project SerialPeer.csproj -- --port COM7 --log .\\rtu-occupy.log --occupy-only");
        Console.WriteLine("选项：--baud 9600 --data-bits 8 --parity none --stop-bits 1");
        Console.WriteLine("先输入两个寄存器值。响应模式只接受 01 03 00 00 00 02 C4 0B。");
    }

    private static string Format(ReadOnlySpan<byte> bytes) => string.Join(' ', bytes.ToArray().Select(value => value.ToString("X2", CultureInfo.InvariantCulture)));
    private static string Stamp(DateTimeOffset time) => time.ToString("yyyy-MM-dd HH:mm:ss.fff zzz", CultureInfo.InvariantCulture);
    private static void WriteLog(TextWriter writer, string line) => writer.WriteLine(line);

    private static volatile bool _stop;
    private sealed record Options(string Port, string LogPath, int Baud, int DataBits, Parity Parity, StopBits StopBits, RunMode Mode);
    private enum RunMode { Reply, Silent, OccupyOnly }
    private sealed class Totals
    {
        public int Batches { get; set; }
        public int RequestBytes { get; set; }
        public int ValidRequests { get; set; }
        public int Repeats { get; set; }
        public int ExtraBytes { get; set; }
        public int ResponseBytes { get; set; }
    }
}
