import type { LinkEvent } from './bridge'
import { dataTypes, decodeValue, registerWidth, scaledText, type ByteOrder, type DataType } from './dataTypes'
import type { Controller, Session } from './model'

export type MonitorVariable = {
  id: number
  enabled: boolean
  name: string
  target: string
  fn: '1' | '2' | '3' | '4'
  addr: string
  type: DataType
  order: ByteOrder
  scale: string
  unit: string
  value: string
  state: '' | '等待' | '正常' | '异常' | '超时' | '失败'
  changed: boolean
  updated: string
}

export type MonitorState = ReturnType<typeof newMonitor>

let nextId = 1
export function newVariable(): MonitorVariable {
  return {
    id: nextId++, enabled: true, name: '', target: '1', fn: '3', addr: '0',
    type: 'U16', order: 'BE', scale: '1', unit: '', value: '', state: '', changed: false, updated: ''
  }
}

export function newMonitor() {
  return {
    rows: [newVariable()],
    interval: '1000',
    running: false,
    cycles: 0,
    ok: 0,
    failures: 0,
    error: '',
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
    wake: undefined as (() => void) | undefined,
    runId: 0
  }
}

type MonitorController = Pick<Controller, 'call'>
type Waiter = (event: LinkEvent) => void
const waiters = new WeakMap<Session, Waiter>()

export function handleMonitorEvent(s: Session, event: LinkEvent) {
  if (!event.status) return
  const waiter = waiters.get(s)
  waiters.delete(s)
  waiter?.(event)
}

export const monitorTypes = (fn: string) =>
  Object.keys(dataTypes).filter(type => fn === '1' || fn === '2' ? type === 'BIT' : type !== 'BIT') as DataType[]

export const monitorQuantity = (row: Pick<MonitorVariable, 'fn' | 'type'>) =>
  row.fn === '1' || row.fn === '2' ? 1 : registerWidth(row.type)

export function monitorConfigIssue(row: Pick<MonitorVariable, 'target' | 'fn' | 'addr' | 'type' | 'scale'>) {
  const target = Number(row.target)
  if (!Number.isInteger(target) || target < 0 || target > 255) return '站号或单元标识范围为 0 至 255'
  if (!['1', '2', '3', '4'].includes(row.fn)) return '功能码必须是 01 至 04'
  if (!monitorTypes(row.fn).includes(row.type)) return '数据类型不适用于当前功能码'
  const addr = Number(row.addr)
  if (!Number.isInteger(addr) || addr < 0 || addr > 65535) return '地址范围为 0 至 65535'
  if (addr + monitorQuantity(row) > 65536) return '当前地址超出寄存器范围'
  if (!Number.isFinite(Number(row.scale))) return '比例必须是数字'
  return ''
}

export function variableIssue(s: Session, row: MonitorVariable) {
  const target = Number(row.target)
  const maximum = s.protocol === 'TCP' ? 255 : 247
  const minimum = s.protocol === 'TCP' ? 0 : 1
  if (!Number.isInteger(target) || target < minimum || target > maximum)
    return s.protocol === 'TCP' ? '单元标识范围为 0 至 255' : '站号范围为 1 至 247'
  return monitorConfigIssue(row)
}

export function monitorIssue(s: Session) {
  if (!s.generation || s.closed || s.disconnecting) return s.protocol === 'TCP' ? '请先连接' : '请先打开串口'
  if (s.busy || s.series?.phase === 'running') return '等待回复'
  const interval = Number(s.monitor.interval)
  if (!Number.isInteger(interval) || interval < 200 || interval > 60000) return '轮询间隔范围为 200 至 60000 毫秒'
  const rows = s.monitor.rows.filter(row => row.enabled)
  if (!rows.length) return '请添加变量'
  for (const row of rows) {
    const issue = variableIssue(s, row)
    if (issue) return (row.name || '地址 ' + row.addr) + '：' + issue
  }
  return ''
}

export function monitorText(s: Session) {
  const monitor = s.monitor
  if (!monitor.running && !monitor.cycles) return ''
  const result = '　正常 ' + monitor.ok + '　异常 ' + monitor.failures
  return monitor.running ? '变量监控　周期 ' + monitor.cycles + result : '变量监控已停止　周期 ' + monitor.cycles + result
}

export function stopMonitor(s: Session) {
  const monitor = s.monitor
  monitor.running = false
  monitor.runId++
  clearTimeout(monitor.timer)
  monitor.timer = undefined
  monitor.wake?.()
  monitor.wake = undefined
  const waiter = waiters.get(s)
  waiters.delete(s)
  waiter?.({ type: 'timeout', time: '', hex: '', note: '', status: '' })
  for (const row of monitor.rows) if (row.state === '等待') row.state = ''
}

export function startMonitor(s: Session, controller: MonitorController) {
  const issue = monitorIssue(s)
  s.monitor.error = issue
  if (issue || s.monitor.running) return false
  s.monitor.running = true
  s.monitor.cycles = 0
  s.monitor.ok = 0
  s.monitor.failures = 0
  const runId = ++s.monitor.runId
  void scan(s, controller, runId)
  return true
}

async function scan(s: Session, controller: MonitorController, runId: number) {
  const monitor = s.monitor
  const active = () => monitor.running && monitor.runId === runId
  while (active() && !s.closed && s.generation) {
    const started = performance.now()
    const rows = monitor.rows.filter(row => row.enabled)
    for (const row of rows) {
      if (!active()) return
      await poll(s, controller, row, runId)
    }
    if (!active()) return
    monitor.cycles++
    const wait = Math.max(0, Number(monitor.interval) - (performance.now() - started))
    await new Promise<void>(resolve => {
      monitor.wake = resolve
      monitor.timer = setTimeout(() => {
        monitor.timer = undefined
        monitor.wake = undefined
        resolve()
      }, Math.ceil(wait))
    })
  }
  stopMonitor(s)
}

async function waitStatus(s: Session) {
  return new Promise<LinkEvent>(resolve => waiters.set(s, resolve))
}

function fieldsFor(s: Session, row: MonitorVariable, tid: number) {
  return {
    unit: s.protocol === 'TCP' ? row.target : '',
    station: s.protocol === 'RTU' ? row.target : '',
    fn: row.fn,
    addr: row.addr,
    qty: String(monitorQuantity(row)),
    coil: '',
    value: '',
    tid
  }
}

async function poll(s: Session, controller: MonitorController, row: MonitorVariable, runId: number) {
  const monitor = s.monitor
  row.state = '等待'
  const tid = s.monitorTid
  s.monitorTid = (s.monitorTid + 1) & 0xffff
  const waiting = waitStatus(s)
  s.busy = true
  s.result = 'waiting'
  s.resultNote = ''
  try {
    await controller.call('monitorSend', s.id, { generation: s.generation, fields: fieldsFor(s, row, tid) })
  } catch (error) {
    waiters.delete(s)
    row.state = '失败'
    row.updated = ''
    monitor.failures++
    monitor.error = error instanceof Error ? error.message : '发送失败'
    s.busy = false
    s.result = 'failed'
    stopMonitor(s)
    return
  }
  const event = await waiting
  if (!monitor.running || monitor.runId !== runId) return
  if (event.status === 'reply' && event.matchedHex) {
    const value = readVariable(event.matchedHex, s.protocol === 'TCP', row)
    if (value === undefined) {
      row.state = '失败'
      row.value = ''
      monitor.failures++
    } else {
      const next = scaledText(value, Number(row.scale), row.unit.trim())
      row.changed = !!row.value && row.value !== next
      row.value = next
      row.state = '正常'
      row.updated = event.time
      monitor.ok++
    }
  } else {
    row.state = event.status === 'exception' ? '异常' : event.status === 'timeout' ? '超时' : '失败'
    monitor.failures++
  }
}

export function readVariable(hex: string, tcp: boolean, row: Pick<MonitorVariable, 'fn' | 'type' | 'order'>) {
  const data = hex ? hex.split(' ').map(byte => parseInt(byte, 16)) : []
  const start = tcp ? 9 : 3
  if (data.length < start + 1 || data[tcp ? 7 : 1] !== Number(row.fn)) return undefined
  const count = data[start - 1]
  if (!count || data.length < start + count) return undefined
  const payload = data.slice(start, start + count)
  if (row.fn === '1' || row.fn === '2') return decodeValue(payload, 'BIT', 'BE')
  const width = registerWidth(row.type) * 2
  if (payload.length < width) return undefined
  return decodeValue(payload.slice(0, width), row.type, row.order)
}
