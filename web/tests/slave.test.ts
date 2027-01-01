import { describe, expect, it, vi } from 'vitest'
import type { Call, SlaveConfig, SlaveSnapshot } from '../src/bridge'
import { Controller, buildSlaveConfig, isSlave, modeLabel, newSession, parameters, validate } from '../src/model'
import { SessionHistory, historyDetail, sameProfile } from '../src/history'
import { appendEvent, fnName } from '../src/transactions'

function makeSnapshot(overrides: Partial<SlaveSnapshot> = {}): SlaveSnapshot {
  return {
    unitId: 1,
    coilsCount: 4,
    discreteInputsCount: 4,
    holdingRegistersCount: 4,
    inputRegistersCount: 4,
    coils: [false, false, false, false],
    discreteInputs: [false, false, false, false],
    holdingRegisters: [0, 0, 0, 0],
    inputRegisters: [0, 0, 0, 0],
    ...overrides,
  }
}

describe('Modbus TCP/RTU slave mode', () => {
  it('uses unified Master/Slave labels for TCP and RTU', () => {
    expect(modeLabel(newSession('a', 'TCP', { ...parameters(), role: 'client' }))).toBe('TCP 主站')
    expect(modeLabel(newSession('b', 'TCP', { ...parameters(), role: 'slave', localPort: '5020' }))).toBe('TCP 从站')
    expect(modeLabel(newSession('c', 'RTU', { ...parameters(), role: 'client', serial: 'COM3' }))).toBe('RTU 主站')
    expect(modeLabel(newSession('d', 'RTU', { ...parameters(), role: 'slave', serial: 'COM3' }))).toBe('RTU 从站')
  })

  it('validates slave unit id and data area sizes for TCP and RTU', () => {
    const base = { ...parameters(), role: 'slave' as const, localPort: '5020', serial: 'COM3' }
    expect(validate('TCP', { ...base, slaveUnitId: '0' })).toBeNull()
    expect(validate('TCP', { ...base, slaveUnitId: '255' })).toBeNull()
    expect(validate('TCP', { ...base, slaveUnitId: '256' })?.key).toBe('slaveUnitId')
    expect(validate('RTU', { ...base, slaveUnitId: '0' })?.key).toBe('slaveUnitId')
    expect(validate('RTU', { ...base, slaveUnitId: '247' })).toBeNull()
    expect(validate('RTU', { ...base, slaveUnitId: '248' })?.key).toBe('slaveUnitId')
    expect(validate('TCP', { ...base, slaveCoils: '0' })?.key).toBe('slaveCoils')
    expect(validate('TCP', { ...base, slaveHoldingRegisters: '4097' })?.key).toBe('slaveHoldingRegisters')
  })

  it('syncs slaveConfig before opening a slave session and sends edits/resets', async () => {
    const s = newSession('sl1', 'TCP', {
      ...parameters(),
      role: 'slave',
      localIp: '127.0.0.1',
      localPort: '5020',
      slaveUnitId: '7',
      slaveCoils: '4',
      slaveDiscreteInputs: '4',
      slaveHoldingRegisters: '4',
      slaveInputRegisters: '4',
    })
    expect(isSlave(s)).toBe(true)

    let current = makeSnapshot({ unitId: 7 })
    const calls: { action: string, extra?: Record<string, unknown> }[] = []
    const call = vi.fn(async (action: string, _session?: string, extra?: Record<string, unknown>) => {
      calls.push({ action, extra })
      if (action === 'slaveConfig') {
        const cfg = extra?.slave as SlaveConfig
        current = makeSnapshot({ unitId: cfg.unitId })
        return current
      }
      if (action === 'open') return 11
      if (action === 'slaveEdit') {
        const edits = extra?.edits as { area: string, address: number, value: number }[]
        const next = { ...current, holdingRegisters: [...current.holdingRegisters], coils: [...current.coils] }
        for (const e of edits) {
          if (e.area === 'holdingRegisters') next.holdingRegisters[e.address] = e.value
          if (e.area === 'coils') next.coils[e.address] = e.value !== 0
        }
        current = next
        return current
      }
      if (action === 'slaveReset') {
        current = makeSnapshot({ unitId: 7 })
        return current
      }
      return undefined
    })

    const ctl = new Controller(call as Call)
    await ctl.connect(s)
    expect(calls.map(c => c.action)).toEqual(['slaveConfig', 'open', 'linkInfo'])
    expect(s.generation).toBe(11)
    expect(s.slave?.unitId).toBe(7)

    await ctl.editSlaveValues(s, [{ area: 'holdingRegisters', address: 2, value: 1234 }], true)
    expect(s.slave?.holdingRegisters[2]).toBe(1234)
    expect(s.params.slaveInitialValues).toEqual([{ area: 'holdingRegisters', address: 2, value: 1234 }])

    // Simulate master write pushed from Bridge
    ctl.receiveSlave(s, makeSnapshot({ unitId: 7, holdingRegisters: [0, 99, 1234, 0], coils: [true, false, false, false] }))
    expect(s.slave?.holdingRegisters[1]).toBe(99)
    expect(s.slave?.coils[0]).toBe(true)
    expect(s.slaveChanged['holdingRegisters:1']).toBeGreaterThan(0)
    expect(s.slaveChanged['coils:0']).toBeGreaterThan(0)

    await ctl.resetSlave(s)
    expect(s.slave?.holdingRegisters[1]).toBe(0)
    expect(s.slaveChanged).toEqual({})
  })

  it('persists slave definition and editable initial values in history and normalizes legacy server profiles', () => {
    let saved = ''
    const storage = { getItem: () => saved, setItem: (_: string, v: string) => { saved = v } }
    const history = new SessionHistory(storage)
    const rtuSlave = newSession('r1', 'RTU', {
      ...parameters(),
      role: 'slave',
      serial: 'COM5',
      slaveUnitId: '3',
      slaveCoils: '16',
      slaveDiscreteInputs: '16',
      slaveHoldingRegisters: '32',
      slaveInputRegisters: '32',
      slaveInitialValues: [{ area: 'holdingRegisters', address: 1, value: 555 }],
      slaveDataRules: [{ area: 'HoldingRegisters', startAddress: 0, endAddress: 2, kind: 'Increment', intervalMs: 1000, step: 2, minValue: 10, maxValue: 100, seed: 7 }],
      slaveResponse: { mode: 'Delay', delayMilliseconds: 200, exceptionCode: 2, writeProtect: true },
    })
    history.record(rtuSlave)
    const restored = new SessionHistory(storage)
    expect(restored.rows[0]).toMatchObject({
      mode: 'RTU',
      role: 'slave',
      serial: 'COM5',
      slaveUnitId: '3',
      slaveCoils: '16',
      slaveHoldingRegisters: '32',
      slaveInitialValues: [{ area: 'holdingRegisters', address: 1, value: 555 }],
      slaveDataRules: [{ area: 'HoldingRegisters', startAddress: 0, endAddress: 2, kind: 'Increment', intervalMs: 1000, step: 2, minValue: 10, maxValue: 100, seed: 7 }],
      slaveResponse: { mode: 'Delay', delayMilliseconds: 200, exceptionCode: 2, writeProtect: true },
    })
    expect(historyDetail(restored.rows[0])).toBe('RTU 从站')
    expect(buildSlaveConfig({ ...parameters(), ...restored.rows[0] } as ReturnType<typeof parameters>)).toMatchObject({
      unitId: 3,
      coils: 16,
      holdingRegisters: 32,
      initialValues: [{ area: 'holdingRegisters', address: 1, value: 555 }],
      dataRules: [{ area: 'HoldingRegisters', startAddress: 0, endAddress: 2, kind: 'Increment', intervalMs: 1000, step: 2, minValue: 10, maxValue: 100, seed: 7 }],
      response: { mode: 'Delay', delayMilliseconds: 200, exceptionCode: 2, writeProtect: true },
    })

    rtuSlave.params.slaveInitialValues = [{ area: 'holdingRegisters', address: 2, value: 777 }]
    history.record(rtuSlave)
    expect(history.rows).toHaveLength(1)
    expect('slaveInitialValues' in history.rows[0] ? history.rows[0].slaveInitialValues : []).toEqual([{ area: 'holdingRegisters', address: 2, value: 777 }])
    expect(sameProfile(rtuSlave, history.rows[0])).toBe(true)

    // Legacy TCP server profile is migrated to TCP slave
    const legacy = new SessionHistory({
      getItem: () => JSON.stringify([{ mode: 'TCP', role: 'server', ip: '127.0.0.1', port: '502', localIp: '127.0.0.1', localPort: '5020', opened: 1 }]),
      setItem: () => {},
    })
    expect(legacy.rows[0]).toMatchObject({ mode: 'TCP', role: 'slave', localPort: '5020' })
    expect(historyDetail(legacy.rows[0])).toBe('TCP 从站')
  })

  it('pairs slave RX master requests with TX auto-responses in transaction log', () => {
    const s = newSession('sl2', 'TCP', { ...parameters(), role: 'slave', localPort: '5020' })
    // Master FC 10 write multiple registers request (TCP MBAP)
    const rx = { type: 'rx' as const, time: '10:00:00.001', hex: '00 01 00 00 00 09 01 10 00 00 00 01 02 01 23', note: '', status: '' as const }
    appendEvent(s, rx)
    expect(s.rounds).toHaveLength(1)
    expect(s.rounds[0]).toMatchObject({ fn: 16, state: '等待' })

    // Slave auto-reply TX
    const tx = { type: 'tx' as const, time: '10:00:00.005', hex: '00 01 00 00 00 06 01 10 00 00 00 01', note: '', status: 'sent' as const }
    appendEvent(s, tx)
    expect(s.rounds).toHaveLength(1)
    expect(s.rounds[0]).toMatchObject({ fn: 16, state: '正常', indices: [0, 1] })
    expect(fnName(16)).toBe('写多个保持寄存器')
    expect(fnName(15)).toBe('写多个线圈')

    // Exception auto-reply TX
    appendEvent(s, { type: 'rx', time: '10:00:01.001', hex: '00 02 00 00 00 06 01 03 10 00 00 01', note: '', status: '' })
    appendEvent(s, { type: 'tx', time: '10:00:01.003', hex: '00 02 00 00 00 03 01 83 02', note: '非法数据地址 (02)', status: 'exception' })
    expect(s.rounds).toHaveLength(2)
    expect(s.rounds[1]).toMatchObject({ fn: 3, state: '异常', indices: [2, 3] })
  })
})
