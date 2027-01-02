import { appendEvent, type Round } from './transactions'
import type { Call, LinkEvent, LinkInfo, PeerInfo, SlaveAlias, SlaveArea, SlaveAreaWindow, SlaveCell, SlaveConfig, SlaveResponseSettings, SlaveSnapshot, Status } from './bridge'
import { bytesToHex, decodeFormat, isFormatEmpty, type ConversionFormat } from './conversion'
import { getMessageTableState, matchesRound } from './messageTable'
import { newMonitor } from './monitor'
import { beginSeries, finishRound, recordSeriesWrite, running, stopSeries, type Series } from './series'
import { destination, isServer, isSlave, stillSelected, targetIssue, type Destination } from './targets'
export { isServer, isSlave } from './targets'

export type Protocol = 'TCP' | 'RTU'
export type SessionRole = 'client' | 'slave'
export type TcpRole = SessionRole | 'server'
export type ChecksumMode = 'none' | 'crc' | 'ccitt16' | 'crc32' | '0-add8' | 'add8' | 'xor8' | 'add16'
export const checksumOptions: { id: ChecksumMode, label: string, short: string, desc: string, bytes: number }[] = [
  { id: 'none', label: 'None', short: 'CRC', desc: '不追加校验', bytes: 0 },
  { id: 'crc', label: 'ModbusCRC16', short: 'CRC', desc: 'CRC-16/MODBUS（2 字节）', bytes: 2 },
  { id: 'ccitt16', label: 'CCITT-CRC16', short: 'CCITT', desc: 'CRC-16/CCITT 0x1021（2 字节）', bytes: 2 },
  { id: 'crc32', label: 'CRC32', short: 'CRC32', desc: 'IEEE 802.3（4 字节）', bytes: 4 },
  { id: '0-add8', label: '0-ADD8', short: '0-ADD8', desc: '8 位补码和 / LRC（1 字节）', bytes: 1 },
  { id: 'add8', label: 'ADD8', short: 'ADD8', desc: '8 位累加和（1 字节）', bytes: 1 },
  { id: 'xor8', label: 'XOR8', short: 'XOR8', desc: '8 位异或 / BCC（1 字节）', bytes: 1 },
  { id: 'add16', label: 'ADD16', short: 'ADD16', desc: '16 位累加和（2 字节）', bytes: 2 },
]
export const functions = ['读线圈', '读离散输入', '读保持寄存器', '读输入寄存器', '写单个线圈', '写单个保持寄存器']
export type Connection = ReturnType<typeof parameters>
export type ConnectionKey = keyof Connection
export const parameters = (sessionCount = 0) => ({
  role: 'client' as TcpRole,
  ip: '192.168.1.' + (20 + sessionCount % 235), port: '502',
  localIp: '', localPort: '',
  serial: '', speed: '9600', bits: '8', parity: '无', stop: '1', dtr: false, rts: false,
  slaveUnitId: '1',
  slaveCoilsStart: '0', slaveCoilsQuantity: '100',
  slaveDiscreteInputsStart: '0', slaveDiscreteInputsQuantity: '100',
  slaveHoldingRegistersStart: '0', slaveHoldingRegistersQuantity: '100',
  slaveInputRegistersStart: '0', slaveInputRegistersQuantity: '100',
  slaveInitialValues: [] as SlaveCell[],
  slaveAliases: [] as SlaveAlias[],
  slaveResponse: { mode: 'Normal', delayMilliseconds: 0 } as SlaveResponseSettings,
  slaveRows: '20',
  slaveHideAlias: false,
  slavePlcAddresses: false,
  slaveAddressInCell: true,
})
export type Issue = { key: ConnectionKey, message: string }
function validIpv4(ip: string) {
  const octets = ip.split('.')
  return octets.length === 4 && octets.every(n => /^(0|[1-9]\d{0,2})$/.test(n) && +n <= 255)
}
function validPort(port: string) {
  return /^\d+$/.test(port) && +port >= 1 && +port <= 65535
}
function validRange(text: string, min: number, max: number) {
  return /^\d+$/.test(text.trim()) && +text.trim() >= min && +text.trim() <= max
}
export function slaveWindows(p: Connection) {
  return {
    coils: { start: +p.slaveCoilsStart, quantity: +p.slaveCoilsQuantity },
    discreteInputs: { start: +p.slaveDiscreteInputsStart, quantity: +p.slaveDiscreteInputsQuantity },
    holdingRegisters: { start: +p.slaveHoldingRegistersStart, quantity: +p.slaveHoldingRegistersQuantity },
    inputRegisters: { start: +p.slaveInputRegistersStart, quantity: +p.slaveInputRegistersQuantity },
  }
}
function insideWindow(cell: SlaveCell, window: SlaveAreaWindow) {
  return cell.address >= window.start && cell.address < window.start + window.quantity
}
export function buildSlaveConfig(p: Connection): SlaveConfig {
  const areas = slaveWindows(p)
  const initialValues = (p.slaveInitialValues ?? []).filter(cell => insideWindow(cell, areas[cell.area]))
  const delay = p.slaveResponse?.delayMilliseconds
  const validDelay = typeof delay === 'number' && Number.isInteger(delay) && delay >= 0 && delay <= 10000 ? delay : 0
  return {
    unitId: +p.slaveUnitId,
    areas,
    initialValues,
    response: {
      mode: p.slaveResponse?.mode ?? 'Normal',
      delayMilliseconds: validDelay,
    },
  }
}
function validateSlaveFields(protocol: Protocol, p: Connection): Issue | null {
  const minUnit = protocol === 'RTU' ? 1 : 0
  const maxUnit = protocol === 'RTU' ? 247 : 255
  if (!validRange(p.slaveUnitId, minUnit, maxUnit))
    return { key: 'slaveUnitId', message: `站号范围为 ${minUnit} 至 ${maxUnit}` }
  const areas: { start: keyof Connection, quantity: keyof Connection, label: string }[] = [
    { start: 'slaveCoilsStart', quantity: 'slaveCoilsQuantity', label: '线圈' },
    { start: 'slaveDiscreteInputsStart', quantity: 'slaveDiscreteInputsQuantity', label: '离散输入' },
    { start: 'slaveHoldingRegistersStart', quantity: 'slaveHoldingRegistersQuantity', label: '保持寄存器' },
    { start: 'slaveInputRegistersStart', quantity: 'slaveInputRegistersQuantity', label: '输入寄存器' },
  ]
  for (const item of areas) {
    const startText = String(p[item.start])
    const quantityText = String(p[item.quantity])
    if (!validRange(startText, 0, 65535))
      return { key: item.start, message: `${item.label}起始地址范围为 0 至 65535` }
    if (!validRange(quantityText, 1, 65536))
      return { key: item.quantity, message: `${item.label}数量范围为 1 至 65536` }
    if (+startText.trim() + +quantityText.trim() > 65536)
      return { key: item.quantity, message: `${item.label}起始地址加数量不能超过 65536` }
  }
  const response = p.slaveResponse
  if (response?.mode === 'Delay') {
    const delay = response.delayMilliseconds
    if (typeof delay !== 'number' || !Number.isInteger(delay) || delay < 0 || delay > 10000)
      return { key: 'slaveResponse', message: '延迟回复范围为 0 至 10000 毫秒' }
  }
  return null
}
export function validate(protocol: Protocol, p: Connection): Issue | null {
  if (protocol === 'RTU') {
    if (!p.serial) return { key: 'serial', message: '请选择串口' }
    if (p.role === 'slave') return validateSlaveFields(protocol, p)
    return null
  }
  if (p.role === 'server' || p.role === 'slave') {
    if (p.localIp.trim() && !validIpv4(p.localIp.trim()))
      return { key: 'localIp', message: '请输入有效的本地 IPv4 地址' }
    if (!validPort(p.localPort.trim()))
      return { key: 'localPort', message: '本地端口范围为 1 至 65535' }
    if (p.role === 'slave') return validateSlaveFields(protocol, p)
    return null
  }
  if (!validIpv4(p.ip)) return { key: 'ip', message: '请输入有效的 IPv4 地址' }
  if (!validPort(p.port)) return { key: 'port', message: '端口范围为 1 至 65535' }
  if (p.localIp.trim() && !validIpv4(p.localIp.trim()))
    return { key: 'localIp', message: '请输入有效的本地 IPv4 地址' }
  if (p.localPort.trim() && !validPort(p.localPort.trim()))
    return { key: 'localPort', message: '本地端口范围为 1 至 65535' }
  return null
}
export interface FrameFields {
  unit: string
  station: string
  fn: string
  addr: string
  qty: string
  coil: string
  value: string
  tid: number
}
export type Preview = {
  hex: string, length: number, fields: FrameFields | null, error: string | null, invalidField: string | null
}
export type DraftKind = 'raw' | Exclude<ChecksumMode, 'none'> | 'decode' | 'build'
const newForm = (fn: string): FrameFields => ({
  unit: '1', station: '1', fn, addr: '0', qty: '2', coil: '', value: '', tid: 1,
})
const selection = () => ({ start: 0, end: 0, scroll: 0 })
export type Session = ReturnType<typeof newSession>
export function newSession(id: string, protocol: Protocol, params: Connection) {
  return {
    id, protocol, params: { ...params, slaveInitialValues: (params.slaveInitialValues ?? []).map(cell => ({ ...cell })), slaveAliases: (params.slaveAliases ?? []).map(item => ({ ...item })), slaveResponse: { ...params.slaveResponse } }, generation: 0, opening: false, disconnecting: false,
    localAddress: '', remoteAddress: '', peers: [] as PeerInfo[], targetPeer: '',
    slave: null as SlaveSnapshot | null, slaveHeight: 560, slaveChanged: {} as Record<string, number>,
    issue: null as Issue | null, linkError: '', openFailed: false, busy: false, closed: false,
    raw: '', sendFormat: 'HEX' as ConversionFormat, assisted: false, editingHex: false, frame: '', touched: false,
    autoCRC: false, checksum: 'none' as ChecksumMode, lastChecksum: 'crc' as Exclude<ChecksumMode, 'none'>, series: null as Series | null, librarySending: false,
    reading: newForm('3'), writing: newForm('5'), write: false, tid: 1,
    version: 0, preview: null as Preview | null, validating: false, invalid: '', error: '',
    connectedAt: 0, height: 64, rawSelection: selection(),
    rounds: [] as Round[], nextRound: 0, logSeq: 0, rows: [] as LinkEvent[], monitor: newMonitor(), monitorLink: '', tx: 0, rx: 0, result: '' as Status | 'waiting', resultNote: '',
    scroll: 0, panelScroll: 0, follow: true, unread: false
  }
}

export const activeForm = (s: Session) => s.write ? s.writing : s.reading
export const modeLabel = (s: Pick<Session, 'protocol' | 'params'>) =>
  `${s.protocol} ${isSlave(s) ? '从站' : '主站'}`
export const endpoint = (s: Session) => s.protocol === 'TCP'
  ? (isServer(s)
      ? '监听 ' + (s.params.localIp || '0.0.0.0') + ':' + (s.params.localPort || '—')
      : (s.params.ip || '—') + ':' + (s.params.port || '—'))
  : (isSlave(s) && s.params.serial ? `${s.params.serial} #${s.params.slaveUnitId || '1'}` : s.params.serial || '—')
export const localSummary = (s: Session) => {
  if (s.protocol !== 'TCP') return s.params.serial || '—'
  if (s.localAddress) return s.localAddress
  if (isServer(s)) return (s.params.localIp || '0.0.0.0') + ':' + (s.params.localPort || '—')
  const ip = s.params.localIp || '自动'
  const port = s.params.localPort || '自动'
  return ip === '自动' && port === '自动' ? '自动分配' : ip + ':' + port
}
export const remoteSummary = (s: Session) => {
  if (s.protocol !== 'TCP') return ''
  if (isServer(s)) {
    if (!s.generation) return '等待监听'
    return s.peers.length ? `${s.peers.length} 个主站` : '等待主站连接'
  }
  return s.remoteAddress || ((s.params.ip || '—') + ':' + (s.params.port || '—'))
}
export const linkIndicator = (s: Session) => s.opening || s.disconnecting ? 'pending'
  : s.linkError ? 'error' : s.generation ? 'online' : 'offline'
export const compactName = (name: string) => name.length > 18 ? name.slice(0, 8) + '…' + name.slice(-8) : name
export function linkStatus(s: Session) {
  if (isServer(s)) {
    if (s.opening) return '正在启动'
    if (s.generation) return s.peers.length ? `监听中（${s.peers.length}）` : '等待主站'
    if (s.openFailed) return '监听失败'
    return '未监听'
  }
  const tcp = s.protocol === 'TCP'
  if (s.opening) return tcp ? '连接中' : '正在打开'
  if (s.generation) return tcp ? '已连接' : '串口已打开'
  if (s.openFailed && tcp) return '连接失败'
  return tcp ? '未连接' : '串口未打开'
}

const ready = (s: Session) => !isSlave(s) && !!s.generation && !targetIssue(s) &&
  !s.disconnecting && !s.busy && !s.closed && !s.validating && !s.error && !!s.preview?.length
export const canSend = (s: Session) => !running(s) && ready(s)
export const activeChecksum = (s: Pick<Session, 'autoCRC' | 'checksum'>): ChecksumMode =>
  s.checksum !== 'none' ? s.checksum : s.autoCRC ? 'crc' : 'none'
export function inputKind(s: Session): DraftKind {
  if (s.assisted) return s.editingHex ? 'decode' : 'build'
  const mode = activeChecksum(s)
  return mode === 'none' ? 'raw' : mode
}
export function sendTip(s: Session) {
  if (s.error) return s.error
  if (s.busy) return '等待回复'
  if (!s.generation) return isServer(s) ? '请先启动监听' : s.protocol === 'TCP' ? '请先连接' : '请先打开串口'
  const issue = targetIssue(s)
  if (issue) return issue
  if (!s.assisted && isFormatEmpty(s.sendFormat, s.raw))
    return s.sendFormat === 'HEX' ? '请输入十六进制报文' : `请输入 ${s.sendFormat} 报文`
  return '发送'
}

export function describe(error: unknown) {
  return error instanceof Error ? error.message : '操作失败，请重试'
}

export class Controller {
  constructor(readonly call: Call) {}

  async connect(s: Session) {
    stopSeries(s)
    if (s.opening || s.disconnecting || s.busy || s.closed) return
    s.linkError = ''
    s.openFailed = false
    s.issue = null
    if (s.generation) {
      s.disconnecting = true
      try {
        await this.call('disconnect', s.id, { generation: s.generation })
        s.generation = 0
        s.localAddress = ''
        s.remoteAddress = ''
        s.peers = []
        s.targetPeer = ''
        s.result = ''
      } catch (error) { s.linkError = describe(error) }
      finally { s.disconnecting = false }
      return
    }
    s.issue = validate(s.protocol, s.params)
    if (s.issue) return
    const p = s.params
    const client = s.protocol === 'TCP' && p.role === 'client'
    const endpoint = { protocol: s.protocol, ip: client ? p.ip : '', port: client ? +p.port : 0, serial: p.serial,
      speed: +p.speed, bits: +p.bits, parity: p.parity, stop: +p.stop, dtr: p.dtr, rts: p.rts,
      role: p.role, localIp: p.localIp.trim(), localPort: s.protocol === 'TCP' ? +p.localPort : 0 }
    const monitorLink = s.protocol === 'TCP'
      ? `TCP:${p.ip}:${p.port}`
      : `RTU:${p.serial}:${p.speed}:${p.bits}:${p.parity}:${p.stop}`
    s.opening = true
    try {
      if (isSlave(s)) {
        await this.syncSlaveConfig(s)
      }
      const generation = await this.call<number>('open', s.id, { endpoint })
      if (!s.closed) {
        if (!isSlave(s) && s.monitorLink !== monitorLink) {
          s.monitor = newMonitor()
          s.monitorLink = monitorLink
        }
        s.generation = generation
        s.connectedAt = Date.now()
        s.result = ''
        s.localAddress = ''
        s.remoteAddress = ''
        s.peers = []
        s.targetPeer = ''
        try {
          const info = await this.call<LinkInfo>('linkInfo', s.id, { generation })
          if (!s.closed && s.generation === generation && info) {
            s.localAddress = info.local || ''
            s.remoteAddress = info.remote || ''
            s.peers = info.peers || []
            s.targetPeer = s.peers.length === 1 ? s.peers[0].id : ''
          }
        } catch { /* Info query is best-effort if link already closed. */ }
      }
    } catch (error) { s.openFailed = true; s.linkError = describe(error) }
    finally { s.opening = false }
  }

  async syncSlaveConfig(s: Session) {
    if (s.closed) return null
    const snapshot = await this.call<SlaveSnapshot>('slaveConfig', s.id, { slave: buildSlaveConfig(s.params) })
    if (!s.closed && snapshot) {
      s.slave = snapshot
      s.slaveChanged = {}
    }
    return snapshot
  }

  async syncSlaveResponse(s: Session) {
    if (s.closed) return null
    const snapshot = await this.call<SlaveSnapshot>('slaveResponse', s.id, { slave: buildSlaveConfig(s.params) })
    if (!s.closed && snapshot) s.slave = snapshot
    return snapshot
  }

  async loadSlaveState(s: Session) {
    if (s.closed) return null
    const snapshot = await this.call<SlaveSnapshot>('slaveState', s.id)
    if (!s.closed && snapshot) s.slave = snapshot
    return snapshot
  }

  async editSlaveValues(s: Session, edits: SlaveCell[], persistInitial = true) {
    if (s.closed || !edits.length) return null
    const snapshot = await this.call<SlaveSnapshot>('slaveEdit', s.id, { edits, persistInitial })
    if (!s.closed && snapshot) {
      s.slave = snapshot
      if (persistInitial) {
        const map = new Map<string, SlaveCell>()
        for (const item of s.params.slaveInitialValues ?? [])
          map.set(`${item.area}:${item.address}`, item)
        for (const edit of edits) {
          const key = `${edit.area}:${edit.address}`
          if (edit.value === 0) map.delete(key)
          else map.set(key, { ...edit })
        }
        s.params.slaveInitialValues = [...map.values()]
      }
    }
    return snapshot
  }

  async resetSlave(s: Session) {
    if (s.closed) return null
    const snapshot = await this.call<SlaveSnapshot>('slaveReset', s.id)
    if (!s.closed && snapshot) {
      s.slave = snapshot
      s.slaveChanged = {}
    }
    return snapshot
  }

  receiveSlave(s: Session, snapshot: SlaveSnapshot) {
    if (s.closed) return
    const prev = s.slave
    if (prev) {
      const now = Date.now()
      const areas: SlaveArea[] = ['coils', 'discreteInputs', 'holdingRegisters', 'inputRegisters']
      for (const area of areas) {
        const oldArr = prev[area]
        const newArr = snapshot[area]
        const start = snapshot.areas[area]?.start ?? 0
        const sameWindow = prev.areas?.[area]?.start === start && oldArr.length === newArr.length
        for (let i = 0; i < newArr.length; i++) {
          if (sameWindow && oldArr[i] !== newArr[i]) s.slaveChanged[`${area}:${start + i}`] = now
        }
      }
    }
    s.slave = snapshot
  }

  async setSignals(s: Session, dtr: boolean, rts: boolean) {
    if (s.protocol !== 'RTU' || !s.generation || s.opening || s.disconnecting || s.closed) return false
    s.linkError = ''
    try {
      await this.call('signals', s.id, { generation: s.generation, dtr, rts })
      if (!s.closed) { s.params.dtr = dtr; s.params.rts = rts }
      return true
    } catch (error) {
      s.linkError = describe(error)
      return false
    }
  }

  // A revision travels all the way to the native send gate. A late edit result
  // may never replace the latest text, target or validation state.
  async validateDraft(s: Session, kind: DraftKind = inputKind(s)) {
    if (s.busy || s.closed) return
    const version = ++s.version
    s.validating = true
    s.preview = null
    s.error = ''
    s.invalid = ''
    if (kind === 'build') s.frame = ''
    let text = kind === 'decode' ? s.frame : s.raw
    if (kind !== 'build' && kind !== 'decode' && s.sendFormat !== 'HEX') {
      if (isFormatEmpty(s.sendFormat, s.raw)) {
        if (s.touched) {
          s.error = `请输入 ${s.sendFormat} 报文`
          s.invalid = 'raw'
        }
        s.validating = false
        return
      }
      try { text = bytesToHex(decodeFormat(s.sendFormat, s.raw)) }
      catch (error) {
        s.error = describe(error)
        s.invalid = 'raw'
        s.validating = false
        return
      }
    }
    const args = kind === 'build'
      ? { fields: { ...activeForm(s), tid: s.tid } }
      : { text }
    try {
      const result = await this.call<Preview>('preview', s.id, { version, kind, ...args })
      if (s.closed || version !== s.version) return
      if (result.error) {
        if (kind !== 'build' && kind !== 'decode' && !s.touched && !s.raw.trim()) return
        s.error = result.error
        s.invalid = kind === 'decode' ? 'frame' : result.invalidField || 'raw'
        return
      }
      if (kind === 'decode' && result.fields) {
        const f = result.fields
        s.write = +f.fn >= 5
        const form = activeForm(s)
        // Preserve independent read/write drafts and the inactive 05 or 06 value.
        Object.assign(form, { unit: f.unit, station: f.station, fn: f.fn, addr: f.addr })
        if (!s.write) form.qty = f.qty
        else if (f.fn === '5') form.coil = f.coil
        else form.value = f.value
        if (s.protocol === 'TCP') s.tid = f.tid
      }
      if (kind === 'build') s.frame = result.hex
      s.preview = result
    } catch (error) {
      if (version === s.version) s.error = describe(error)
    } finally {
      if (version === s.version) s.validating = false
    }
  }

  async send(s: Session) {
    if (canSend(s)) await this.dispatch(s)
  }

  startSeries(s: Session, interval: number, total: number, continuous = false) {
    return beginSeries(s, interval, total, () => { void this.dispatch(s) }, continuous)
  }

  // A library send uses its own verified raw revision. The editor stays untouched.
  async sendLibrary(s: Session, hex: string, generation: number, active: () => boolean, saved = destination(s)) {
    if (!active() || !generation || generation !== s.generation || !stillSelected(s, saved) ||
        s.disconnecting || s.closed || s.busy || running(s) || s.validating) return
    s.librarySending = true
    await this.dispatch(s, hex, generation, active, saved)
  }

  private async dispatch(s: Session, packet?: string, generation = s.generation, active = () => true,
    saved: Destination | undefined = running(s) ? s.series?.destination : destination(s)) {
    if (packet === undefined && !ready(s)) return
    const version = packet === undefined ? s.version : ++s.version
    s.busy = true
    s.resultNote = ''
    s.result = 'waiting'
    try {
      if (packet !== undefined) {
        const check = await this.call<Preview>('preview', s.id, { version, kind:'raw', text:packet })
        if (check.error || !check.length || check.hex !== packet) throw Error(check.error || '请核对报文')
        if (generation === s.generation && !stillSelected(s, saved)) throw Error('主站已变更，请重新确认')
        if (!active() || generation !== s.generation || s.closed || s.disconnecting || !s.busy ||
            version !== s.version || running(s)) {
          if (!s.closed && version === s.version) {
            s.busy = false
            s.librarySending = false
            s.result = ''
            s.resultNote = ''
            await this.validateDraft(s)
          }
          return
        }
      }
      await this.call('send', s.id, { generation, version, text: packet ?? s.preview!.hex, ...saved })
      if (isServer(s) && !s.closed && version === s.version) {
        s.busy = false
        s.librarySending = false
        if (s.result === 'waiting') s.result = ''
        const validated = this.validateDraft(s)
        void finishRound(s, validated, () => { void this.dispatch(s) }, true)
      }
    } catch (error) {
      if (s.closed || version !== s.version) return
      s.busy = false
      s.librarySending = false
      s.result = 'failed'
      s.resultNote = describe(error)
      stopSeries(s, 'failed')
      if (s.series) s.series.pending = false
      await this.validateDraft(s)
    }
  }

  receive(s: Session, generation: number, event: LinkEvent) {
    if (s.closed || generation !== s.generation || !generation) return
    if (event.type === 'peers') {
      const first = !s.peers.length
      s.peers = event.peers ?? []
      if (first && s.peers.length === 1) s.targetPeer = s.peers[0].id
      else if (targetIssue(s)) s.targetPeer = ''
      if (running(s) && !stillSelected(s, s.series?.destination)) stopSeries(s)
      return
    }
    if (event.type === 'closed') {
      stopSeries(s)
      s.generation = 0
      s.localAddress = ''
      s.remoteAddress = ''
      s.peers = []
      s.targetPeer = ''
      s.openFailed = false
      s.linkError = event.note
      const last = s.rounds.at(-1)
      if (last?.state === '等待') last.state = '失败'
      // EOF ends the wait. Only a write error can label a request as failed.
      if (s.busy) { s.result = ''; s.resultNote = '' }
    } else {
      const shifted = appendEvent(s, event)
      const table = getMessageTableState(s)
      if (shifted && table.picked.length)
        table.picked = table.picked.map(index => index - shifted).filter(index => index >= 0)
      if (!s.follow && matchesRound(table, s.rounds.at(-1)!, event)) s.unread = true
      if (event.type === 'tx') { s.tx++; recordSeriesWrite(s, event.hex) }
      if (event.type === 'rx') s.rx++
      if (event.status) {
        s.result = event.status
        // A write reminder belongs to the success indicator. A row note is
        // reserved for device exceptions, ambiguous data and failed requests.
        s.resultNote = event.status === 'reply'
          ? (!s.librarySending && s.assisted && s.write ? '收到回复，可手动读取核对' : '')
          : event.status === 'sent' ? '' : event.note
      }
    }
    if (event.type === 'tx' && !s.librarySending && s.assisted && s.preview?.hex === event.hex) {
      s.editingHex = false
      if (s.protocol === 'TCP') s.tid = (s.tid + 1) & 0xffff
    }
    if (!isServer(s) && event.status && s.busy) {
      s.busy = false
      s.librarySending = false
      const validated = this.validateDraft(s)
      void finishRound(s, validated, () => { void this.dispatch(s) })
    }
  }
}
