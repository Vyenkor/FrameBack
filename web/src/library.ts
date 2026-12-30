import { reactive } from 'vue'
import { byteOrders, dataTypes, type ByteOrder, type DataType } from './dataTypes'
import { monitorConfigIssue } from './monitor'
import type { Connection } from './model'

export type MonitorRowConfig = {
  enabled: boolean
  name: string
  target: string
  fn: '1' | '2' | '3' | '4'
  addr: string
  type: DataType
  order: ByteOrder
  scale: string
  unit: string
}
export type MonitorTemplate = { id: string, name: string, interval: string, rows: MonitorRowConfig[] }
export type MessagePreset = { id: string, name: string, hex: string }
export type DeviceSessionPreset = { id: string, name: string, mode: 'TCP' | 'RTU', params: Connection }
export type TerminalSessionPreset = { id: string, name: string, mode: 'PowerShell' | 'CMD', cwd: string }
export type SessionPreset = DeviceSessionPreset | TerminalSessionPreset
export type SessionPresetInput = Omit<DeviceSessionPreset, 'id'> | Omit<TerminalSessionPreset, 'id'>
export const isDevicePreset = (preset: SessionPreset): preset is DeviceSessionPreset => 'params' in preset
export type LibraryState = {
  version: 1
  sessions: SessionPreset[]
  messages: MessagePreset[]
  monitors: MonitorTemplate[]
}

const key = 'FrameBack.library.v1'
const empty = (): LibraryState => ({ version: 1, sessions: [], messages: [], monitors: [] })
const id = () => crypto.randomUUID?.() ?? Date.now().toString(36) + Math.random().toString(36).slice(2)
const cleanName = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 60) : ''
const cleanText = (value: unknown, max = 120) => typeof value === 'string' ? value.trim().slice(0, max) : ''

function validHex(hex: string) {
  return /^[0-9A-Fa-f]{2}( [0-9A-Fa-f]{2})*$/.test(hex)
}
function monitorRow(value: unknown): MonitorRowConfig | undefined {
  if (!value || typeof value !== 'object') return
  const row = value as Record<string, unknown>
  const fn = String(row.fn ?? '')
  const type = String(row.type ?? '')
  const order = String(row.order ?? '')
  const target = cleanText(row.target, 12)
  const addr = cleanText(row.addr, 12)
  const scale = cleanText(row.scale || '1', 24)
  if (!['1','2','3','4'].includes(fn) || !(type in dataTypes) || !(order in byteOrders)) return
  if (!/^\d+$/.test(target) || !/^\d+$/.test(addr) || !Number.isFinite(Number(scale))) return
  const config = {
    enabled: row.enabled !== false,
    name: cleanText(row.name, 60),
    target,
    fn: fn as MonitorRowConfig['fn'],
    addr,
    type: type as DataType,
    order: order as ByteOrder,
    scale,
    unit: cleanText(row.unit, 24)
  }
  return monitorConfigIssue(config) ? undefined : config
}
function monitorTemplate(value: unknown): MonitorTemplate | undefined {
  if (!value || typeof value !== 'object') return
  const item = value as Record<string, unknown>
  const name = cleanName(item.name)
  const rows = Array.isArray(item.rows) ? item.rows.map(monitorRow).filter(Boolean) as MonitorRowConfig[] : []
  const interval = cleanText(item.interval || '1000', 12)
  const ms = Number(interval)
  if (!name || !rows.length || !Number.isInteger(ms) || ms < 200 || ms > 60000) return
  return { id: cleanText(item.id, 80) || id(), name, interval, rows: rows.slice(0, 500) }
}
function messagePreset(value: unknown): MessagePreset | undefined {
  if (!value || typeof value !== 'object') return
  const item = value as Record<string, unknown>
  const name = cleanName(item.name)
  const hex = cleanText(item.hex, 4000).toUpperCase()
  if (!name || !validHex(hex)) return
  return { id: cleanText(item.id, 80) || id(), name, hex }
}
function connection(value: unknown): Connection | undefined {
  if (!value || typeof value !== 'object') return
  const item = value as Record<string, unknown>
  const params = {
    ip: cleanText(item.ip, 40), port: cleanText(item.port, 12), serial: cleanText(item.serial, 24),
    speed: cleanText(item.speed, 12), bits: cleanText(item.bits, 4), parity: cleanText(item.parity, 4), stop: cleanText(item.stop, 4)
  }
  return params
}
function sessionPreset(value: unknown): SessionPreset | undefined {
  if (!value || typeof value !== 'object') return
  const item = value as Record<string, unknown>
  const name = cleanName(item.name)
  if (!name) return
  if (item.mode === 'TCP' || item.mode === 'RTU') {
    const params = connection(item.params)
    if (!params) return
    return { id: cleanText(item.id, 80) || id(), name, mode: item.mode, params }
  }
  if (item.mode === 'PowerShell' || item.mode === 'CMD') {
    const cwd = cleanText(item.cwd, 260)
    if (!cwd) return
    return { id: cleanText(item.id, 80) || id(), name, mode: item.mode, cwd }
  }
}

function sanitize(value: unknown): LibraryState {
  if (!value || typeof value !== 'object') return empty()
  const input = value as Record<string, unknown>
  if (input.version !== 1) return empty()
  return {
    version: 1,
    sessions: Array.isArray(input.sessions) ? input.sessions.map(sessionPreset).filter(Boolean) as SessionPreset[] : [],
    messages: Array.isArray(input.messages) ? input.messages.map(messagePreset).filter(Boolean) as MessagePreset[] : [],
    monitors: Array.isArray(input.monitors) ? input.monitors.map(monitorTemplate).filter(Boolean) as MonitorTemplate[] : []
  }
}
function load() {
  try {
    if (typeof localStorage === 'undefined') return empty()
    return sanitize(JSON.parse(localStorage.getItem(key) || 'null'))
  } catch { return empty() }
}
export const library = reactive(load())
function persist() {
  try { if (typeof localStorage !== 'undefined') localStorage.setItem(key, JSON.stringify(library)) } catch { /* memory only */ }
}

type Named = { id: string, name: string }
function upsert<T extends Named>(list: T[], item: T) {
  const index = list.findIndex(existing => existing.name === item.name)
  if (index >= 0) list.splice(index, 1, { ...item, id: list[index].id })
  else list.push(item)
  persist()
}
export function removePreset(kind: keyof Omit<LibraryState, 'version'>, itemId: string) {
  const list = library[kind] as Named[]
  const index = list.findIndex(item => item.id === itemId)
  if (index >= 0) list.splice(index, 1)
  persist()
}
export function saveSessionPreset(preset: SessionPresetInput) {
  const name = cleanName(preset.name)
  if (!name) throw new Error('请输入名称')
  upsert(library.sessions, { ...preset, name, id: id() } as SessionPreset)
}
export function saveMessagePreset(name: string, hex: string) {
  const clean = cleanName(name)
  const compact = hex.replace(/\s+/g, '').toUpperCase()
  const normalized = compact.match(/../g)?.join(' ') ?? ''
  if (!clean) throw new Error('请输入名称')
  if (compact.length % 2 || !validHex(normalized)) throw new Error('报文必须是完整字节')
  upsert(library.messages, { id: id(), name: clean, hex: normalized })
}
export function saveMonitorTemplate(name: string, interval: string, rows: MonitorRowConfig[]) {
  const clean = cleanName(name)
  if (!clean) throw new Error('请输入名称')
  const ms = Number(interval)
  if (!Number.isInteger(ms) || ms < 200 || ms > 60000) throw new Error('轮询间隔为 200 至 60000 毫秒')
  if (!rows.length) throw new Error('变量表为空')
  for (const row of rows) {
    const issue = monitorConfigIssue(row)
    if (issue) throw new Error((row.name || '地址 ' + row.addr) + '：' + issue)
  }
  const validRows = rows.map(monitorRow)
  if (validRows.some(row => !row)) throw new Error('变量表包含无效行')
  upsert(library.monitors, { id: id(), name: clean, interval, rows: validRows as MonitorRowConfig[] })
}

export function exportConfig() {
  return JSON.stringify(library, null, 2)
}
export function importConfig(text: string) {
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { throw new Error('配置文件不是有效 JSON') }
  if (!parsed || typeof parsed !== 'object' || (parsed as { version?: unknown }).version !== 1)
    throw new Error('配置文件版本不受支持')
  const incoming = sanitize(parsed)
  const counts = { sessions: incoming.sessions.length, messages: incoming.messages.length, monitors: incoming.monitors.length }
  if (!counts.sessions && !counts.messages && !counts.monitors) throw new Error('配置文件没有可导入内容')
  for (const item of incoming.sessions) upsert(library.sessions, item)
  for (const item of incoming.messages) upsert(library.messages, item)
  for (const item of incoming.monitors) upsert(library.monitors, item)
  persist()
  return counts
}
export function resetLibraryForTest(state: LibraryState = empty()) {
  library.sessions.splice(0, library.sessions.length, ...state.sessions)
  library.messages.splice(0, library.messages.length, ...state.messages)
  library.monitors.splice(0, library.monitors.length, ...state.monitors)
}
