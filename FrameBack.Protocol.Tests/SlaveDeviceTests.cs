using Xunit;

namespace FrameBack.Protocol.Tests;

public sealed class SlaveDeviceTests
{
    private static SlaveAreaWindows Uniform(int size) => new(
        new SlaveAreaWindow(0, size),
        new SlaveAreaWindow(0, size),
        new SlaveAreaWindow(0, size),
        new SlaveAreaWindow(0, size));

    private static SlaveDevice CreateSample() => new(new SlaveConfig(
        UnitId: 1,
        Areas: Uniform(16),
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

        var fc0F = slave.ProcessPdu(1, [0x0F, 0x00, 0x02, 0x00, 0x0A, 0x02, 0xCB, 0x02], isTcp: true);
        Assert.True(fc0F.DataChanged);
        Assert.Equal(new byte[] { 0x0F, 0x00, 0x02, 0x00, 0x0A }, fc0F.ResponsePdu);

        var readCoils = slave.ProcessPdu(1, [0x01, 0x00, 0x02, 0x00, 0x0A], isTcp: true);
        Assert.Equal(new byte[] { 0x01, 0x02, 0xCB, 0x02 }, readCoils.ResponsePdu);

        var fc10 = slave.ProcessPdu(1, [0x10, 0x00, 0x04, 0x00, 0x03, 0x06, 0x00, 0x64, 0x00, 0xC8, 0xFF, 0xFF], isTcp: false);
        Assert.True(fc10.DataChanged);
        Assert.Equal(new byte[] { 0x10, 0x00, 0x04, 0x00, 0x03 }, fc10.ResponsePdu);

        var readRegs = slave.ProcessPdu(1, [0x03, 0x00, 0x04, 0x00, 0x03], isTcp: false);
        Assert.Equal(new byte[] { 0x03, 0x06, 0x00, 0x64, 0x00, 0xC8, 0xFF, 0xFF }, readRegs.ResponsePdu);
    }

    [Fact]
    public void NonZeroAddressWindowUsesProtocolAddressesForReadsWritesAndInitialValues()
    {
        var areas = new SlaveAreaWindows(
            new SlaveAreaWindow(20, 8),
            new SlaveAreaWindow(30, 8),
            new SlaveAreaWindow(10, 20),
            new SlaveAreaWindow(100, 10));
        var slave = new SlaveDevice(new SlaveConfig(
            UnitId: 1,
            Areas: areas,
            InitialValues:
            [
                new("holdingRegisters", 10, 0x1111),
                new("holdingRegisters", 29, 0x2222),
                new("coils", 20, 1),
                new("inputRegisters", 100, 0x3333),
            ]));

        var snapshot = slave.Snapshot();
        Assert.Equal(10, snapshot.Areas.HoldingRegisters.Start);
        Assert.Equal(20, snapshot.Areas.HoldingRegisters.Quantity);
        Assert.Equal((ushort)0x1111, snapshot.HoldingRegisters[0]);
        Assert.Equal((ushort)0x2222, snapshot.HoldingRegisters[19]);
        Assert.True(snapshot.Coils[0]);
        Assert.Equal((ushort)0x3333, snapshot.InputRegisters[0]);

        var read = slave.ProcessPdu(1, [0x03, 0x00, 0x0A, 0x00, 0x14], isTcp: true);
        Assert.False(read.IsException);
        Assert.Equal(2 + 40, read.ResponsePdu!.Length);
        Assert.Equal(new byte[] { 0x03, 0x28, 0x11, 0x11 }, read.ResponsePdu[..4]);

        Assert.Equal(new byte[] { 0x01, 0x01, 0x01 }, slave.ProcessPdu(1, [0x01, 0x00, 0x14, 0x00, 0x01], isTcp: true).ResponsePdu);
        Assert.Equal((byte)0x02, slave.ProcessPdu(1, [0x01, 0x00, 0x13, 0x00, 0x01], isTcp: true).ExceptionCode);
        Assert.False(slave.ProcessPdu(1, [0x01, 0x00, 0x1B, 0x00, 0x01], isTcp: true).IsException);
        Assert.Equal((byte)0x02, slave.ProcessPdu(1, [0x01, 0x00, 0x1C, 0x00, 0x01], isTcp: true).ExceptionCode);
        Assert.True(slave.ProcessPdu(1, [0x05, 0x00, 0x1B, 0xFF, 0x00], isTcp: true).DataChanged);
        Assert.Equal((byte)0x02, slave.ProcessPdu(1, [0x05, 0x00, 0x1C, 0xFF, 0x00], isTcp: true).ExceptionCode);

        Assert.Equal(new byte[] { 0x04, 0x02, 0x33, 0x33 }, slave.ProcessPdu(1, [0x04, 0x00, 0x64, 0x00, 0x01], isTcp: true).ResponsePdu);
        Assert.Equal((byte)0x02, slave.ProcessPdu(1, [0x04, 0x00, 0x63, 0x00, 0x01], isTcp: true).ExceptionCode);
        Assert.False(slave.ProcessPdu(1, [0x02, 0x00, 0x1E, 0x00, 0x08], isTcp: true).IsException);
        Assert.False(slave.ProcessPdu(1, [0x02, 0x00, 0x25, 0x00, 0x01], isTcp: true).IsException);
        Assert.Equal((byte)0x02, slave.ProcessPdu(1, [0x02, 0x00, 0x26, 0x00, 0x01], isTcp: true).ExceptionCode);

        Assert.Equal((byte)0x02, slave.ProcessPdu(1, [0x03, 0x00, 0x09, 0x00, 0x01], isTcp: true).ExceptionCode);
        Assert.Equal((byte)0x02, slave.ProcessPdu(1, [0x03, 0x00, 0x1E, 0x00, 0x01], isTcp: true).ExceptionCode);
        Assert.Equal((byte)0x02, slave.ProcessPdu(1, [0x03, 0x00, 0x1D, 0x00, 0x02], isTcp: true).ExceptionCode);

        var write = slave.ProcessPdu(1, [0x06, 0x00, 0x0F, 0x12, 0x34], isTcp: true);
        Assert.True(write.DataChanged);
        Assert.Equal((ushort)0x1234, slave.Snapshot().HoldingRegisters[5]);
        Assert.Equal((byte)0x02, slave.ProcessPdu(1, [0x06, 0x00, 0x09, 0x12, 0x34], isTcp: true).ExceptionCode);
        Assert.Equal((byte)0x02, slave.ProcessPdu(1, [0x06, 0x00, 0x1E, 0x12, 0x34], isTcp: true).ExceptionCode);

        var writeMultiple = slave.ProcessPdu(1, [0x10, 0x00, 0x1C, 0x00, 0x02, 0x04, 0x00, 0x64, 0x00, 0xC8], isTcp: true);
        Assert.True(writeMultiple.DataChanged);
        Assert.Equal((ushort)100, slave.Snapshot().HoldingRegisters[18]);
        Assert.Equal((ushort)200, slave.Snapshot().HoldingRegisters[19]);

        var edited = slave.SetValues([new("holdingRegisters", 15, 777)]);
        Assert.Equal((ushort)777, edited.HoldingRegisters[5]);
        Assert.Throws<ArgumentException>(() => slave.SetValues([new("holdingRegisters", 5, 1)]));
        Assert.Throws<ArgumentException>(() => slave.SetValues([new("coils", 19, 1)]));
    }

    [Fact]
    public void PersistentEditsBecomeResetBaseline()
    {
        var slave = CreateSample();

        slave.SetValues([new("holdingRegisters", 0, 999)], persistInitial: true);
        Assert.Equal((ushort)999, slave.Reset().HoldingRegisters[0]);

        slave.SetValues([new("holdingRegisters", 0, 0)], persistInitial: true);
        Assert.Equal((ushort)0, slave.Reset().HoldingRegisters[0]);

        slave.SetValues([new("holdingRegisters", 1, 777)]);
        Assert.Equal((ushort)1, slave.Reset().HoldingRegisters[1]);
    }

    [Fact]
    public void ReturnsStandardExceptionCodesForIllegalFunctionAddressAndValue()
    {
        var slave = CreateSample();

        var illegalFn = slave.ProcessPdu(1, [0x07, 0x00, 0x00, 0x00, 0x01], isTcp: true);
        Assert.True(illegalFn.IsException);
        Assert.Equal((byte)0x01, illegalFn.ExceptionCode);
        Assert.Equal(new byte[] { 0x87, 0x01 }, illegalFn.ResponsePdu);

        var badAddrRead = slave.ProcessPdu(1, [0x03, 0x00, 0x0F, 0x00, 0x02], isTcp: true);
        Assert.Equal((byte)0x02, badAddrRead.ExceptionCode);
        Assert.Equal(new byte[] { 0x83, 0x02 }, badAddrRead.ResponsePdu);

        var badAddrWrite = slave.ProcessPdu(1, [0x06, 0x00, 0x10, 0x00, 0x01], isTcp: false);
        Assert.Equal((byte)0x02, badAddrWrite.ExceptionCode);
        Assert.Equal(new byte[] { 0x86, 0x02 }, badAddrWrite.ResponsePdu);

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

        Assert.Null(slave.ProcessPdu(2, [0x03, 0x00, 0x00, 0x00, 0x01], isTcp: true).ResponsePdu);
        Assert.Null(slave.ProcessPdu(2, [0x03, 0x00, 0x00, 0x00, 0x01], isTcp: false).ResponsePdu);
        Assert.Null(slave.ProcessPdu(248, [0x03, 0x00, 0x00, 0x00, 0x01], isTcp: false).ResponsePdu);

        var bcastWrite = slave.ProcessPdu(0, [0x06, 0x00, 0x02, 0x00, 0x7B], isTcp: false);
        Assert.Null(bcastWrite.ResponsePdu);
        Assert.True(bcastWrite.DataChanged);
        Assert.Equal((ushort)0x007B, slave.Snapshot().HoldingRegisters[2]);

        var bcastRead = slave.ProcessPdu(0, [0x03, 0x00, 0x00, 0x00, 0x01], isTcp: false);
        Assert.Null(bcastRead.ResponsePdu);
        Assert.False(bcastRead.DataChanged);
    }

    [Fact]
    public void SupportsLiveEditingAtomicValidationResetAndMultiUnitExtension()
    {
        var slave = CreateSample();

        var snap = slave.SetValues([new("holdingRegisters", 0, 999), new("inputRegisters", 2, 42)]);
        Assert.Equal((ushort)999, snap.HoldingRegisters[0]);
        Assert.Equal((ushort)42, snap.InputRegisters[2]);

        var read = slave.ProcessPdu(1, [0x03, 0x00, 0x00, 0x00, 0x01], isTcp: true);
        Assert.Equal(new byte[] { 0x03, 0x02, 0x03, 0xE7 }, read.ResponsePdu);

        Assert.Throws<ArgumentException>(() => slave.SetValues([
            new("holdingRegisters", 0, 555),
            new("holdingRegisters", 99, 1)
        ]));
        Assert.Equal((ushort)999, slave.Snapshot().HoldingRegisters[0]);

        var reset = slave.Reset();
        Assert.Equal((ushort)0x000C, reset.HoldingRegisters[0]);
        Assert.Equal((ushort)0, reset.InputRegisters[2]);

        slave.AddOrUpdateUnit(new SlaveConfig(
            UnitId: 5,
            Areas: new SlaveAreaWindows(
                new SlaveAreaWindow(0, 100),
                new SlaveAreaWindow(0, 100),
                new SlaveAreaWindow(0, 4),
                new SlaveAreaWindow(0, 100)),
            InitialValues: [new("holdingRegisters", 0, 77)]));
        var u5 = slave.ProcessPdu(5, [0x03, 0x00, 0x00, 0x00, 0x01], isTcp: true);
        Assert.Equal(new byte[] { 0x03, 0x02, 0x00, 0x4D }, u5.ResponsePdu);
    }
}

public sealed class SlaveResponseTests
{
    private static SlaveAreaWindows HoldingOnly(int start = 0, int quantity = 4) => new(
        new SlaveAreaWindow(0, 1),
        new SlaveAreaWindow(0, 1),
        new SlaveAreaWindow(start, quantity),
        new SlaveAreaWindow(0, 1));

    [Fact]
    public void SupportsSilentDelayAndFixedBusyException()
    {
        var silent = new SlaveDevice(new SlaveConfig(UnitId: 1, Response: new SlaveResponseSettings(Mode: SlaveResponseMode.Silent)));
        var silentResult = silent.ProcessPdu(1, [0x03, 0x00, 0x00, 0x00, 0x01], isTcp: true);
        Assert.Null(silentResult.ResponsePdu);
        Assert.Equal(SlaveResponseAction.Suppress, silentResult.Action);

        var delayed = new SlaveDevice(new SlaveConfig(UnitId: 1, Response: new SlaveResponseSettings(Mode: SlaveResponseMode.Delay, DelayMilliseconds: 250)));
        var delayResult = delayed.ProcessPdu(1, [0x03, 0x00, 0x00, 0x00, 0x01], isTcp: true);
        Assert.Equal(SlaveResponseAction.Delay, delayResult.Action);
        Assert.Equal(250, delayResult.DelayMilliseconds);
        Assert.NotNull(delayResult.ResponsePdu);

        var busy = new SlaveDevice(new SlaveConfig(UnitId: 1, Response: new SlaveResponseSettings(Mode: SlaveResponseMode.Busy)));
        var busyResult = busy.ProcessPdu(1, [0x03, 0x00, 0x00, 0x00, 0x01], isTcp: true);
        Assert.Equal(new byte[] { 0x83, 0x06 }, busyResult.ResponsePdu);
        Assert.Equal((byte)0x06, busyResult.ExceptionCode);
    }

    [Fact]
    public void ResponseUpdatePreservesRuntimeValuesWhenWindowShapeIsUnchanged()
    {
        var config = new SlaveConfig(UnitId: 1, Areas: HoldingOnly());
        var slave = new SlaveDevice(config);
        slave.SetValues([new("holdingRegisters", 0, 4321)]);
        var snapshot = slave.ConfigureResponse(config with
        {
            Response = new SlaveResponseSettings(Mode: SlaveResponseMode.Busy)
        });
        Assert.Equal((ushort)4321, snapshot.HoldingRegisters[0]);
        var read = slave.ProcessPdu(1, [0x03, 0x00, 0x00, 0x00, 0x01], isTcp: true);
        Assert.Equal(new byte[] { 0x83, 0x06 }, read.ResponsePdu);
    }

    [Fact]
    public void RejectsInvalidWindowsAndResponseSettings()
    {
        Assert.Throws<ArgumentException>(() => new SlaveDevice(new SlaveConfig(
            Areas: new SlaveAreaWindows(
                new SlaveAreaWindow(65535, 2), new SlaveAreaWindow(), new SlaveAreaWindow(), new SlaveAreaWindow()))));
        Assert.Throws<ArgumentException>(() => new SlaveDevice(new SlaveConfig(
            Areas: new SlaveAreaWindows(
                new SlaveAreaWindow(0, 0), new SlaveAreaWindow(), new SlaveAreaWindow(), new SlaveAreaWindow()))));
        Assert.Throws<ArgumentException>(() => new SlaveDevice(new SlaveConfig(
            Areas: new SlaveAreaWindows(
                new SlaveAreaWindow(-1, 1), new SlaveAreaWindow(), new SlaveAreaWindow(), new SlaveAreaWindow()))));
        Assert.Throws<ArgumentException>(() => new SlaveDevice(new SlaveConfig(
            Response: new SlaveResponseSettings(DelayMilliseconds: 10001))));
        Assert.Throws<ArgumentException>(() => new SlaveDevice(new SlaveConfig(
            Response: new SlaveResponseSettings(Mode: (SlaveResponseMode)99))));
        var maxWindow = new SlaveDevice(new SlaveConfig(Areas: new SlaveAreaWindows(
            new SlaveAreaWindow(0, 65536), new SlaveAreaWindow(), new SlaveAreaWindow(), new SlaveAreaWindow())));
        Assert.Equal(65536, maxWindow.Snapshot().Coils.Length);
    }
}
