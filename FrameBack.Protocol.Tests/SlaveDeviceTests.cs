using Xunit;

namespace FrameBack.Protocol.Tests;

public sealed class SlaveDeviceTests
{
    private static SlaveDevice CreateSample() => new(new SlaveConfig(
        UnitId: 1,
        Coils: 16,
        DiscreteInputs: 16,
        HoldingRegisters: 16,
        InputRegisters: 16,
        InitialValues:
        [
            new("coils", 0, 1),
            new("coils", 2, 1),
            new("coils", 9, 1),
            new("discreteInputs", 1, 1),
            new("discreteInputs", 3, 1),
            new("holdingRegisters", 0, 0x000C),
            new("holdingRegisters", 1, 0x0001),
            new("inputRegisters", 0, 0x1234),
            new("inputRegisters", 1, 0xABCD),
        ]));

    [Fact]
    public void ReadsCoilsAndDiscreteInputsWithLsbFirstBitPacking()
    {
        var slave = CreateSample();

        var fc01 = slave.ProcessPdu(1, [0x01, 0x00, 0x00, 0x00, 0x0A], isTcp: true);
        Assert.False(fc01.IsException);
        Assert.False(fc01.DataChanged);
        // Bits 0, 2 set -> 0b0000_0101 = 0x05; bit 9 (index 1 of byte 1) set -> 0x02
        Assert.Equal(new byte[] { 0x01, 0x02, 0x05, 0x02 }, fc01.ResponsePdu);

        var fc02 = slave.ProcessPdu(1, [0x02, 0x00, 0x00, 0x00, 0x04], isTcp: false);
        Assert.False(fc02.IsException);
        Assert.Equal(new byte[] { 0x02, 0x01, 0x0A }, fc02.ResponsePdu);
    }

    [Fact]
    public void ReadsHoldingAndInputRegistersInBigEndian()
    {
        var slave = CreateSample();

        var fc03 = slave.ProcessPdu(1, [0x03, 0x00, 0x00, 0x00, 0x02], isTcp: true);
        Assert.False(fc03.IsException);
        Assert.Equal(new byte[] { 0x03, 0x04, 0x00, 0x0C, 0x00, 0x01 }, fc03.ResponsePdu);

        var fc04 = slave.ProcessPdu(1, [0x04, 0x00, 0x00, 0x00, 0x02], isTcp: false);
        Assert.False(fc04.IsException);
        Assert.Equal(new byte[] { 0x04, 0x04, 0x12, 0x34, 0xAB, 0xCD }, fc04.ResponsePdu);
    }

    [Fact]
    public void WriteSingleCoilAndRegisterThenReadBack()
    {
        var slave = CreateSample();

        var fc05On = slave.ProcessPdu(1, [0x05, 0x00, 0x04, 0xFF, 0x00], isTcp: true);
        Assert.True(fc05On.DataChanged);
        Assert.Equal(new byte[] { 0x05, 0x00, 0x04, 0xFF, 0x00 }, fc05On.ResponsePdu);

        var fc05Off = slave.ProcessPdu(1, [0x05, 0x00, 0x00, 0x00, 0x00], isTcp: true);
        Assert.True(fc05Off.DataChanged);
        Assert.Equal(new byte[] { 0x05, 0x00, 0x00, 0x00, 0x00 }, fc05Off.ResponsePdu);

        var readCoils = slave.ProcessPdu(1, [0x01, 0x00, 0x00, 0x00, 0x05], isTcp: true);
        // Bit 0 cleared, bit 2 kept, bit 4 set -> 0b0001_0100 = 0x14
        Assert.Equal(new byte[] { 0x01, 0x01, 0x14 }, readCoils.ResponsePdu);

        var fc06 = slave.ProcessPdu(1, [0x06, 0x00, 0x03, 0x45, 0x67], isTcp: false);
        Assert.True(fc06.DataChanged);
        Assert.Equal(new byte[] { 0x06, 0x00, 0x03, 0x45, 0x67 }, fc06.ResponsePdu);

        var readReg = slave.ProcessPdu(1, [0x03, 0x00, 0x03, 0x00, 0x01], isTcp: false);
        Assert.Equal(new byte[] { 0x03, 0x02, 0x45, 0x67 }, readReg.ResponsePdu);
    }

    [Fact]
    public void WriteMultipleCoilsAndRegistersThenReadBack()
    {
        var slave = CreateSample();

        // Write 10 coils starting at address 2: bits = 0b10_1100_1011 -> byte0 = 0xCB, byte1 = 0x02
        var fc0F = slave.ProcessPdu(1, [0x0F, 0x00, 0x02, 0x00, 0x0A, 0x02, 0xCB, 0x02], isTcp: true);
        Assert.True(fc0F.DataChanged);
        Assert.Equal(new byte[] { 0x0F, 0x00, 0x02, 0x00, 0x0A }, fc0F.ResponsePdu);

        var readCoils = slave.ProcessPdu(1, [0x01, 0x00, 0x02, 0x00, 0x0A], isTcp: true);
        Assert.Equal(new byte[] { 0x01, 0x02, 0xCB, 0x02 }, readCoils.ResponsePdu);

        // Write 3 registers starting at address 4: 100, 200, 65535
        var fc10 = slave.ProcessPdu(1, [0x10, 0x00, 0x04, 0x00, 0x03, 0x06, 0x00, 0x64, 0x00, 0xC8, 0xFF, 0xFF], isTcp: false);
        Assert.True(fc10.DataChanged);
        Assert.Equal(new byte[] { 0x10, 0x00, 0x04, 0x00, 0x03 }, fc10.ResponsePdu);

        var readRegs = slave.ProcessPdu(1, [0x03, 0x00, 0x04, 0x00, 0x03], isTcp: false);
        Assert.Equal(new byte[] { 0x03, 0x06, 0x00, 0x64, 0x00, 0xC8, 0xFF, 0xFF }, readRegs.ResponsePdu);
    }

    [Fact]
    public void ReturnsStandardExceptionCodesForIllegalFunctionAddressAndValue()
    {
        var slave = CreateSample();

        // Illegal function -> 01
        var illegalFn = slave.ProcessPdu(1, [0x07, 0x00, 0x00, 0x00, 0x01], isTcp: true);
        Assert.True(illegalFn.IsException);
        Assert.Equal((byte)0x01, illegalFn.ExceptionCode);
        Assert.Equal(new byte[] { 0x87, 0x01 }, illegalFn.ResponsePdu);

        // Out-of-range address -> 02
        var badAddrRead = slave.ProcessPdu(1, [0x03, 0x00, 0x0F, 0x00, 0x02], isTcp: true);
        Assert.Equal((byte)0x02, badAddrRead.ExceptionCode);
        Assert.Equal(new byte[] { 0x83, 0x02 }, badAddrRead.ResponsePdu);

        var badAddrWrite = slave.ProcessPdu(1, [0x06, 0x00, 0x10, 0x00, 0x01], isTcp: false);
        Assert.Equal((byte)0x02, badAddrWrite.ExceptionCode);
        Assert.Equal(new byte[] { 0x86, 0x02 }, badAddrWrite.ResponsePdu);

        // Illegal data value -> 03
        var badCoilVal = slave.ProcessPdu(1, [0x05, 0x00, 0x00, 0x00, 0x01], isTcp: true);
        Assert.Equal((byte)0x03, badCoilVal.ExceptionCode);
        Assert.Equal(new byte[] { 0x85, 0x03 }, badCoilVal.ResponsePdu);

        var badQty = slave.ProcessPdu(1, [0x03, 0x00, 0x00, 0x00, 0x00], isTcp: true);
        Assert.Equal((byte)0x03, badQty.ExceptionCode);

        var badByteCount = slave.ProcessPdu(1, [0x10, 0x00, 0x00, 0x00, 0x02, 0x02, 0x00, 0x01], isTcp: true);
        Assert.Equal((byte)0x03, badByteCount.ExceptionCode);
    }

    [Fact]
    public void HandlesStationMismatchAndRtuBroadcastAccordingToModbusRules()
    {
        var slave = CreateSample();

        // Wrong station in TCP and RTU -> silent (null response)
        Assert.Null(slave.ProcessPdu(2, [0x03, 0x00, 0x00, 0x00, 0x01], isTcp: true).ResponsePdu);
        Assert.Null(slave.ProcessPdu(2, [0x03, 0x00, 0x00, 0x00, 0x01], isTcp: false).ResponsePdu);
        Assert.Null(slave.ProcessPdu(248, [0x03, 0x00, 0x00, 0x00, 0x01], isTcp: false).ResponsePdu);

        // RTU broadcast write (station 0) -> applies silently without response
        var bcastWrite = slave.ProcessPdu(0, [0x06, 0x00, 0x02, 0x00, 0x7B], isTcp: false);
        Assert.Null(bcastWrite.ResponsePdu);
        Assert.True(bcastWrite.DataChanged);
        Assert.Equal((ushort)0x007B, slave.Snapshot().HoldingRegisters[2]);

        // RTU broadcast read -> ignored silently
        var bcastRead = slave.ProcessPdu(0, [0x03, 0x00, 0x00, 0x00, 0x01], isTcp: false);
        Assert.Null(bcastRead.ResponsePdu);
        Assert.False(bcastRead.DataChanged);
    }

    [Fact]
    public void SupportsLiveEditingAtomicValidationResetAndMultiUnitExtension()
    {
        var slave = CreateSample();

        // Live edit is immediately visible to next master read
        var snap = slave.SetValues([new("holdingRegisters", 0, 999), new("inputRegisters", 2, 42)]);
        Assert.Equal((ushort)999, snap.HoldingRegisters[0]);
        Assert.Equal((ushort)42, snap.InputRegisters[2]);

        var read = slave.ProcessPdu(1, [0x03, 0x00, 0x00, 0x00, 0x01], isTcp: true);
        Assert.Equal(new byte[] { 0x03, 0x02, 0x03, 0xE7 }, read.ResponsePdu);

        // Atomic validation: failed second edit leaves first unchanged
        Assert.Throws<ArgumentException>(() => slave.SetValues([
            new("holdingRegisters", 0, 555),
            new("holdingRegisters", 99, 1)
        ]));
        Assert.Equal((ushort)999, slave.Snapshot().HoldingRegisters[0]);

        // Reset restores initial values
        var reset = slave.Reset();
        Assert.Equal((ushort)0x000C, reset.HoldingRegisters[0]);
        Assert.Equal((ushort)0, reset.InputRegisters[2]);

        // Multi-unit internal extensibility
        slave.AddOrUpdateUnit(new SlaveConfig(UnitId: 5, HoldingRegisters: 4, InitialValues: [new("holdingRegisters", 0, 77)]));
        var u5 = slave.ProcessPdu(5, [0x03, 0x00, 0x00, 0x00, 0x01], isTcp: true);
        Assert.Equal(new byte[] { 0x03, 0x02, 0x00, 0x4D }, u5.ResponsePdu);
    }
}

public sealed class SlavePolicyTests
{
    private sealed class Clock(long start = 1_000_000)
    {
        public long Now = start;
        public DateTimeOffset UtcNow() => DateTimeOffset.FromUnixTimeMilliseconds(Now);
    }

    [Fact]
    public void IncrementWrapsDeterministicallyOnlyWhenRuleIsDue()
    {
        var clock = new Clock();
        var slave = new SlaveDevice(new SlaveConfig(
            UnitId: 1,
            HoldingRegisters: 4,
            InitialValues: [new("holdingRegisters", 1, 9)],
            DataRules: [new(SlaveDataArea.HoldingRegisters, 1, 2, SlaveDataRuleKind.Increment, 100, Step: 2, MinValue: 5, MaxValue: 10)]), clock.UtcNow);

        var before = slave.ProcessPdu(1, [0x03, 0x00, 0x01, 0x00, 0x02], isTcp: true);
        Assert.Equal(new byte[] { 0x03, 0x04, 0x00, 0x09, 0x00, 0x00 }, before.ResponsePdu);
        clock.Now += 99;
        slave.ProcessPdu(1, [0x03, 0x00, 0x01, 0x00, 0x01], isTcp: true);
        clock.Now += 1;
        var due = slave.ProcessPdu(1, [0x03, 0x00, 0x01, 0x00, 0x02], isTcp: true);
        Assert.Equal(new byte[] { 0x03, 0x04, 0x00, 0x05, 0x00, 0x07 }, due.ResponsePdu);
        clock.Now += 200;
        var wrapped = slave.ProcessPdu(1, [0x03, 0x00, 0x01, 0x00, 0x01], isTcp: true);
        Assert.Equal(new byte[] { 0x03, 0x02, 0x00, 0x09 }, wrapped.ResponsePdu);
    }

    [Fact]
    public void RandomRegisterRuleIsSeededAndValidatedWithinBounds()
    {
        var clock = new Clock();
        var slave = new SlaveDevice(new SlaveConfig(
            UnitId: 1,
            HoldingRegisters: 2,
            DataRules: [new(SlaveDataArea.HoldingRegisters, 0, 0, SlaveDataRuleKind.Random, 50, MinValue: 20, MaxValue: 25, Seed: 42)]), clock.UtcNow);
        clock.Now += 50;
        var first = slave.ProcessPdu(1, [0x03, 0x00, 0x00, 0x00, 0x01], isTcp: true);
        var value = first.ResponsePdu![2] * 256 + first.ResponsePdu[3];
        Assert.InRange(value, 20, 25);

        var twin = new SlaveDevice(new SlaveConfig(
            UnitId: 1,
            HoldingRegisters: 2,
            DataRules: [new(SlaveDataArea.HoldingRegisters, 0, 0, SlaveDataRuleKind.Random, 50, MinValue: 20, MaxValue: 25, Seed: 42)]), clock.UtcNow);
        clock.Now += 50;
        var repeated = twin.ProcessPdu(1, [0x03, 0x00, 0x00, 0x00, 0x01], isTcp: true);
        Assert.Equal(first.ResponsePdu, repeated.ResponsePdu);
    }

    [Fact]
    public void ToggleRuleFlipsBitLazilyAndSurvivesRtuBroadcastSemantics()
    {
        var clock = new Clock();
        var slave = new SlaveDevice(new SlaveConfig(
            UnitId: 2,
            Coils: 4,
            DataRules: [new(SlaveDataArea.Coils, 0, 1, SlaveDataRuleKind.Toggle, 100)]), clock.UtcNow);
        clock.Now += 100;
        var read = slave.ProcessPdu(2, [0x01, 0x00, 0x00, 0x00, 0x02], isTcp: false);
        Assert.Equal(new byte[] { 0x01, 0x01, 0x03 }, read.ResponsePdu);

        var broadcast = slave.ProcessPdu(0, [0x05, 0x00, 0x00, 0x00, 0x00], isTcp: false);
        Assert.True(broadcast.DataChanged);
        Assert.Null(broadcast.ResponsePdu);
    }

    [Fact]
    public void ResponsePolicySupportsSilentDelayFixedExceptionAndWriteProtect()
    {
        var silent = new SlaveDevice(new SlaveConfig(UnitId: 1, Response: new SlaveResponsePolicy(Mode: SlaveResponseMode.Silent)));
        var silentResult = silent.ProcessPdu(1, [0x03, 0x00, 0x00, 0x00, 0x01], isTcp: true);
        Assert.Null(silentResult.ResponsePdu);
        Assert.Equal(SlaveResponseAction.Suppress, silentResult.Action);

        var delayed = new SlaveDevice(new SlaveConfig(UnitId: 1, Response: new SlaveResponsePolicy(Mode: SlaveResponseMode.Delay, DelayMilliseconds: 250)));
        var delayResult = delayed.ProcessPdu(1, [0x03, 0x00, 0x00, 0x00, 0x01], isTcp: true);
        Assert.Equal(SlaveResponseAction.Delay, delayResult.Action);
        Assert.Equal(250, delayResult.DelayMilliseconds);
        Assert.NotNull(delayResult.ResponsePdu);

        var faulty = new SlaveDevice(new SlaveConfig(UnitId: 1, Response: new SlaveResponsePolicy(Mode: SlaveResponseMode.Exception, ExceptionCode: 0x04)));
        var faultResult = faulty.ProcessPdu(1, [0x03, 0x00, 0x00, 0x00, 0x01], isTcp: true);
        Assert.Equal(new byte[] { 0x83, 0x04 }, faultResult.ResponsePdu);

        var protect = new SlaveDevice(new SlaveConfig(UnitId: 1, HoldingRegisters: 2, Response: new SlaveResponsePolicy(WriteProtect: true)));
        var write = protect.ProcessPdu(1, [0x06, 0x00, 0x00, 0x12, 0x34], isTcp: true);
        Assert.True(write.IsException);
        Assert.Equal((byte)0x02, write.ExceptionCode);
        Assert.False(write.DataChanged);
        var readBack = protect.ProcessPdu(1, [0x03, 0x00, 0x00, 0x00, 0x01], isTcp: true);
        Assert.Equal(new byte[] { 0x03, 0x02, 0x00, 0x00 }, readBack.ResponsePdu);
    }


    [Fact]
    public void PolicyUpdatePreservesRuntimeValuesWhenShapeIsUnchanged()
    {
        var config = new SlaveConfig(UnitId: 1, HoldingRegisters: 2);
        var slave = new SlaveDevice(config);
        slave.SetValues([new("holdingRegisters", 0, 4321)]);
        var snapshot = slave.ConfigurePolicy(config with
        {
            DataRules = [new(SlaveDataArea.HoldingRegisters, 1, 1, SlaveDataRuleKind.Increment, 1000)],
            Response = new SlaveResponsePolicy(WriteProtect: true)
        });
        Assert.Equal((ushort)4321, snapshot.HoldingRegisters[0]);
        var write = slave.ProcessPdu(1, [0x06, 0x00, 0x00, 0x00, 0x01], isTcp: true);
        Assert.True(write.IsException);
        Assert.False(write.DataChanged);
    }

    [Fact]
    public void RejectsInvalidRulesAndResponsePolicies()
    {
        Assert.Throws<ArgumentException>(() => new SlaveDevice(new SlaveConfig(
            HoldingRegisters: 2,
            DataRules: [new(SlaveDataArea.HoldingRegisters, 0, 2, SlaveDataRuleKind.Increment, 100)])));
        Assert.Throws<ArgumentException>(() => new SlaveDevice(new SlaveConfig(
            Coils: 2,
            DataRules: [new(SlaveDataArea.Coils, 0, 0, SlaveDataRuleKind.Increment, 100)])));
        Assert.Throws<ArgumentException>(() => new SlaveDevice(new SlaveConfig(
            HoldingRegisters: 2,
            DataRules: [new(SlaveDataArea.HoldingRegisters, 0, 0, SlaveDataRuleKind.Increment, 10)])));
        Assert.Throws<ArgumentException>(() => new SlaveDevice(new SlaveConfig(
            Response: new SlaveResponsePolicy(DelayMilliseconds: 10001))));
        Assert.Throws<ArgumentException>(() => new SlaveDevice(new SlaveConfig(
            Response: new SlaveResponsePolicy(ExceptionCode: 12))));
    }
}
