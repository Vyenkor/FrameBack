import { appendEvent, type Round } from './transactions'
import type { Call, LinkEvent, Status } from './bridge'
import { getMessageTableState, matchesRound } from './messageTable'
import { beginSeries, finishRound, recordSeriesWrite, running, stopSeries, type Series } from './series'

export type Protocol = 'TCP' | 'RTU'
export const functions = ['读线圈', '读离散输入', '读保持寄存器', '读输入寄存器', '写单个线圈', '写单个保持寄存器']
export type Connection = ReturnType<typeof parameters>
export type ConnectionKey = keyof Connection
export const parameters = (sessionCount = 0) => ({
  ip: '192.168.1.' + (20 + sessionCount % 235), port: '502', serial: '', speed: '9600', bits: '8', parity: '无', stop: '1'
})
export type Issue = { key: ConnectionKey, message: string }
export function validate(protocol: Protocol, p: Connection): Issue | null {
  if (protocol === 'RTU') return p.serial ? null : { key: 'serial', message: '请选择串口' }
  const octets = p.ip.split('.')
  if (octets.length !== 4 || octets.some(n => !/^(0|[1-9]\d{0,2})$/.test(n) || +n > 255))
    return { key: 'ip', message: '请输入有效的 IPv4 地址' }
  if (!/^\d+$/.test(p.port) || +p.port < 1 || +p.port > 65535)
    return { key: 'port', message: '端口范围为 1 至 65535' }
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
export type DraftKind = 'raw' | 'crc' | 'decode' | 'build'
const newForm = (fn: string): FrameFields => ({
  unit: '1', station: '1', fn, addr: '0', qty: '2', coil: '', value: '', tid: 1,
})
const selection = () => ({ start: 0, end: 0, scroll: 0 })
export type Session = ReturnType<typeof newSession>
export function newSession(id: string, protocol: Protocol, params: Connection) {
  return {
    id, protocol, params: { ...params }, generation: 0, opening: false, disconnecting: false,
    issue: null as Issue | null, linkError: '', openFailed: false, busy: false, closed: false,
    raw: '', assisted: false, editingHex: false, frame: '', touched: false,
    autoCRC: false, series: null as Series | null, librarySending: false,
    reading: newForm('3'), writing: newForm('5'), write: false, tid: 1,
    version: 0, preview: null as Preview | null, validating: false, invalid: '', error: '',
    folded: { request: false },
    connectedAt: 0, height: 64, rawSelection: selection(),
    rounds: [] as Round[], rows: [] as LinkEvent[], tx: 0, rx: 0, result: '' as Status | 'waiting', resultNote: '',
    scroll: 0, panelScroll: 0, follow: true, unread: false
  }
}

export const activeForm = (s: Session) => s.write ? s.writing : s.reading
export const endpoint = (s: Session) => s.protocol === 'TCP'
  ? (s.params.ip || '—') + ':' + (s.params.port || '—') : s.params.serial || '—'
export const linkIndicator = (s: Session) => s.opening || s.disconnecting ? 'pending'
  : s.linkError ? 'error' : s.generation ? 'online' : 'offline'
export const compactName = (name: string) => name.length > 18 ? name.slice(0, 8) + '…' + name.slice(-8) : name
export function linkStatus(s: Session) {
  const tcp = s.protocol === 'TCP'
  if (s.opening) return tcp ? '连接中' : '正在打开'
  if (s.generation) return tcp ? '已连接' : '串口已打开'
  if (s.openFailed && tcp) return '连接失败'
  return tcp ? '未连接' : '串口未打开'
}

const ready = (s: Session) => !!s.generation && !s.disconnecting && !s.busy && !s.closed &&
  !s.validating && !s.error && !!s.preview?.length
export const canSend = (s: Session) => !running(s) && ready(s)
export const inputKind = (s: Session): DraftKind => !s.assisted ? (s.autoCRC ? 'crc' : 'raw') : s.editingHex ? 'decode' : 'build'
export function sendTip(s: Session) {
  if (s.error) return s.error
  if (s.busy) return '等待回复'
  if (!s.generation) return s.protocol === 'TCP' ? '请先连接' : '请先打开串口'
  if (!s.assisted && !s.raw.trim()) return '请输入十六进制报文'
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
        s.result = ''
      } catch (error) { s.linkError = describe(error) }
      finally { s.disconnecting = false }
      return
    }
    s.issue = validate(s.protocol, s.params)
    if (s.issue) return
    const p = s.params
    const endpoint = { protocol: s.protocol, ip: p.ip, port: +p.port, serial: p.serial,
      speed: +p.speed, bits: +p.bits, parity: p.parity, stop: +p.stop }
    s.opening = true
    try {
      const generation = await this.call<number>('open', s.id, { endpoint })
      if (!s.closed) { s.generation = generation; s.connectedAt = Date.now(); s.result = '' }
    } catch (error) { s.openFailed = true; s.linkError = describe(error) }
    finally { s.opening = false }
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
    const args = kind === 'build'
      ? { fields: { ...activeForm(s), tid: s.tid } }
      : { text: kind === 'decode' ? s.frame : s.raw }
    try {
      const result = await this.call<Preview>('preview', s.id, { version, kind, ...args })
      if (s.closed || version !== s.version) return
      if (result.error) {
        if ((kind === 'raw' || kind === 'crc') && !s.touched && !s.raw.trim()) return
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

  startSeries(s: Session, interval: number, total: number) {
    return beginSeries(s, interval, total, () => { void this.dispatch(s) })
  }

  // A library send uses its own verified raw revision. The editor stays untouched.
  async sendLibrary(s: Session, hex: string, generation: number, active: () => boolean) {
    if (!active() || !generation || generation !== s.generation || s.disconnecting ||
        s.closed || s.busy || running(s) || s.validating) return
    s.librarySending = true
    await this.dispatch(s, hex, generation, active)
  }

  private async dispatch(s: Session, packet?: string, generation = s.generation, active = () => true) {
    if (packet === undefined && !ready(s)) return
    const version = packet === undefined ? s.version : ++s.version
    s.busy = true
    s.resultNote = ''
    s.result = 'waiting'
    try {
      if (packet !== undefined) {
        const check = await this.call<Preview>('preview', s.id, { version, kind:'raw', text:packet })
        if (check.error || !check.length || check.hex !== packet) throw Error(check.error || '请核对报文')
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
      await this.call('send', s.id, { generation, version, text: packet ?? s.preview!.hex })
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
    if (event.type === 'closed') {
      stopSeries(s)
      s.generation = 0
      s.openFailed = false
      s.linkError = event.note
      const last = s.rounds.at(-1)
      if (last?.state === '等待') last.state = '失败'
      // EOF ends the wait. Only a write error can label a request as failed.
      if (s.busy) { s.result = ''; s.resultNote = '' }
    } else {
      appendEvent(s, event)
      if (!s.follow && matchesRound(getMessageTableState(s), s.rounds.at(-1)!, event)) s.unread = true
      if (event.type === 'tx') { s.tx++; recordSeriesWrite(s, event.hex) }
      if (event.type === 'rx') s.rx++
      if (event.status) {
        s.result = event.status
        // A write reminder belongs to the success indicator. A row note is
        // reserved for device exceptions, ambiguous data and failed requests.
        s.resultNote = event.status === 'reply'
          ? (!s.librarySending && s.assisted && s.write ? '收到回复，可手动读取核对' : '')
          : event.note
      }
    }
    if (event.type === 'tx' && !s.librarySending && s.assisted && s.preview?.hex === event.hex) {
      s.editingHex = false
      if (s.protocol === 'TCP') s.tid = (s.tid + 1) & 0xffff
    }
    if (event.status && s.busy) {
      s.busy = false
      s.librarySending = false
      const validated = this.validateDraft(s)
      void finishRound(s, validated, () => { void this.dispatch(s) })
    }
  }
}
