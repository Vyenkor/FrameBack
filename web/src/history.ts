import type { SlaveAlias, SlaveArea, SlaveAreaWindow, SlaveCell, SlaveResponseMode, SlaveResponseSettings } from './bridge'
import { parameters, validate, type TcpRole } from './model'
import { shortDirectory } from './terminal'
import type { WorkSession } from './workspace'

interface SlaveProfileFields {
  slaveUnitId?: string
  slaveCoilsStart?: string
  slaveCoilsQuantity?: string
  slaveDiscreteInputsStart?: string
  slaveDiscreteInputsQuantity?: string
  slaveHoldingRegistersStart?: string
  slaveHoldingRegistersQuantity?: string
  slaveInputRegistersStart?: string
  slaveInputRegistersQuantity?: string
  slaveInitialValues?: SlaveCell[]
  slaveAliases?: SlaveAlias[]
  slaveResponse?: SlaveResponseSettings
  slaveRows?: string
  slaveHideAlias?: boolean
  slavePlcAddresses?: boolean
  slaveAddressInCell?: boolean
  // Inputs accepted only for migrating pre-window history.
  slaveCoils?: string
  slaveDiscreteInputs?: string
  slaveHoldingRegisters?: string
  slaveInputRegisters?: string
}
type Profile =
  ({ mode: 'TCP', role?: TcpRole, ip: string, port: string, localIp?: string, localPort?: string } & SlaveProfileFields) |
  ({ mode: 'RTU', role?: TcpRole, serial: string, speed: string, bits: string, parity: string, stop: string, dtr?: boolean, rts?: boolean } & SlaveProfileFields) |
  { mode: 'PowerShell' | 'CMD', title: string, cwd: string }
export type SavedSession = Profile & { opened: number }
const key = 'FrameBack.sessionHistory.v1'
const validAreas: SlaveArea[] = ['coils', 'discreteInputs', 'holdingRegisters', 'inputRegisters']
const validResponseModes: SlaveResponseMode[] = ['Normal', 'Silent', 'Delay', 'Busy']

function integer(raw: unknown, min: number, max: number, fallback: number) {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= min && raw <= max ? raw : fallback
}
function text(raw: unknown, fallback: string) {
  return typeof raw === 'string' && raw.trim() ? raw.trim() : fallback
}
function inside(cell: SlaveCell, window: SlaveAreaWindow) {
  return cell.address >= window.start && cell.address < window.start + window.quantity
}
function sanitizeInitialValues(raw: unknown, windows: Record<SlaveArea, SlaveAreaWindow>): SlaveCell[] {
  if (!Array.isArray(raw)) return []
  const map = new Map<string, SlaveCell>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const { area, address, value } = item as Record<string, unknown>
    if (typeof area !== 'string' || !validAreas.includes(area as SlaveArea)) continue
    const typedArea = area as SlaveArea
    if (typeof address !== 'number' || !Number.isInteger(address)) continue
    const cell = { area: typedArea, address, value: typeof value === 'number' ? value : -1 }
    if (!inside(cell, windows[typedArea])) continue
    const maxVal = typedArea === 'coils' || typedArea === 'discreteInputs' ? 1 : 65535
    if (!Number.isInteger(value) || typeof value !== 'number' || value < 0 || value > maxVal) continue
    if (value === 0) map.delete(`${typedArea}:${address}`)
    else map.set(`${typedArea}:${address}`, { area: typedArea, address, value })
  }
  return [...map.values()].sort((a, b) => a.area.localeCompare(b.area) || a.address - b.address)
}
function sanitizeAliases(raw: unknown, windows: Record<SlaveArea, SlaveAreaWindow>): SlaveAlias[] {
  if (!Array.isArray(raw)) return []
  const map = new Map<string, SlaveAlias>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const { area, address, alias } = item as Record<string, unknown>
    if (typeof area !== 'string' || !validAreas.includes(area as SlaveArea)) continue
    if (typeof address !== 'number' || !Number.isInteger(address) || typeof alias !== 'string') continue
    const typedArea = area as SlaveArea
    const cell = { area: typedArea, address, value: 0 }
    if (!inside(cell, windows[typedArea])) continue
    const cleaned = alias.trim().slice(0, 60)
    if (!cleaned) map.delete(`${typedArea}:${address}`)
    else map.set(`${typedArea}:${address}`, { area: typedArea, address, alias: cleaned })
  }
  return [...map.values()].sort((a, b) => a.area.localeCompare(b.area) || a.address - b.address)
}
function sanitizeResponse(raw: unknown): SlaveResponseSettings {
  const value = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const mode = validResponseModes.includes(value.mode as SlaveResponseMode) ? value.mode as SlaveResponseMode : 'Normal'
  return {
    mode,
    delayMilliseconds: integer(value.delayMilliseconds, 0, 10000, 0),
  }
}

function slaveFields(a: SlaveProfileFields): SlaveProfileFields {
  const defaults = parameters()
  const read = (key: keyof SlaveProfileFields, legacy: keyof SlaveProfileFields, fallback: string) =>
    text(a[key], text(a[legacy], fallback))
  const slaveCoilsStart = text(a.slaveCoilsStart, '0')
  const slaveCoilsQuantity = read('slaveCoilsQuantity', 'slaveCoils', defaults.slaveCoilsQuantity)
  const slaveDiscreteInputsStart = text(a.slaveDiscreteInputsStart, '0')
  const slaveDiscreteInputsQuantity = read('slaveDiscreteInputsQuantity', 'slaveDiscreteInputs', defaults.slaveDiscreteInputsQuantity)
  const slaveHoldingRegistersStart = text(a.slaveHoldingRegistersStart, '0')
  const slaveHoldingRegistersQuantity = read('slaveHoldingRegistersQuantity', 'slaveHoldingRegisters', defaults.slaveHoldingRegistersQuantity)
  const slaveInputRegistersStart = text(a.slaveInputRegistersStart, '0')
  const slaveInputRegistersQuantity = read('slaveInputRegistersQuantity', 'slaveInputRegisters', defaults.slaveInputRegistersQuantity)
  const windows: Record<SlaveArea, SlaveAreaWindow> = {
    coils: { start: +slaveCoilsStart || 0, quantity: +slaveCoilsQuantity || 0 },
    discreteInputs: { start: +slaveDiscreteInputsStart || 0, quantity: +slaveDiscreteInputsQuantity || 0 },
    holdingRegisters: { start: +slaveHoldingRegistersStart || 0, quantity: +slaveHoldingRegistersQuantity || 0 },
    inputRegisters: { start: +slaveInputRegistersStart || 0, quantity: +slaveInputRegistersQuantity || 0 },
  }
  return {
    slaveUnitId: text(a.slaveUnitId, defaults.slaveUnitId),
    slaveCoilsStart,
    slaveCoilsQuantity,
    slaveDiscreteInputsStart,
    slaveDiscreteInputsQuantity,
    slaveHoldingRegistersStart,
    slaveHoldingRegistersQuantity,
    slaveInputRegistersStart,
    slaveInputRegistersQuantity,
    slaveInitialValues: sanitizeInitialValues(a.slaveInitialValues, windows),
    slaveAliases: sanitizeAliases(a.slaveAliases, windows),
    slaveResponse: sanitizeResponse(a.slaveResponse),
    // 历史配置沿用旧默认；新建会话才使用 parameters() 的当前默认值。
    slaveRows: ['10', '20', '50', '100', 'fit'].includes(String(a.slaveRows)) ? String(a.slaveRows) : '10',
    slaveHideAlias: a.slaveHideAlias === true,
    slavePlcAddresses: a.slavePlcAddresses === true,
    slaveAddressInCell: a.slaveAddressInCell === true,
  }
}

// Construct a new object from a fixed allowlist. Never persist the session,
// its terminal input, captured frames or live connection state.
function profile(a: Profile): Profile | undefined {
  if (!a) return
  if (a.mode === 'TCP') {
    const role: TcpRole = a.role === 'slave' || a.role === 'server' ? 'slave' : 'client'
    const ip = typeof a.ip === 'string' ? a.ip : ''
    const port = typeof a.port === 'string' ? a.port : ''
    const localIp = typeof a.localIp === 'string' ? a.localIp : ''
    const localPort = typeof a.localPort === 'string' ? a.localPort : ''
    const slave = role === 'slave' ? slaveFields(a) : undefined
    if (!validate('TCP', { ...parameters(), role, ip, port, localIp, localPort, ...(slave ?? {}) }))
      return role === 'slave'
        ? { mode: a.mode, role, ip, port, localIp, localPort, ...slave! }
        : { mode: a.mode, role, ip, port, localIp, localPort }
  } else if (a.mode === 'RTU') {
    const { serial, speed, bits, parity, stop } = a
    const role: TcpRole = a.role === 'slave' ? 'slave' : 'client'
    const dtr = Boolean(a.dtr), rts = Boolean(a.rts)
    const slave = role === 'slave' ? slaveFields(a) : undefined
    if ([serial, speed, bits, parity, stop].every(x => typeof x === 'string') &&
        /^COM\d+$/i.test(serial) && ['4800', '9600', '19200', '38400', '57600', '115200'].includes(speed) &&
        ['7', '8'].includes(bits) && ['无', '奇', '偶'].includes(parity) && ['1', '2'].includes(stop) &&
        !validate('RTU', { ...parameters(), role, serial, speed, bits, parity, stop, dtr, rts, ...(slave ?? {}) }))
      return role === 'slave'
        ? { mode: a.mode, role, serial, speed, bits, parity, stop, dtr, rts, ...slave! }
        : { mode: a.mode, role, serial, speed, bits, parity, stop, dtr, rts }
  } else if (a.mode === 'PowerShell' || a.mode === 'CMD') {
    const { title, cwd } = a
    if (typeof title === 'string' && title && typeof cwd === 'string' && cwd.trim())
      return { mode: a.mode, title, cwd }
  }
}
function snapshot(s: WorkSession) {
  return 'params' in s ? profile({ mode: s.protocol, ...s.params } as Profile) :
    profile({ mode: s.protocol, title: s.title, cwd: s.cwd })
}
function identityProfile(data: Profile | undefined) {
  if (!data || (data.mode !== 'TCP' && data.mode !== 'RTU') || data.role !== 'slave') return data
  const copy: Record<string, unknown> = { ...data }
  delete copy.slaveInitialValues
  delete copy.slaveAliases
  delete copy.slaveResponse
  delete copy.slaveRows
  delete copy.slaveHideAlias
  delete copy.slavePlcAddresses
  delete copy.slaveAddressInCell
  return copy
}
export function sameProfile(s: WorkSession, saved: SavedSession) {
  return JSON.stringify(identityProfile(snapshot(s))) === JSON.stringify(identityProfile(profile(saved)))
}
export const historyName = (a: Profile) => a.mode === 'TCP'
  ? (a.role === 'slave' || a.role === 'server' ? '监听 ' + (a.localIp || '0.0.0.0') + ':' + a.localPort : a.ip + ':' + a.port)
  : a.mode === 'RTU' ? (a.role === 'slave' ? `${a.serial} #${a.slaveUnitId || '1'}` : a.serial) : a.title
export const historyDetail = (a: Profile) => a.mode === 'TCP'
  ? (a.role === 'slave' || a.role === 'server' ? 'TCP 从站' : 'TCP 主站')
  : a.mode === 'RTU'
    ? (a.role === 'slave' ? 'RTU 从站' : 'RTU 主站')
    : shortDirectory(a.cwd)
export function historyTime(opened: number) {
  const d = new Date(opened)
  const pad = (n: number) => String(n).padStart(2, '0')
  const date = d.toDateString() === new Date().toDateString() ? '' : (d.getMonth() + 1) + '月' + d.getDate() + '日 '
  return date + pad(d.getHours()) + ':' + pad(d.getMinutes())
}

export class SessionHistory {
  rows: SavedSession[] = []
  constructor(private readonly storage?: Pick<Storage, 'getItem' | 'setItem'>) {
    try {
      const list = JSON.parse((storage ?? localStorage).getItem(key) || '[]')
      if (!Array.isArray(list)) return
      for (const item of list.slice(0, 30)) {
        const data = profile(item)
        if (data && Number.isFinite(item.opened) && Number.isFinite(new Date(item.opened).valueOf()))
          this.rows.push({ ...data, opened: item.opened })
      }
      this.rows.sort((a, b) => b.opened - a.opened)
    } catch { /* Storage can be disabled. Active sessions remain available. */ }
  }
  record(s: WorkSession) {
    const data = snapshot(s)
    if (!data) return
    this.rows = [{ ...data, opened: Date.now() }, ...this.rows.filter(a => !sameProfile(s, a))].slice(0, 30)
    try { (this.storage ?? localStorage).setItem(key, JSON.stringify(this.rows)) } catch { /* memory only */ }
  }
}
