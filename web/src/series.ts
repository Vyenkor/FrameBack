import type { Session } from './model'
import { destination, isServer, stillSelected, targetIssue, type Destination } from './targets'

export type Series = {
  phase: 'running' | 'completed' | 'stopped' | 'failed'
  generation: number
  destination?: Destination
  interval: number
  total: number
  continuous: boolean
  sent: number
  ok: number
  exceptions: number
  timeouts: number
  started: number
  pending: boolean
  written: boolean
  scheduled?: ReturnType<typeof setTimeout>
}

export const running = (s: Session) => s.series?.phase === 'running'
export const locked = (s: Session) => s.busy || running(s)

export function seriesText(s: Session): string {
  const job = s.series
  if (!job) return ''
  const result = '　正常 ' + job.ok + '　异常 ' + job.exceptions + '　超时 ' + job.timeouts
  switch (job.phase) {
    case 'running': return job.continuous
      ? '持续轮询中　已发送 ' + job.sent + ' 次' + result
      : job.sent + ' / ' + job.total + result
    case 'completed': return '已完成 ' + job.sent + ' 次' + result
    case 'stopped': return '已停止，已发送 ' + job.sent + ' 次'
    case 'failed': return '发送失败，已发送 ' + job.sent + ' 次'
  }
}

export function seriesIssue(s: Session, ms: number, times: number, continuous = false) {
  if (!s.generation || s.closed || s.disconnecting) return isServer(s) ? '请先启动监听' : s.protocol === 'TCP' ? '请先连接' : '请先打开串口'
  const issue = targetIssue(s)
  if (issue) return issue
  if (locked(s)) return '等待回复'
  if (s.validating) return '正在校验报文'
  if (!s.preview?.length || s.error) return s.assisted ? '请修正辅助组帧参数' : s.error || '请输入十六进制报文'
  if (!Number.isInteger(ms) || ms < 100 || ms > 60000) return '间隔范围为 100 至 60000 毫秒'
  if (!continuous && (!Number.isInteger(times) || times < 1 || times > 1000)) return '次数范围为 1 至 1000'
  return ''
}

export function stopSeries(s: Session, phase: 'failed' | 'stopped' = 'stopped') {
  const job = s.series
  if (!job || job.phase !== 'running') return
  clearTimeout(job.scheduled)
  job.scheduled = undefined
  job.phase = phase
}

// A tick submits only one verified revision. The next tick is armed by the
// terminal event for this request, after native verification of the next frame.
export function beginSeries(s: Session, interval: number, total: number, submit: () => void, continuous = false) {
  if (seriesIssue(s, interval, total, continuous)) return false
  s.series = {
    phase: 'running', interval, total, continuous, generation: s.generation, destination: destination(s), sent: 0, ok: 0,
    exceptions: 0, timeouts: 0, started: 0, pending: false, written: false
  }
  tick(s, s.series, submit)
  return true
}

function tick(s: Session, job: Series, submit: () => void) {
  if (s.series !== job || job.phase !== 'running') return
  if (s.closed || s.generation !== job.generation || s.disconnecting || s.busy ||
      !stillSelected(s, job.destination) || s.validating || s.error || !s.preview?.length) { stopSeries(s); return }
  job.scheduled = undefined
  job.pending = true
  job.written = false
  job.started = performance.now()
  submit()
}

export function recordSeriesWrite(s: Session, hex: string) {
  const job = s.series
  if (!job?.pending || job.written || hex !== s.preview?.hex) return
  job.written = true
  job.sent++
}

export async function finishRound(s: Session, validated: Promise<void>, submit: () => void, serverWrite = false) {
  const job = s.series
  if (!job?.pending) return
  job.pending = false
  if (job.phase !== 'running') return
  if (s.result === 'failed' || !job.written) { stopSeries(s, 'failed'); return }
  if (s.result === 'reply' || s.result === 'sent' || serverWrite) job.ok++
  else if (s.result === 'exception') job.exceptions++
  else if (s.result === 'timeout') job.timeouts++
  else { stopSeries(s); return }
  if (!job.continuous && job.sent >= job.total) {
    job.phase = 'completed'
    return
  }
  await validated
  if (s.series !== job || job.phase !== 'running') return
  const remaining = Math.max(0, job.interval - (performance.now() - job.started))
  job.scheduled = setTimeout(() => tick(s, job, submit), Math.ceil(remaining))
}
