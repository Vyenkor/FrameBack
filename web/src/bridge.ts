export type Status = '' | 'sent' | 'reply' | 'exception' | 'timeout' | 'failed' | 'closed' | 'invalid'
export type SlaveArea = 'coils' | 'discreteInputs' | 'holdingRegisters' | 'inputRegisters'
export type SlaveResponseMode = 'Normal' | 'Silent' | 'Delay' | 'Busy'
export interface SlaveAreaWindow {
  start: number
  quantity: number
}
export interface SlaveAreaWindows {
  coils: SlaveAreaWindow
  discreteInputs: SlaveAreaWindow
  holdingRegisters: SlaveAreaWindow
  inputRegisters: SlaveAreaWindow
}
export interface SlaveResponseSettings {
  mode: SlaveResponseMode
  delayMilliseconds: number
}
export interface SlaveCell {
  area: SlaveArea
  address: number
  value: number
}
export interface SlaveAlias {
  area: SlaveArea
  address: number
  alias: string
}
export interface SlaveConfig {
  unitId: number
  areas: SlaveAreaWindows
  initialValues?: SlaveCell[]
  response?: SlaveResponseSettings
}
export interface SlaveSnapshot {
  unitId: number
  areas: SlaveAreaWindows
  coils: boolean[]
  discreteInputs: boolean[]
  holdingRegisters: number[]
  inputRegisters: number[]
}
export interface PeerInfo {
  id: string
  address: string
}
export interface LinkInfo {
  local: string
  remote: string
  peers: PeerInfo[]
}
export interface LinkEvent {
  type: 'tx' | 'rx' | 'timeout' | 'failed' | 'closed' | 'peers'
  time: string
  hex: string
  note: string
  status: Status
  matchedHex?: string | null
  elapsedMs?: number | null
  peer?: string | null
  peers?: PeerInfo[] | null
}
interface Response {
  type: 'result'
  id: number
  session: string
  error: string | null
  data: unknown
}
export type TerminalEvent = { type: 'output' | 'done' | 'exit', text: string, cwd: string }
type Notice = Response | { type: 'window', maximized: boolean } |
  { type: 'terminal', session: string, data: TerminalEvent } |
  { type: 'slave', session: string, data: SlaveSnapshot } |
  { type: 'event', session: string, generation: number, data: LinkEvent }
interface NativePort {
  addEventListener(name: 'message', callback: (e: MessageEvent<Notice>) => void): void
  postMessage(message: object): void
}
declare global {
  interface Window { chrome?: { webview?: NativePort } }
}

export type Action = 'create' | 'ports' | 'localIps' | 'closeSession' | 'open' | 'disconnect' | 'linkInfo' | 'signals' | 'preview' |
  'send' | 'close' | 'minimize' | 'maximize' | 'command' | 'interrupt' | 'defaultDir' | 'browseDir' |
  'slaveState' | 'slaveConfig' | 'slaveResponse' | 'slaveReset' | 'slaveEdit'
export type Call = <T = void>(action: Action, session?: string, args?: object) => Promise<T>

export function connectBridge(port: NativePort, receive: (notice: Exclude<Notice, Response>) => void): Call {
  let nextId = 0
  const pending = new Map<number, (reply: Response) => void>()
  port.addEventListener('message', ({ data }) => {
    if (data.type !== 'result') return receive(data)
    const resolve = pending.get(data.id)
    pending.delete(data.id)
    resolve?.(data)
  })
  return <T>(action: Action, session = '', args: object = {}) => new Promise<T>((resolve, reject) => {
    const id = ++nextId
    pending.set(id, reply => {
      if (session !== reply.session) reject(new Error('会话已变更'))
      else if (reply.error) reject(new Error(reply.error))
      else resolve(reply.data as T)
    })
    try { port.postMessage({ ...args, id, action, session }) }
    catch (error) { pending.delete(id); reject(error) }
  })
}
