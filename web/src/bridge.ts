export type Status = '' | 'sent' | 'reply' | 'exception' | 'timeout' | 'failed' | 'closed'
export type SlaveArea = 'coils' | 'discreteInputs' | 'holdingRegisters' | 'inputRegisters'
export type SlaveDataArea = 'Coils' | 'DiscreteInputs' | 'HoldingRegisters' | 'InputRegisters'
export type SlaveDataRuleKind = 'Increment' | 'Random' | 'Toggle'
export type SlaveResponseMode = 'Normal' | 'Delay' | 'Silent' | 'Exception'
export interface SlaveDataRule {
  area: SlaveDataArea
  startAddress: number
  endAddress: number
  kind: SlaveDataRuleKind
  intervalMs: number
  step: number
  minValue: number
  maxValue: number
  seed: number
}
export interface SlaveResponsePolicy {
  mode: SlaveResponseMode
  delayMilliseconds: number
  exceptionCode: number
  writeProtect: boolean
}
export interface SlaveCell {
  area: SlaveArea
  address: number
  value: number
}
export interface SlaveConfig {
  unitId: number
  coils: number
  discreteInputs: number
  holdingRegisters: number
  inputRegisters: number
  initialValues?: SlaveCell[]
  dataRules?: SlaveDataRule[]
  response?: SlaveResponsePolicy
}
export interface SlaveSnapshot {
  unitId: number
  coilsCount: number
  discreteInputsCount: number
  holdingRegistersCount: number
  inputRegistersCount: number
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
  'slaveState' | 'slaveConfig' | 'slavePolicy' | 'slaveReset' | 'slaveEdit'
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
