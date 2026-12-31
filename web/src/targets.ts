import type { Session } from './model'

export type Destination = { target: string, targetIds?: string[] }
export const isServer = (s: Pick<Session, 'protocol' | 'params'>) => s.protocol === 'TCP' && s.params.role === 'server'

export function targetIssue(s: Session) {
  if (!isServer(s)) return ''
  if (!s.peers.length) return '等待客户端连接'
  if (s.targetPeer !== 'all' && !s.peers.some(p => p.id === s.targetPeer)) return '请选择客户端'
  return ''
}

export function destination(s: Session): Destination | undefined {
  if (!isServer(s)) return
  return s.targetPeer === 'all'
    ? { target: 'all', targetIds: s.peers.map(p => p.id) }
    : { target: s.targetPeer }
}

export function stillSelected(s: Session, saved?: Destination) {
  if (!isServer(s)) return !saved
  if (targetIssue(s) || saved?.target !== s.targetPeer) return false
  const ids = saved.targetIds
  return saved.target !== 'all' || (!!ids && ids.length === s.peers.length && ids.every((id,i) => id === s.peers[i].id))
}
