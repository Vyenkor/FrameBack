using System.Buffers.Binary;

namespace FrameBack.Protocol;

public sealed record SlaveCell(string Area, int Address, int Value);

public sealed record SlaveConfig(
    int UnitId = 1,
    SlaveAreaWindows? Areas = null,
    SlaveCell[]? InitialValues = null,
    SlaveResponseSettings? Response = null);

public sealed record SlaveSnapshot(
    int UnitId,
    SlaveAreaWindows Areas,
    bool[] Coils,
    bool[] DiscreteInputs,
    ushort[] HoldingRegisters,
    ushort[] InputRegisters);

public sealed record SlaveProcessResult(
    byte[]? ResponsePdu,
    bool DataChanged,
    byte? ExceptionCode = null,
    SlaveResponseAction Action = SlaveResponseAction.Respond,
    int DelayMilliseconds = 0)
{
    public bool IsException => ExceptionCode.HasValue;
}

public sealed class SlaveDevice
{
    public const int MaxAreaSize = 65536;

    public const byte ExceptionIllegalFunction = 0x01;
    public const byte ExceptionIllegalDataAddress = 0x02;
    public const byte ExceptionIllegalDataValue = 0x03;
    public const byte ExceptionSlaveDeviceBusy = 0x06;

    private static readonly SlaveAreaWindow DefaultWindow = new();

    private readonly object _gate = new();
    private readonly Dictionary<byte, SlaveUnit> _units = [];
    private byte _primaryUnitId;

    private sealed class SlaveUnit
    {
        public byte UnitId { get; }
        public SlaveAreaWindows Windows { get; }
        public bool[] Coils { get; }
        public bool[] DiscreteInputs { get; }
        public ushort[] HoldingRegisters { get; }
        public ushort[] InputRegisters { get; }
        public SlaveCell[] InitialValues { get; private set; }
        public SlaveResponseSettings Response { get; private set; }

        public SlaveUnit(SlaveConfig config)
        {
            UnitId = (byte)config.UnitId;
            Windows = NormalizeAreas(config.Areas);
            Coils = new bool[Windows.Coils.Quantity];
            DiscreteInputs = new bool[Windows.DiscreteInputs.Quantity];
            HoldingRegisters = new ushort[Windows.HoldingRegisters.Quantity];
            InputRegisters = new ushort[Windows.InputRegisters.Quantity];
            InitialValues = config.InitialValues is { Length: > 0 }
                ? [.. config.InitialValues]
                : [];
            Response = config.Response ?? new SlaveResponseSettings();
            ApplyInitialValues();
        }

        public void UpdateResponse(SlaveResponseSettings? response)
        {
            Response = response ?? new SlaveResponseSettings();
        }

        public void Reset()
        {
            Array.Clear(Coils);
            Array.Clear(DiscreteInputs);
            Array.Clear(HoldingRegisters);
            Array.Clear(InputRegisters);
            ApplyInitialValues();
        }

        public void ApplyInitialValues()
        {
            foreach (var cell in InitialValues)
                ApplyCell(cell);
        }

        public void PersistInitialValue(SlaveCell cell)
        {
            var values = InitialValues.ToList();
            values.RemoveAll(item => item.Area == cell.Area && item.Address == cell.Address);
            if (cell.Value != 0) values.Add(cell);
            InitialValues = [.. values];
        }

        private (SlaveAreaWindow Window, string Label, bool Bit) CellMeta(string area) => area switch
        {
            "coils" => (Windows.Coils, "线圈", true),
            "discreteInputs" => (Windows.DiscreteInputs, "离散输入", true),
            "holdingRegisters" => (Windows.HoldingRegisters, "保持寄存器", false),
            "inputRegisters" => (Windows.InputRegisters, "输入寄存器", false),
            _ => throw new ArgumentException("无效的数据区名称")
        };

        public void ApplyCell(SlaveCell cell)
        {
            ValidateCell(cell);
            var window = CellMeta(cell.Area).Window;
            var offset = cell.Address - window.Start;
            switch (cell.Area)
            {
                case "coils": Coils[offset] = cell.Value != 0; break;
                case "discreteInputs": DiscreteInputs[offset] = cell.Value != 0; break;
                case "holdingRegisters": HoldingRegisters[offset] = (ushort)cell.Value; break;
                case "inputRegisters": InputRegisters[offset] = (ushort)cell.Value; break;
            }
        }

        public void ValidateCell(SlaveCell cell)
        {
            ArgumentNullException.ThrowIfNull(cell);
            var (window, label, bit) = CellMeta(cell.Area);
            if (cell.Address < window.Start || cell.Address >= window.Start + window.Quantity)
                throw new ArgumentException($"{label}地址 {cell.Address} 超出范围（{window.Start} 至 {window.Start + window.Quantity - 1}）");
            if (bit && cell.Value is not (0 or 1))
                throw new ArgumentException($"{label}值必须为 0 或 1");
            if (!bit && cell.Value is < 0 or > 65535)
                throw new ArgumentException($"{label}值范围为 0 至 65535");
        }

        public SlaveSnapshot ToSnapshot() => new(
            UnitId,
            Windows,
            [.. Coils],
            [.. DiscreteInputs],
            [.. HoldingRegisters],
            [.. InputRegisters]);
    }

    public SlaveDevice(SlaveConfig? initial = null)
    {
        Configure(initial ?? new SlaveConfig());
    }

    private static SlaveAreaWindows NormalizeAreas(SlaveAreaWindows? areas) => new(
        areas?.Coils ?? DefaultWindow,
        areas?.DiscreteInputs ?? DefaultWindow,
        areas?.HoldingRegisters ?? DefaultWindow,
        areas?.InputRegisters ?? DefaultWindow);

    private static void ValidateConfig(SlaveConfig config)
    {
        ArgumentNullException.ThrowIfNull(config);
        if (config.UnitId is < 0 or > 255)
            throw new ArgumentException("站号范围为 0 至 255");
        var areas = NormalizeAreas(config.Areas);
        ValidateWindow(areas.Coils, "线圈");
        ValidateWindow(areas.DiscreteInputs, "离散输入");
        ValidateWindow(areas.HoldingRegisters, "保持寄存器");
        ValidateWindow(areas.InputRegisters, "输入寄存器");
        ValidateResponse(config.Response);
    }

    private static void ValidateWindow(SlaveAreaWindow window, string label)
    {
        ArgumentNullException.ThrowIfNull(window);
        if (window.Start is < 0 or > 65535)
            throw new ArgumentException($"{label}起始地址范围为 0 至 65535");
        if (window.Quantity is < 1 or > MaxAreaSize)
            throw new ArgumentException($"{label}数量范围为 1 至 {MaxAreaSize}");
        if (window.Start + window.Quantity > MaxAreaSize)
            throw new ArgumentException($"{label}起始地址加数量不能超过 {MaxAreaSize}");
    }

    private static void ValidateResponse(SlaveResponseSettings? response)
    {
        if (response is null) return;
        if (!Enum.IsDefined(response.Mode))
            throw new ArgumentException("无效的响应故障模式");
        if (response.DelayMilliseconds is < 0 or > 10000)
            throw new ArgumentException("延迟回复范围为 0 至 10000 毫秒");
    }

    public SlaveSnapshot Configure(SlaveConfig config)
    {
        ValidateConfig(config);
        var unit = new SlaveUnit(config);
        lock (_gate)
        {
            _units.Clear();
            _units[unit.UnitId] = unit;
            _primaryUnitId = unit.UnitId;
            return unit.ToSnapshot();
        }
    }

    public SlaveSnapshot ConfigureResponse(SlaveConfig config)
    {
        ValidateConfig(config);
        lock (_gate)
        {
            var windows = NormalizeAreas(config.Areas);
            if (_units.TryGetValue((byte)config.UnitId, out var existing) && existing.Windows == windows)
            {
                existing.UpdateResponse(config.Response);
                return existing.ToSnapshot();
            }

            var unit = new SlaveUnit(config);
            _units.Clear();
            _units[unit.UnitId] = unit;
            _primaryUnitId = unit.UnitId;
            return unit.ToSnapshot();
        }
    }

    public SlaveSnapshot AddOrUpdateUnit(SlaveConfig config)
    {
        ValidateConfig(config);
        var unit = new SlaveUnit(config);
        lock (_gate)
        {
            _units[unit.UnitId] = unit;
            if (_units.Count == 1) _primaryUnitId = unit.UnitId;
            return unit.ToSnapshot();
        }
    }

    public SlaveSnapshot Snapshot(byte? unitId = null)
    {
        lock (_gate)
        {
            var id = unitId ?? _primaryUnitId;
            if (!_units.TryGetValue(id, out var unit))
                throw new ArgumentException($"未配置站号 {id}");
            return unit.ToSnapshot();
        }
    }

    public SlaveSnapshot Reset(byte? unitId = null)
    {
        lock (_gate)
        {
            var id = unitId ?? _primaryUnitId;
            if (!_units.TryGetValue(id, out var unit))
                throw new ArgumentException($"未配置站号 {id}");
            unit.Reset();
            return unit.ToSnapshot();
        }
    }

    public SlaveSnapshot SetValues(SlaveCell[] edits, byte? unitId = null, bool persistInitial = false)
    {
        ArgumentNullException.ThrowIfNull(edits);
        if (edits.Length == 0)
            throw new ArgumentException("请提供至少一个数据修改项");
        lock (_gate)
        {
            var id = unitId ?? _primaryUnitId;
            if (!_units.TryGetValue(id, out var unit))
                throw new ArgumentException($"未配置站号 {id}");
            foreach (var edit in edits)
                unit.ValidateCell(edit);
            foreach (var edit in edits)
                unit.ApplyCell(edit);
            if (persistInitial)
                foreach (var edit in edits)
                    unit.PersistInitialValue(edit);
            return unit.ToSnapshot();
        }
    }

    public SlaveProcessResult ProcessPdu(byte unitId, ReadOnlySpan<byte> pdu, bool isTcp)
    {
        if (pdu.IsEmpty)
            return new(null, false);

        lock (_gate)
        {
            if (!isTcp)
            {
                // Modbus RTU: station 0 is broadcast (writes apply silently, reads ignored).
                if (unitId == 0)
                {
                    var fn = pdu[0];
                    if (fn is not (0x05 or 0x06 or 0x0F or 0x10))
                        return new(null, false);
                    var anyChanged = false;
                    foreach (var target in _units.Values)
                    {
                        var res = ExecutePdu(target, pdu);
                        anyChanged |= res.DataChanged;
                    }
                    return new(null, anyChanged);
                }
                if (unitId > 247 || !_units.TryGetValue(unitId, out var rtuUnit))
                    return new(null, false);
                return ExecutePdu(rtuUnit, pdu);
            }

            if (!_units.TryGetValue(unitId, out var tcpUnit))
                return new(null, false);
            return ExecutePdu(tcpUnit, pdu);
        }
    }

    private static SlaveProcessResult ExecutePdu(SlaveUnit unit, ReadOnlySpan<byte> pdu)
    {
        var fn = pdu[0];
        var response = unit.Response;
        SlaveProcessResult result;
        if (response.Mode == SlaveResponseMode.Busy)
        {
            result = Exception(fn, ExceptionSlaveDeviceBusy);
        }
        else
        {
            result = fn switch
            {
                0x01 => ReadBits(fn, unit.Coils, unit.Windows.Coils, pdu),
                0x02 => ReadBits(fn, unit.DiscreteInputs, unit.Windows.DiscreteInputs, pdu),
                0x03 => ReadRegisters(fn, unit.HoldingRegisters, unit.Windows.HoldingRegisters, pdu),
                0x04 => ReadRegisters(fn, unit.InputRegisters, unit.Windows.InputRegisters, pdu),
                0x05 => WriteSingleCoil(unit.Coils, unit.Windows.Coils, pdu),
                0x06 => WriteSingleRegister(unit.HoldingRegisters, unit.Windows.HoldingRegisters, pdu),
                0x0F => WriteMultipleCoils(unit.Coils, unit.Windows.Coils, pdu),
                0x10 => WriteMultipleRegisters(unit.HoldingRegisters, unit.Windows.HoldingRegisters, pdu),
                _ => Exception(fn, ExceptionIllegalFunction)
            };
        }

        if (response.Mode == SlaveResponseMode.Silent && result.ResponsePdu is not null)
            return result with { ResponsePdu = null, Action = SlaveResponseAction.Suppress };
        if (response.Mode == SlaveResponseMode.Delay && result.ResponsePdu is not null && response.DelayMilliseconds > 0)
            return result with { Action = SlaveResponseAction.Delay, DelayMilliseconds = response.DelayMilliseconds };
        return result;
    }

    private static bool WindowContains(SlaveAreaWindow window, int address, int quantity) =>
        address >= window.Start && address - window.Start + quantity <= window.Quantity;

    private static SlaveProcessResult ReadBits(byte fn, bool[] area, SlaveAreaWindow window, ReadOnlySpan<byte> pdu)
    {
        if (pdu.Length != 5)
            return Exception(fn, ExceptionIllegalDataValue);
        var address = BinaryPrimitives.ReadUInt16BigEndian(pdu[1..3]);
        var quantity = BinaryPrimitives.ReadUInt16BigEndian(pdu[3..5]);
        if (quantity is < 1 or > 2000)
            return Exception(fn, ExceptionIllegalDataValue);
        if (!WindowContains(window, address, quantity))
            return Exception(fn, ExceptionIllegalDataAddress);

        var offset = address - window.Start;
        var byteCount = (quantity + 7) / 8;
        var response = new byte[2 + byteCount];
        response[0] = fn;
        response[1] = (byte)byteCount;
        for (var i = 0; i < quantity; i++)
        {
            if (area[offset + i])
                response[2 + (i >> 3)] |= (byte)(1 << (i & 7));
        }
        return new(response, false);
    }

    private static SlaveProcessResult ReadRegisters(byte fn, ushort[] area, SlaveAreaWindow window, ReadOnlySpan<byte> pdu)
    {
        if (pdu.Length != 5)
            return Exception(fn, ExceptionIllegalDataValue);
        var address = BinaryPrimitives.ReadUInt16BigEndian(pdu[1..3]);
        var quantity = BinaryPrimitives.ReadUInt16BigEndian(pdu[3..5]);
        if (quantity is < 1 or > 125)
            return Exception(fn, ExceptionIllegalDataValue);
        if (!WindowContains(window, address, quantity))
            return Exception(fn, ExceptionIllegalDataAddress);

        var offset = address - window.Start;
        var byteCount = quantity * 2;
        var response = new byte[2 + byteCount];
        response[0] = fn;
        response[1] = (byte)byteCount;
        for (var i = 0; i < quantity; i++)
            BinaryPrimitives.WriteUInt16BigEndian(response.AsSpan(2 + i * 2, 2), area[offset + i]);
        return new(response, false);
    }

    private static SlaveProcessResult WriteSingleCoil(bool[] coils, SlaveAreaWindow window, ReadOnlySpan<byte> pdu)
    {
        if (pdu.Length != 5)
            return Exception(0x05, ExceptionIllegalDataValue);
        var address = BinaryPrimitives.ReadUInt16BigEndian(pdu[1..3]);
        var value = BinaryPrimitives.ReadUInt16BigEndian(pdu[3..5]);
        if (value is not (0x0000 or 0xFF00))
            return Exception(0x05, ExceptionIllegalDataValue);
        if (!WindowContains(window, address, 1))
            return Exception(0x05, ExceptionIllegalDataAddress);

        coils[address - window.Start] = value == 0xFF00;
        return new(pdu.ToArray(), true);
    }

    private static SlaveProcessResult WriteSingleRegister(ushort[] registers, SlaveAreaWindow window, ReadOnlySpan<byte> pdu)
    {
        if (pdu.Length != 5)
            return Exception(0x06, ExceptionIllegalDataValue);
        var address = BinaryPrimitives.ReadUInt16BigEndian(pdu[1..3]);
        var value = BinaryPrimitives.ReadUInt16BigEndian(pdu[3..5]);
        if (!WindowContains(window, address, 1))
            return Exception(0x06, ExceptionIllegalDataAddress);

        registers[address - window.Start] = value;
        return new(pdu.ToArray(), true);
    }

    private static SlaveProcessResult WriteMultipleCoils(bool[] coils, SlaveAreaWindow window, ReadOnlySpan<byte> pdu)
    {
        if (pdu.Length < 6)
            return Exception(0x0F, ExceptionIllegalDataValue);
        var address = BinaryPrimitives.ReadUInt16BigEndian(pdu[1..3]);
        var quantity = BinaryPrimitives.ReadUInt16BigEndian(pdu[3..5]);
        var byteCount = pdu[5];
        if (quantity is < 1 or > 1968 || byteCount != (quantity + 7) / 8 || pdu.Length != 6 + byteCount)
            return Exception(0x0F, ExceptionIllegalDataValue);
        if (!WindowContains(window, address, quantity))
            return Exception(0x0F, ExceptionIllegalDataAddress);

        var offset = address - window.Start;
        for (var i = 0; i < quantity; i++)
            coils[offset + i] = (pdu[6 + (i >> 3)] & (1 << (i & 7))) != 0;

        var response = new byte[5];
        response[0] = 0x0F;
        BinaryPrimitives.WriteUInt16BigEndian(response.AsSpan(1, 2), address);
        BinaryPrimitives.WriteUInt16BigEndian(response.AsSpan(3, 2), quantity);
        return new(response, true);
    }

    private static SlaveProcessResult WriteMultipleRegisters(ushort[] registers, SlaveAreaWindow window, ReadOnlySpan<byte> pdu)
    {
        if (pdu.Length < 6)
            return Exception(0x10, ExceptionIllegalDataValue);
        var address = BinaryPrimitives.ReadUInt16BigEndian(pdu[1..3]);
        var quantity = BinaryPrimitives.ReadUInt16BigEndian(pdu[3..5]);
        var byteCount = pdu[5];
        if (quantity is < 1 or > 123 || byteCount != quantity * 2 || pdu.Length != 6 + byteCount)
            return Exception(0x10, ExceptionIllegalDataValue);
        if (!WindowContains(window, address, quantity))
            return Exception(0x10, ExceptionIllegalDataAddress);

        var offset = address - window.Start;
        for (var i = 0; i < quantity; i++)
            registers[offset + i] = BinaryPrimitives.ReadUInt16BigEndian(pdu.Slice(6 + i * 2, 2));

        var response = new byte[5];
        response[0] = 0x10;
        BinaryPrimitives.WriteUInt16BigEndian(response.AsSpan(1, 2), address);
        BinaryPrimitives.WriteUInt16BigEndian(response.AsSpan(3, 2), quantity);
        return new(response, true);
    }

    private static SlaveProcessResult Exception(byte fn, byte code) =>
        new([(byte)(fn | 0x80), code], false, code);
}
