import { describe, expect, it, vi } from 'vitest'
import type { Call, SlaveAreaWindows, SlaveConfig, SlaveSnapshot } from '../src/bridge'
import { Controller, buildSlaveConfig, isSlave, modeLabel, newSession, parameters, validate } from '../src/model'
import { SessionHistory, historyDetail, sameProfile, type SavedSession } from '../src/history'
import { appendEvent, fnName } from '../src/transactions'

function windows(size = 4, start = 0): SlaveAreaWindows {
  return {
    coils: { start, quantity: size },
    discreteInputs: { start, quantity: size },
    holdingRegisters: { start, quantity: size },
    inputRegisters: { start, quantity: size },
  }
}
function makeSnapshot(overrides: Partial<SlaveSnapshot> = {}): SlaveSnapshot {
  return {
    unitId: 1,
    areas: windows(),
    coils: [false, false, false, false],
    discreteInputs: [false, false, false, false],
    holdingRegisters: [0, 0, 0, 0],
    inputRegisters: [0, 0, 0, 0],
    ...overrides,
  }
}
function deviceRow(row: SavedSession) {
  if (row.mode !== 'TCP' && row.mode !== 'RTU') throw new Error('expected device history row')
  return row
}
function slaveParams() {
  return {
    ...parameters(),
    role: 'slave' as const,
    localIp: '127.0.0.1',
    localPort: '5020',
    serial: 'COM3',
    slaveCoilsQuantity: '4',
    slaveDiscreteInputsQuantity: '4',
    slaveHoldingRegistersStart: '10',
    slaveHoldingRegistersQuantity: '4',
    slaveInputRegistersQuantity: '4',
  }
}

describe('Modbus TCP/RTU slave mode', () => {
  it('uses readable defaults for newly created slave workspaces', () => {
    const p = parameters()
    expect(p.slaveRows).toBe('20')
    expect(p.slaveAddressInCell).toBe(true)
  })

  it('uses unified Master/Slave labels for TCP and RTU', () => {
    expect(modeLabel(newSession('a', 'TCP', { ...parameters(), role: 'client' }))).toBe('TCP 主站')
    expect(modeLabel(newSession('b', 'TCP', { ...parameters(), role: 'slave', localPort: '5020' }))).toBe('TCP 从站')
    expect(modeLabel(newSession('c', 'RTU', { ...parameters(), role: 'client', serial: 'COM3' }))).toBe('RTU 主站')
    expect(modeLabel(newSession('d', 'RTU', { ...parameters(), role: 'slave', serial: 'COM3' }))).toBe('RTU 从站')
  })

  it('validates slave unit id and independent protocol address windows', () => {
    const base = { ...parameters(), role: 'slave' as const, localPort: '5020', serial: 'COM3' }
    expect(validate('TCP', { ...base, slaveUnitId: '0' })).toBeNull()
    expect(validate('TCP', { ...base, slaveUnitId: '255' })).toBeNull()
    expect(validate('TCP', { ...base, slaveUnitId: '256' })?.key).toBe('slaveUnitId')
    expect(validate('RTU', { ...base, slaveUnitId: '0' })?.key).toBe('slaveUnitId')
    expect(validate('RTU', { ...base, slaveUnitId: '247' })).toBeNull()
    expect(validate('RTU', { ...base, slaveUnitId: '248' })?.key).toBe('slaveUnitId')

    expect(validate('TCP', { ...base, slaveCoilsStart: '-1' })?.key).toBe('slaveCoilsStart')
    expect(validate('TCP', { ...base, slaveCoilsStart: '65535', slaveCoilsQuantity: '1' })).toBeNull()
    expect(validate('TCP', { ...base, slaveCoilsQuantity: '0' })?.key).toBe('slaveCoilsQuantity')
    expect(validate('TCP', { ...base, slaveHoldingRegistersQuantity: '65537' })?.key).toBe('slaveHoldingRegistersQuantity')
    expect(validate('TCP', { ...base, slaveInputRegistersStart: '65535', slaveInputRegistersQuantity: '2' })?.key).toBe('slaveInputRegistersQuantity')
    expect(validate('TCP', { ...base, slaveInputRegistersStart: '65535', slaveInputRegistersQuantity: '1' })).toBeNull()
    expect(validate('TCP', { ...base, slaveResponse: { mode: 'Delay', delayMilliseconds: 10001 } })?.key).toBe('slaveResponse')
    expect(validate('TCP', { ...base, slaveResponse: { mode: 'Delay', delayMilliseconds: 12.5 } })?.key).toBe('slaveResponse')
    expect(validate('TCP', { ...base, slaveResponse: { mode: 'Delay', delayMilliseconds: '' as unknown as number } })?.key).toBe('slaveResponse')
    expect(validate('TCP', { ...base, slaveResponse: { mode: 'Busy', delayMilliseconds: '' as unknown as number } })).toBeNull()
  })

  it('builds nested window configuration with protocol-address initial values', () => {
    const p = {
      ...slaveParams(),
      slaveInitialValues: [
        { area: 'holdingRegisters' as const, address: 10, value: 111 },
        { area: 'holdingRegisters' as const, address: 13, value: 222 },
        { area: 'holdingRegisters' as const, address: 9, value: 999 },
        { area: 'coils' as const, address: 0, value: 1 },
      ],
    }
    const cfg = buildSlaveConfig(p)
    expect(cfg.areas.holdingRegisters).toEqual({ start: 10, quantity: 4 })
    expect(cfg.areas.coils).toEqual({ start: 0, quantity: 4 })
    expect(cfg.initialValues).toEqual([
      { area: 'holdingRegisters', address: 10, value: 111 },
      { area: 'holdingRegisters', address: 13, value: 222 },
      { area: 'coils', address: 0, value: 1 },
    ])
    expect(cfg).not.toHaveProperty('dataRules')
    expect(cfg.response).toEqual({ mode: 'Normal', delayMilliseconds: 0 })
  })

  it('syncs slaveConfig before opening and edits protocol addresses with protocol-address history', async () => {
    const s = newSession('sl1', 'TCP', { ...slaveParams(), slaveUnitId: '7' })
    expect(isSlave(s)).toBe(true)

    let current = makeSnapshot({ unitId: 7, areas: windows(4, 0) })
    current.areas.holdingRegisters = { start: 10, quantity: 4 }
    const calls: { action: string, extra?: Record<string, unknown> }[] = []
    const call = vi.fn(async (action: string, _session?: string, extra?: Record<string, unknown>) => {
      calls.push({ action, extra })
      if (action === 'slaveConfig') {
        const cfg = extra?.slave as SlaveConfig
        current = makeSnapshot({ unitId: cfg.unitId, areas: cfg.areas })
        return current
      }
      if (action === 'open') return 11
      if (action === 'slaveEdit') {
        const edits = extra?.edits as { area: string, address: number, value: number }[]
        const next = { ...current, holdingRegisters: [...current.holdingRegisters], coils: [...current.coils] }
        for (const e of edits) {
          if (e.area === 'holdingRegisters') next.holdingRegisters[e.address - current.areas.holdingRegisters.start] = e.value
          if (e.area === 'coils') next.coils[e.address - current.areas.coils.start] = e.value !== 0
        }
        current = next
        return current
      }
      if (action === 'slaveReset') {
        current = makeSnapshot({ unitId: 7, areas: current.areas })
        return current
      }
      return undefined
    })

    const ctl = new Controller(call as Call)
    await ctl.connect(s)
    expect(calls.map(c => c.action)).toEqual(['slaveConfig', 'open', 'linkInfo'])
    expect(s.generation).toBe(11)
    expect(s.slave?.unitId).toBe(7)
    expect(s.slave?.areas.holdingRegisters).toEqual({ start: 10, quantity: 4 })

    await ctl.editSlaveValues(s, [{ area: 'holdingRegisters', address: 12, value: 1234 }], true)
    expect(calls[3].extra?.persistInitial).toBe(true)
    expect(s.slave?.holdingRegisters[2]).toBe(1234)
    expect(s.params.slaveInitialValues).toEqual([{ area: 'holdingRegisters', address: 12, value: 1234 }])

    ctl.receiveSlave(s, makeSnapshot({
      unitId: 7,
      areas: current.areas,
      holdingRegisters: [0, 99, 1234, 0],
      coils: [true, false, false, false],
    }))
    expect(s.slave?.holdingRegisters[1]).toBe(99)
    expect(s.slave?.coils[0]).toBe(true)
    expect(s.slaveChanged['holdingRegisters:11']).toBeGreaterThan(0)
    expect(s.slaveChanged['coils:0']).toBeGreaterThan(0)
    expect(s.slaveChanged['holdingRegisters:1']).toBeUndefined()

    await ctl.resetSlave(s)
    expect(s.slave?.holdingRegisters[1]).toBe(0)
    expect(s.slaveChanged).toEqual({})
  })

  it('persists windows aliases and simple response settings while dropping legacy complex simulation', () => {
    let saved = ''
    const storage = { getItem: () => saved, setItem: (_: string, v: string) => { saved = v } }
    const history = new SessionHistory(storage)
    const rtuSlave = newSession('r1', 'RTU', {
      ...slaveParams(),
      slaveUnitId: '3',
      slaveHoldingRegistersStart: '40',
      slaveHoldingRegistersQuantity: '20',
      slaveInitialValues: [{ area: 'holdingRegisters', address: 41, value: 555 }],
      slaveAliases: [{ area: 'holdingRegisters', address: 41, alias: 'Temp. 1' }],
      slaveResponse: { mode: 'Delay', delayMilliseconds: 200 },
      slaveRows: '50',
      slavePlcAddresses: true,
      slaveAddressInCell: false,
    })
    history.record(rtuSlave)
    const restored = new SessionHistory(storage)
    expect(restored.rows[0]).toMatchObject({
      mode: 'RTU',
      role: 'slave',
      serial: 'COM3',
      slaveUnitId: '3',
      slaveHoldingRegistersStart: '40',
      slaveHoldingRegistersQuantity: '20',
      slaveInitialValues: [{ area: 'holdingRegisters', address: 41, value: 555 }],
      slaveAliases: [{ area: 'holdingRegisters', address: 41, alias: 'Temp. 1' }],
      slaveResponse: { mode: 'Delay', delayMilliseconds: 200 },
      slaveRows: '50',
      slavePlcAddresses: true,
      slaveAddressInCell: false,
    })
    expect(restored.rows[0]).not.toHaveProperty('slaveDataRules')
    expect(deviceRow(restored.rows[0]).slaveResponse).not.toHaveProperty('writeProtect')
    expect(deviceRow(restored.rows[0]).slaveResponse).not.toHaveProperty('exceptionCode')
    expect(historyDetail(restored.rows[0])).toBe('RTU 从站')

    rtuSlave.params.slaveAliases = [{ area: 'holdingRegisters', address: 42, alias: 'Temp. 2' }]
    history.record(rtuSlave)
    expect(history.rows).toHaveLength(1)
    expect(deviceRow(history.rows[0]).slaveAliases).toEqual([{ area: 'holdingRegisters', address: 42, alias: 'Temp. 2' }])
    expect(sameProfile(rtuSlave, history.rows[0])).toBe(true)

    const legacy = new SessionHistory({
      getItem: () => JSON.stringify([{
        mode: 'RTU', role: 'slave', serial: 'COM5', speed: '9600', bits: '8', parity: '无', stop: '1',
        slaveUnitId: '3', slaveCoils: '16', slaveDiscreteInputs: '16', slaveHoldingRegisters: '32', slaveInputRegisters: '32',
        slaveDataRules: [{ area: 'HoldingRegisters', startAddress: 0, endAddress: 2, kind: 'Increment', intervalMs: 1000 }],
        slaveResponse: { mode: 'Exception', delayMilliseconds: 0, exceptionCode: 4, writeProtect: true },
        opened: 1,
      }]),
      setItem: () => {},
    })
    expect(legacy.rows[0]).toMatchObject({
      slaveCoilsQuantity: '16',
      slaveHoldingRegistersQuantity: '32',
      slaveCoilsStart: '0',
      slaveHoldingRegistersStart: '0',
      slaveResponse: { mode: 'Normal', delayMilliseconds: 0 },
      slaveRows: '10',
      slaveAddressInCell: false,
    })
    expect(legacy.rows[0]).not.toHaveProperty('slaveDataRules')
    expect(buildSlaveConfig({ ...parameters(), ...legacy.rows[0] } as ReturnType<typeof parameters>).response).toEqual({ mode: 'Normal', delayMilliseconds: 0 })
  })

  it('normalizes legacy TCP server profiles to TCP slave', () => {
    const legacy = new SessionHistory({
      getItem: () => JSON.stringify([{ mode: 'TCP', role: 'server', ip: '127.0.0.1', port: '502', localIp: '127.0.0.1', localPort: '5020', opened: 1 }]),
      setItem: () => {},
    })
    expect(legacy.rows[0]).toMatchObject({ mode: 'TCP', role: 'slave', localPort: '5020' })
    expect(historyDetail(legacy.rows[0])).toBe('TCP 从站')
  })

  it('pairs slave RX master requests with TX auto-responses in transaction log', () => {
    const s = newSession('sl2', 'TCP', { ...parameters(), role: 'slave', localPort: '5020' })
    const rx = { type: 'rx' as const, time: '10:00:00.001', hex: '00 01 00 00 00 09 01 10 00 00 00 01 02 01 23', note: '', status: '' as const }
    appendEvent(s, rx)
    expect(s.rounds).toHaveLength(1)
    expect(s.rounds[0]).toMatchObject({ fn: 16, state: '等待' })

    const tx = { type: 'tx' as const, time: '10:00:00.005', hex: '00 01 00 00 00 06 01 10 00 00 00 01', note: '', status: 'sent' as const }
    appendEvent(s, tx)
    expect(s.rounds).toHaveLength(1)
    expect(s.rounds[0]).toMatchObject({ fn: 16, state: '正常', indices: [0, 1] })
    expect(fnName(16)).toBe('写多个保持寄存器')
    expect(fnName(15)).toBe('写多个线圈')

    appendEvent(s, { type: 'rx', time: '10:00:01.001', hex: '00 02 00 00 00 06 01 03 10 00 00 01', note: '', status: '' })
    appendEvent(s, { type: 'tx', time: '10:00:01.003', hex: '00 02 00 00 00 03 01 83 02', note: '非法数据地址 (02)', status: 'exception' })
    expect(s.rounds).toHaveLength(2)
    expect(s.rounds[1]).toMatchObject({ fn: 3, state: '异常', indices: [2, 3] })
  })
})
