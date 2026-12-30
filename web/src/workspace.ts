import { SessionHistory } from './history'
import type { Glyph } from './icons'
import type { Protocol, Session } from './model'
import { endpoint, linkStatus } from './model'
import type { TerminalSession } from './terminal'

export const modes = ['TCP', 'RTU', 'PowerShell', 'CMD'] as const
export type Mode = typeof modes[number]
export type WorkSession = Session | TerminalSession
type Home = { id: string, protocol: 'home', panelScroll: number }
export type Tab = WorkSession | Home
export const glyph: Record<Tab['protocol'], Glyph> = {
  TCP: 'tcp', RTU: 'rtu', PowerShell: 'powershell', CMD: 'cmd', home: 'home'
}
export function isDevice(tab: Tab): tab is Session {
  return isProtocol(tab.protocol)
}
export function isProtocol(mode: string): mode is Protocol {
  return mode === 'TCP' || mode === 'RTU'
}
export const tabName = (tab: Tab) => tab.protocol === 'home' ? '新标签页' :
  isDevice(tab) ? tab.name || endpoint(tab) : tab.title
export const tabStatus = (s: WorkSession) => isDevice(s) ? linkStatus(s) :
  s.exited ? '终端已退出' : s.running ? '正在运行' : '就绪'

let homes = 0
export function home(): Home {
  return { id: 'home' + ++homes, protocol: 'home', panelScroll: 0 }
}

// A tab holds a view. A session owns the connection, drafts and history.
// Use ids here so a Vue proxy and its original object always name the same tab.
export class Workspace {
  sessions: WorkSession[] = []
  active: Tab = home()
  tabs: Tab[] = [this.active]
  history = new SessionHistory()

  open(tab: Tab) {
    const current = this.tabs.findIndex(item => item.id === this.active.id)
    if (!this.tabs.some(item => item.id === tab.id)) {
      if (current >= 0 && this.active.protocol === 'home' && tab.protocol !== 'home')
        this.tabs.splice(current, 1, tab)
      else this.tabs.push(tab)
    }
    if (tab.protocol !== 'home') {
      if (!this.sessions.some(item => item.id === tab.id)) this.sessions.push(tab)
      this.history.record(tab)
    }
    this.active = tab
  }

  closeTab(id: string) {
    const index = this.tabs.findIndex(tab => tab.id === id)
    if (index < 0) return
    this.tabs.splice(index, 1)
    if (this.active.id === id) this.open(this.tabs[index] ?? this.tabs[index - 1] ?? home())
  }

  remove(id: string) {
    this.closeTab(id)
    this.sessions = this.sessions.filter(item => item.id !== id)
  }

  adjacent(key: string) {
    const index = this.tabs.findIndex(tab => tab.id === this.active.id)
    const n = this.tabs.length
    switch (key) {
      case 'ArrowLeft': return this.tabs[(index + n - 1) % n]
      case 'ArrowRight': return this.tabs[(index + 1) % n]
      case 'Home': return this.tabs[0]
      case 'End': return this.tabs[n - 1]
    }
  }
}
