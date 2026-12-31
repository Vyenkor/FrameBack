import { parameters, validate, type Connection, type TcpRole } from './model'
import { shortDirectory } from './terminal'
import type { WorkSession } from './workspace'

type Profile = { mode: 'TCP', role?: TcpRole, ip: string, port: string, localIp?: string, localPort?: string } |
  ({ mode: 'RTU' } & Omit<Connection,'role' | 'ip' | 'port' | 'localIp' | 'localPort'>) |
  { mode: 'PowerShell' | 'CMD', title: string, cwd: string }
export type SavedSession = Profile & { opened: number }
const key = 'FrameBack.sessionHistory.v1'

// Construct a new object from a fixed allowlist. Never persist the session,
// its terminal input, captured frames or live connection state.
function profile(a: Profile): Profile | undefined {
  if (!a) return
  if (a.mode === 'TCP') {
    const role: TcpRole = a.role === 'server' ? 'server' : 'client'
    const ip = typeof a.ip === 'string' ? a.ip : ''
    const port = typeof a.port === 'string' ? a.port : ''
    const localIp = typeof a.localIp === 'string' ? a.localIp : ''
    const localPort = typeof a.localPort === 'string' ? a.localPort : ''
    if (!validate('TCP',{ ...parameters(),role,ip,port,localIp,localPort }))
      return { mode:a.mode,role,ip,port,localIp,localPort }
  } else if (a.mode === 'RTU') {
    const {serial,speed,bits,parity,stop} = a
    const dtr = Boolean(a.dtr), rts = Boolean(a.rts)
    if ([serial,speed,bits,parity,stop].every(x => typeof x === 'string') &&
        /^COM\d+$/i.test(serial) && ['4800','9600','19200','38400','57600','115200'].includes(speed) &&
        ['7','8'].includes(bits) && ['无','奇','偶'].includes(parity) && ['1','2'].includes(stop))
      return { mode:a.mode,serial,speed,bits,parity,stop,dtr,rts }
  } else if (a.mode === 'PowerShell' || a.mode === 'CMD') {
    const {title,cwd} = a
    if (typeof title === 'string' && title && typeof cwd === 'string' && cwd.trim())
      return { mode:a.mode,title,cwd }
  }
}
function snapshot(s: WorkSession) {
  return 'params' in s ? profile({ mode:s.protocol,...s.params }) :
    profile({ mode:s.protocol,title:s.title,cwd:s.cwd })
}
export function sameProfile(s: WorkSession, saved: SavedSession) {
  return JSON.stringify(snapshot(s)) === JSON.stringify(profile(saved))
}
export const historyName = (a: Profile) => a.mode === 'TCP'
  ? (a.role === 'server' ? '监听 ' + (a.localIp || '0.0.0.0') + ':' + a.localPort : a.ip + ':' + a.port)
  : a.mode === 'RTU' ? a.serial : a.title
export const historyDetail = (a: Profile) => a.mode === 'TCP' || a.mode === 'RTU' ? a.mode : shortDirectory(a.cwd)
export function historyTime(opened: number) {
  const d = new Date(opened)
  const pad = (n: number) => String(n).padStart(2,'0')
  const date = d.toDateString() === new Date().toDateString() ? '' : (d.getMonth()+1)+'月'+d.getDate()+'日 '
  return date + pad(d.getHours()) + ':' + pad(d.getMinutes())
}

export class SessionHistory {
  rows: SavedSession[] = []
  constructor(private readonly storage?: Pick<Storage,'getItem' | 'setItem'>) {
    try {
      const list = JSON.parse((storage ?? localStorage).getItem(key) || '[]')
      if (!Array.isArray(list)) return
      for (const item of list.slice(0,30)) {
        const data = profile(item)
        if (data && Number.isFinite(item.opened) && Number.isFinite(new Date(item.opened).valueOf()))
          this.rows.push({ ...data,opened:item.opened })
      }
      this.rows.sort((a,b) => b.opened-a.opened)
    } catch { /* Storage can be disabled. Active sessions remain available. */ }
  }
  record(s: WorkSession) {
    const data = snapshot(s)
    if (!data) return
    this.rows = [{...data,opened:Date.now()}, ...this.rows.filter(a => !sameProfile(s,a))].slice(0,30)
    try { (this.storage ?? localStorage).setItem(key,JSON.stringify(this.rows)) } catch { /* memory only */ }
  }
}
