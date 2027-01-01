import type { SlaveArea, SlaveCell, SlaveDataArea, SlaveDataRule, SlaveDataRuleKind, SlaveResponseMode, SlaveResponsePolicy } from './bridge'
import { parameters, validate, type TcpRole } from './model'
import { shortDirectory } from './terminal'
import type { WorkSession } from './workspace'

interface SlaveProfileFields {
  slaveUnitId?: string
  slaveCoils?: string
  slaveDiscreteInputs?: string
  slaveHoldingRegisters?: string
  slaveInputRegisters?: string
  slaveInitialValues?: SlaveCell[]
  slaveDataRules?: SlaveDataRule[]
  slaveResponse?: SlaveResponsePolicy
}
type Profile =
  ({ mode: 'TCP', role?: TcpRole, ip: string, port: string, localIp?: string, localPort?: string } & SlaveProfileFields) |
  ({ mode: 'RTU', role?: TcpRole, serial: string, speed: string, bits: string, parity: string, stop: string, dtr?: boolean, rts?: boolean } & SlaveProfileFields) |
  { mode: 'PowerShell' | 'CMD', title: string, cwd: string }
export type SavedSession = Profile & { opened: number }
const key = 'FrameBack.sessionHistory.v1'
const validAreas: SlaveArea[] = ['coils', 'discreteInputs', 'holdingRegisters', 'inputRegisters']

const validDataAreas: SlaveDataArea[] = ['Coils', 'DiscreteInputs', 'HoldingRegisters', 'InputRegisters']
const validRuleKinds: SlaveDataRuleKind[] = ['Increment', 'Random', 'Toggle']
const validResponseModes: SlaveResponseMode[] = ['Normal', 'Delay', 'Silent', 'Exception']
const dataAreaToCellArea: Record<SlaveDataArea, SlaveArea> = {
  Coils: 'coils',
  DiscreteInputs: 'discreteInputs',
  HoldingRegisters: 'holdingRegisters',
  InputRegisters: 'inputRegisters',
}
function integer(raw: unknown, min: number, max: number, fallback: number) {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= min && raw <= max ? raw : fallback
}
function sanitizeDataRules(raw: unknown, sizes: Record<SlaveArea, number>): SlaveDataRule[] {
  if (!Array.isArray(raw)) return []
  const rules: SlaveDataRule[] = []
  for (const item of raw.slice(0, 32)) {
    if (!item || typeof item !== 'object') continue
    const value = item as Record<string, unknown>
    const area = value.area as SlaveDataArea
    if (!validDataAreas.includes(area)) continue
    const kind = value.kind as SlaveDataRuleKind
    if (!validRuleKinds.includes(kind)) continue
    const bit = area === 'Coils' || area === 'DiscreteInputs'
    if (bit ? kind === 'Increment' : kind === 'Toggle') continue
    const startAddress = integer(value.startAddress, 0, 65535, -1)
    const endAddress = integer(value.endAddress, 0, 65535, -1)
    const intervalMs = integer(value.intervalMs, 50, 60000, -1)
    const step = integer(value.step, 1, 65535, 1)
    const minValue = integer(value.minValue, 0, 65535, 0)
    const maxValue = integer(value.maxValue, 0, 65535, 65535)
    const seed = integer(value.seed, 0, 2147483647, 1)
    if (startAddress < 0 || endAddress < startAddress || endAddress >= sizes[dataAreaToCellArea[area]] ||
        intervalMs < 0 || minValue > maxValue) continue
    rules.push({ area, startAddress, endAddress, kind, intervalMs, step, minValue, maxValue, seed })
  }
  return rules
}
function sanitizeResponse(raw: unknown): SlaveResponsePolicy {
  const value = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const mode = validResponseModes.includes(value.mode as SlaveResponseMode) ? value.mode as SlaveResponseMode : 'Normal'
  return {
    mode,
    delayMilliseconds: integer(value.delayMilliseconds, 0, 10000, 0),
    exceptionCode: integer(value.exceptionCode, 1, 11, 2),
    writeProtect: value.writeProtect === true,
  }
}

function sanitizeInitialValues(raw: unknown, sizes: Record<SlaveArea, number>): SlaveCell[] {
  if (!Array.isArray(raw)) return []
  const map = new Map<string, SlaveCell>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const { area, address, value } = item as Record<string, unknown>
    if (typeof area !== 'string' || !validAreas.includes(area as SlaveArea)) continue
    const typedArea = area as SlaveArea
    if (typeof address !== 'number' || !Number.isInteger(address) || address < 0 || address >= sizes[typedArea]) continue
    const maxVal = typedArea === 'coils' || typedArea === 'discreteInputs' ? 1 : 65535
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > maxVal) continue
    if (value === 0) map.delete(`${typedArea}:${address}`)
    else map.set(`${typedArea}:${address}`, { area: typedArea, address, value })
  }
  return [...map.values()].sort((a, b) => a.area.localeCompare(b.area) || a.address - b.address)
}

function slaveFields(a: SlaveProfileFields): Required<SlaveProfileFields> {
  const defaults = parameters()
  const slaveUnitId = typeof a.slaveUnitId === 'string' && a.slaveUnitId.trim() ? a.slaveUnitId.trim() : defaults.slaveUnitId
  const slaveCoils = typeof a.slaveCoils === 'string' && a.slaveCoils.trim() ? a.slaveCoils.trim() : defaults.slaveCoils
  const slaveDiscreteInputs = typeof a.slaveDiscreteInputs === 'string' && a.slaveDiscreteInputs.trim() ? a.slaveDiscreteInputs.trim() : defaults.slaveDiscreteInputs
  const slaveHoldingRegisters = typeof a.slaveHoldingRegisters === 'string' && a.slaveHoldingRegisters.trim() ? a.slaveHoldingRegisters.trim() : defaults.slaveHoldingRegisters
  const slaveInputRegisters = typeof a.slaveInputRegisters === 'string' && a.slaveInputRegisters.trim() ? a.slaveInputRegisters.trim() : defaults.slaveInputRegisters
  const sizes: Record<SlaveArea, number> = {
    coils: +slaveCoils || 0,
    discreteInputs: +slaveDiscreteInputs || 0,
    holdingRegisters: +slaveHoldingRegisters || 0,
    inputRegisters: +slaveInputRegisters || 0,
  }
  return {
    slaveUnitId,
    slaveCoils,
    slaveDiscreteInputs,
    slaveHoldingRegisters,
    slaveInputRegisters,
    slaveInitialValues: sanitizeInitialValues(a.slaveInitialValues, sizes),
    slaveDataRules: sanitizeDataRules(a.slaveDataRules, sizes),
    slaveResponse: sanitizeResponse(a.slaveResponse),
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
  delete copy.slaveDataRules
  delete copy.slaveResponse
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
