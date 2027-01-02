import type { Session } from './model'

export type Destination = { target: string, targetIds?: string[] }
export const isSlave = (s: Pick<Session, 'params'>) => s.params.role === 'slave'
export const isServer = (s: Pick<Session, 'protocol' | 'params'>) =>
  s.protocol === 'TCP' && (s.params.role === 'server' || s.params.role === 'slave')
export const isManualServer = (s: Pick<Session, 'protocol' | 'params'>) =>
  s.protocol === 'TCP' && s.params.role === 'server'

export function targetIssue(s: Session) {
  if (!isManualServer(s)) return ''
  if (!s.peers.length) return '等待主站连接'
  if (s.targetPeer !== 'all' && !s.peers.some(p => p.id === s.targetPeer)) return '请选择主站'
  return ''
}

export function destination(s: Session): Destination | undefined {
  if (!isManualServer(s)) return
  return s.targetPeer === 'all'
    ? { target: 'all', targetIds: s.peers.map(p => p.id) }
    : { target: s.targetPeer }
}

export function stillSelected(s: Session, saved?: Destination) {
  if (!isManualServer(s)) return !saved
  if (targetIssue(s) || saved?.target !== s.targetPeer) return false
  const ids = saved.targetIds
  return saved.target !== 'all' || (!!ids && ids.length === s.peers.length && ids.every((id,i) => id === s.peers[i].id))
}
