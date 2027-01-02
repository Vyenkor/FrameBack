import type { SlaveArea } from './bridge'

export type MonitorFormat = 'U16' | 'I16' | 'HEX' | 'BIN'
export interface MonitorVariable {
  key: string
  unit: number
  area: SlaveArea
  address: number
  value: number
  updated: string
  changedAt: number
  changes: number
}
export interface MonitorState {
  paused: boolean
  format: MonitorFormat
  values: Record<string, MonitorVariable>
}
export const newMonitor = (): MonitorState => ({ paused: false, format: 'U16', values: {} })
const areas: Record<number, SlaveArea> = {
  1: 'coils',
  2: 'discreteInputs',
  3: 'holdingRegisters',
  4: 'inputRegisters',
}
type ReadRound = { fn?: number, addr?: number, qty?: number, unit?: number, response?: string }

export function decodeReadResponse(round: ReadRound, tcp: boolean) {
  if (!round.response || round.fn == null || round.addr == null || round.qty == null) return null
  const area = areas[round.fn]
  if (!area) return null
  const data = round.response.split(' ').filter(Boolean).map(byte => parseInt(byte, 16))
  const start = tcp ? 9 : 3
  const trailer = tcp ? 0 : 2
  if (data.length < start + trailer || data[start - 2] !== round.fn) return null
  const byteCount = data[start - 1]
  if (data.length !== start + byteCount + trailer) return null

  const values: { address: number, value: number }[] = []
  if (round.fn <= 2) {
    for (let i = 0; i < round.qty; i++) {
      const byte = data[start + (i >> 3)]
      if (byte == null) return null
      values.push({ address: round.addr + i, value: (byte & (1 << (i & 7))) ? 1 : 0 })
    }
    return { area, values }
  }
  if (byteCount !== round.qty * 2) return null
  for (let i = 0; i < round.qty; i++)
    values.push({ address: round.addr + i, value: data[start + i * 2] * 256 + data[start + i * 2 + 1] })
  return { area, values }
}

export function updateMonitor(monitor: MonitorState, round: ReadRound, tcp: boolean, time: string) {
  if (monitor.paused) return
  const decoded = decodeReadResponse(round, tcp)
  if (!decoded) return
  const now = Date.now()
  const unit = round.unit ?? 0
  for (const { address, value } of decoded.values) {
    const key = `${unit}:${decoded.area}:${address}`
    const old = monitor.values[key]
    monitor.values[key] = {
      key, unit, area: decoded.area, address, value, updated: time,
      changedAt: !old || old.value !== value ? now : old.changedAt,
      changes: !old ? 0 : old.value !== value ? old.changes + 1 : old.changes,
    }
  }
}

export function clearMonitor(monitor: MonitorState) {
  monitor.values = {}
}
