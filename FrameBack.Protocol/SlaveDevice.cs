using System.Buffers.Binary;

namespace FrameBack.Protocol;

public sealed record SlaveCell(string Area, int Address, int Value);

public sealed record SlaveConfig(
    int UnitId = 1,
    int Coils = 100,
    int DiscreteInputs = 100,
    int HoldingRegisters = 100,
    int InputRegisters = 100,
    SlaveCell[]? InitialValues = null);

public sealed record SlaveSnapshot(
    int UnitId,
    int CoilsCount,
    int DiscreteInputsCount,
    int HoldingRegistersCount,
    int InputRegistersCount,
    bool[] Coils,
    bool[] DiscreteInputs,
    ushort[] HoldingRegisters,
    ushort[] InputRegisters);

public sealed record SlaveProcessResult(
    byte[]? ResponsePdu,
    bool DataChanged,
    byte? ExceptionCode = null)
{
    public bool IsException => ExceptionCode.HasValue;
}

/// <summary>
/// Thread-safe Modbus slave domain model supporting coils, discrete inputs,
/// holding registers, and input registers across one or more unit IDs.
/// </summary>
public sealed class SlaveDevice
{
    public const int DefaultAreaSize = 100;
    public const int MaxAreaSize = 65536;

    public const byte ExceptionIllegalFunction = 0x01;
    public const byte ExceptionIllegalDataAddress = 0x02;
    public const byte ExceptionIllegalDataValue = 0x03;

    private readonly object _gate = new();
    private readonly Dictionary<byte, SlaveUnit> _units = [];
    private byte _primaryUnitId;

    private sealed class SlaveUnit
    {
        public byte UnitId { get; }
        public bool[] Coils { get; }
        public bool[] DiscreteInputs { get; }
        public ushort[] HoldingRegisters { get; }
        public ushort[] InputRegisters { get; }
        public SlaveCell[] InitialValues { get; }

        public SlaveUnit(SlaveConfig config)
        {
            UnitId = (byte)config.UnitId;
            Coils = new bool[config.Coils];
            DiscreteInputs = new bool[config.DiscreteInputs];
            HoldingRegisters = new ushort[config.HoldingRegisters];
            InputRegisters = new ushort[config.InputRegisters];
            InitialValues = config.InitialValues is { Length: > 0 }
                ? [.. config.InitialValues]
                : [];
            ApplyInitialValues();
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
                ApplyCell(cell, ignoreOutOfRange: false);
        }

        public void ApplyCell(SlaveCell cell, bool ignoreOutOfRange)
        {
            switch (cell.Area)
            {
                case "coils":
                    if (cell.Address < 0 || cell.Address >= Coils.Length)
                    {
                        if (ignoreOutOfRange) return;
                        throw new ArgumentException($"线圈地址 {cell.Address} 超出范围（0 至 {Coils.Length - 1}）");
                    }
                    if (cell.Value is not (0 or 1))
                        throw new ArgumentException("线圈值必须为 0 或 1");
                    Coils[cell.Address] = cell.Value != 0;
                    break;
                case "discreteInputs":
                    if (cell.Address < 0 || cell.Address >= DiscreteInputs.Length)
                    {
                        if (ignoreOutOfRange) return;
                        throw new ArgumentException($"离散输入地址 {cell.Address} 超出范围（0 至 {DiscreteInputs.Length - 1}）");
                    }
                    if (cell.Value is not (0 or 1))
                        throw new ArgumentException("离散输入值必须为 0 或 1");
                    DiscreteInputs[cell.Address] = cell.Value != 0;
                    break;
                case "holdingRegisters":
                    if (cell.Address < 0 || cell.Address >= HoldingRegisters.Length)
                    {
                        if (ignoreOutOfRange) return;
                        throw new ArgumentException($"保持寄存器地址 {cell.Address} 超出范围（0 至 {HoldingRegisters.Length - 1}）");
                    }
                    if (cell.Value is < 0 or > 65535)
                        throw new ArgumentException("保持寄存器值范围为 0 至 65535");
                    HoldingRegisters[cell.Address] = (ushort)cell.Value;
                    break;
                case "inputRegisters":
                    if (cell.Address < 0 || cell.Address >= InputRegisters.Length)
                    {
                        if (ignoreOutOfRange) return;
                        throw new ArgumentException($"输入寄存器地址 {cell.Address} 超出范围（0 至 {InputRegisters.Length - 1}）");
                    }
                    if (cell.Value is < 0 or > 65535)
                        throw new ArgumentException("输入寄存器值范围为 0 至 65535");
                    InputRegisters[cell.Address] = (ushort)cell.Value;
                    break;
                default:
                    throw new ArgumentException("无效的数据区名称");
            }
        }

        public SlaveSnapshot ToSnapshot() => new(
            UnitId,
            Coils.Length,
            DiscreteInputs.Length,
            HoldingRegisters.Length,
            InputRegisters.Length,
            [.. Coils],
            [.. DiscreteInputs],
            [.. HoldingRegisters],
            [.. InputRegisters]);
    }

    public SlaveDevice(SlaveConfig? initial = null)
    {
        Configure(initial ?? new SlaveConfig());
    }

    private static void ValidateConfig(SlaveConfig config)
    {
        ArgumentNullException.ThrowIfNull(config);
        if (config.UnitId is < 0 or > 255)
            throw new ArgumentException("站号范围为 0 至 255");
        ValidateSize(config.Coils, "线圈");
        ValidateSize(config.DiscreteInputs, "离散输入");
        ValidateSize(config.HoldingRegisters, "保持寄存器");
        ValidateSize(config.InputRegisters, "输入寄存器");
    }

    private static void ValidateSize(int size, string label)
    {
        if (size is < 0 or > MaxAreaSize)
            throw new ArgumentException($"{label}数量范围为 0 至 {MaxAreaSize}");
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

    public SlaveSnapshot SetValues(SlaveCell[] edits, byte? unitId = null)
    {
        ArgumentNullException.ThrowIfNull(edits);
        if (edits.Length == 0)
            throw new ArgumentException("请提供至少一个数据修改项");
        lock (_gate)
        {
            var id = unitId ?? _primaryUnitId;
            if (!_units.TryGetValue(id, out var unit))
                throw new ArgumentException($"未配置站号 {id}");
            // Validate all edits before mutating so batch edits are atomic.
            foreach (var edit in edits)
                ValidateCell(unit, edit);
            foreach (var edit in edits)
                unit.ApplyCell(edit, ignoreOutOfRange: false);
            return unit.ToSnapshot();
        }
    }

    private static void ValidateCell(SlaveUnit unit, SlaveCell cell)
    {
        ArgumentNullException.ThrowIfNull(cell);
        switch (cell.Area)
        {
            case "coils":
                if (cell.Address < 0 || cell.Address >= unit.Coils.Length)
                    throw new ArgumentException($"线圈地址 {cell.Address} 超出范围（0 至 {unit.Coils.Length - 1}）");
                if (cell.Value is not (0 or 1))
                    throw new ArgumentException("线圈值必须为 0 或 1");
                break;
            case "discreteInputs":
                if (cell.Address < 0 || cell.Address >= unit.DiscreteInputs.Length)
                    throw new ArgumentException($"离散输入地址 {cell.Address} 超出范围（0 至 {unit.DiscreteInputs.Length - 1}）");
                if (cell.Value is not (0 or 1))
                    throw new ArgumentException("离散输入值必须为 0 或 1");
                break;
            case "holdingRegisters":
                if (cell.Address < 0 || cell.Address >= unit.HoldingRegisters.Length)
                    throw new ArgumentException($"保持寄存器地址 {cell.Address} 超出范围（0 至 {unit.HoldingRegisters.Length - 1}）");
                if (cell.Value is < 0 or > 65535)
                    throw new ArgumentException("保持寄存器值范围为 0 至 65535");
                break;
            case "inputRegisters":
                if (cell.Address < 0 || cell.Address >= unit.InputRegisters.Length)
                    throw new ArgumentException($"输入寄存器地址 {cell.Address} 超出范围（0 至 {unit.InputRegisters.Length - 1}）");
                if (cell.Value is < 0 or > 65535)
                    throw new ArgumentException("输入寄存器值范围为 0 至 65535");
                break;
            default:
                throw new ArgumentException("无效的数据区名称");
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
        return fn switch
        {
            0x01 => ReadBits(fn, unit.Coils, pdu),
            0x02 => ReadBits(fn, unit.DiscreteInputs, pdu),
            0x03 => ReadRegisters(fn, unit.HoldingRegisters, pdu),
            0x04 => ReadRegisters(fn, unit.InputRegisters, pdu),
            0x05 => WriteSingleCoil(unit.Coils, pdu),
            0x06 => WriteSingleRegister(unit.HoldingRegisters, pdu),
            0x0F => WriteMultipleCoils(unit.Coils, pdu),
            0x10 => WriteMultipleRegisters(unit.HoldingRegisters, pdu),
            _ => Exception(fn, ExceptionIllegalFunction)
        };
    }

    private static SlaveProcessResult ReadBits(byte fn, bool[] area, ReadOnlySpan<byte> pdu)
    {
        if (pdu.Length != 5)
            return Exception(fn, ExceptionIllegalDataValue);
        var address = BinaryPrimitives.ReadUInt16BigEndian(pdu[1..3]);
        var quantity = BinaryPrimitives.ReadUInt16BigEndian(pdu[3..5]);
        if (quantity is < 1 or > 2000)
            return Exception(fn, ExceptionIllegalDataValue);
        if (address + quantity > area.Length)
            return Exception(fn, ExceptionIllegalDataAddress);

        var byteCount = (quantity + 7) / 8;
        var response = new byte[2 + byteCount];
        response[0] = fn;
        response[1] = (byte)byteCount;
        for (var i = 0; i < quantity; i++)
        {
            if (area[address + i])
                response[2 + (i >> 3)] |= (byte)(1 << (i & 7));
        }
        return new(response, false);
    }

    private static SlaveProcessResult ReadRegisters(byte fn, ushort[] area, ReadOnlySpan<byte> pdu)
    {
        if (pdu.Length != 5)
            return Exception(fn, ExceptionIllegalDataValue);
        var address = BinaryPrimitives.ReadUInt16BigEndian(pdu[1..3]);
        var quantity = BinaryPrimitives.ReadUInt16BigEndian(pdu[3..5]);
        if (quantity is < 1 or > 125)
            return Exception(fn, ExceptionIllegalDataValue);
        if (address + quantity > area.Length)
            return Exception(fn, ExceptionIllegalDataAddress);

        var byteCount = quantity * 2;
        var response = new byte[2 + byteCount];
        response[0] = fn;
        response[1] = (byte)byteCount;
        for (var i = 0; i < quantity; i++)
            BinaryPrimitives.WriteUInt16BigEndian(response.AsSpan(2 + i * 2, 2), area[address + i]);
        return new(response, false);
    }

    private static SlaveProcessResult WriteSingleCoil(bool[] coils, ReadOnlySpan<byte> pdu)
    {
        if (pdu.Length != 5)
            return Exception(0x05, ExceptionIllegalDataValue);
        var address = BinaryPrimitives.ReadUInt16BigEndian(pdu[1..3]);
        var value = BinaryPrimitives.ReadUInt16BigEndian(pdu[3..5]);
        if (value is not (0x0000 or 0xFF00))
            return Exception(0x05, ExceptionIllegalDataValue);
        if (address >= coils.Length)
            return Exception(0x05, ExceptionIllegalDataAddress);

        coils[address] = value == 0xFF00;
        return new(pdu.ToArray(), true);
    }

    private static SlaveProcessResult WriteSingleRegister(ushort[] registers, ReadOnlySpan<byte> pdu)
    {
        if (pdu.Length != 5)
            return Exception(0x06, ExceptionIllegalDataValue);
        var address = BinaryPrimitives.ReadUInt16BigEndian(pdu[1..3]);
        var value = BinaryPrimitives.ReadUInt16BigEndian(pdu[3..5]);
        if (address >= registers.Length)
            return Exception(0x06, ExceptionIllegalDataAddress);

        registers[address] = value;
        return new(pdu.ToArray(), true);
    }

    private static SlaveProcessResult WriteMultipleCoils(bool[] coils, ReadOnlySpan<byte> pdu)
    {
        if (pdu.Length < 6)
            return Exception(0x0F, ExceptionIllegalDataValue);
        var address = BinaryPrimitives.ReadUInt16BigEndian(pdu[1..3]);
        var quantity = BinaryPrimitives.ReadUInt16BigEndian(pdu[3..5]);
        var byteCount = pdu[5];
        if (quantity is < 1 or > 1968 || byteCount != (quantity + 7) / 8 || pdu.Length != 6 + byteCount)
            return Exception(0x0F, ExceptionIllegalDataValue);
        if (address + quantity > coils.Length)
            return Exception(0x0F, ExceptionIllegalDataAddress);

        for (var i = 0; i < quantity; i++)
            coils[address + i] = (pdu[6 + (i >> 3)] & (1 << (i & 7))) != 0;

        var response = new byte[5];
        response[0] = 0x0F;
        BinaryPrimitives.WriteUInt16BigEndian(response.AsSpan(1, 2), address);
        BinaryPrimitives.WriteUInt16BigEndian(response.AsSpan(3, 2), quantity);
        return new(response, true);
    }

    private static SlaveProcessResult WriteMultipleRegisters(ushort[] registers, ReadOnlySpan<byte> pdu)
    {
        if (pdu.Length < 6)
            return Exception(0x10, ExceptionIllegalDataValue);
        var address = BinaryPrimitives.ReadUInt16BigEndian(pdu[1..3]);
        var quantity = BinaryPrimitives.ReadUInt16BigEndian(pdu[3..5]);
        var byteCount = pdu[5];
        if (quantity is < 1 or > 123 || byteCount != quantity * 2 || pdu.Length != 6 + byteCount)
            return Exception(0x10, ExceptionIllegalDataValue);
        if (address + quantity > registers.Length)
            return Exception(0x10, ExceptionIllegalDataAddress);

        for (var i = 0; i < quantity; i++)
            registers[address + i] = BinaryPrimitives.ReadUInt16BigEndian(pdu.Slice(6 + i * 2, 2));

        var response = new byte[5];
        response[0] = 0x10;
        BinaryPrimitives.WriteUInt16BigEndian(response.AsSpan(1, 2), address);
        BinaryPrimitives.WriteUInt16BigEndian(response.AsSpan(3, 2), quantity);
        return new(response, true);
    }

    private static SlaveProcessResult Exception(byte fn, byte code) =>
        new([(byte)(fn | 0x80), code], false, code);
}
