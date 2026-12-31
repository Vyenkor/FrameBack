import type { Call, TerminalEvent } from './bridge'
import { describe } from './model'

export type Shell = 'PowerShell' | 'CMD'
export type TerminalSession = ReturnType<typeof newTerminal>
export type Transcript = { cwd: string, command: string, output: string }

export function newTerminal(id: string, protocol: Shell, cwd: string, number: number) {
  return {
    id, protocol, title: protocol + ' ' + number, cwd, closed: false, panelScroll: 0,
    history: [] as string[], cursor: 0, draft: '', line: '', scroll: 0, follow: true,
    entries: [] as Transcript[], cleared: 0, running: false, interrupting: false, exited: false, linkError: ''
  }
}

export function shortDirectory(path: string) {
  if (Array.from(path).length <= 20) return path
  const sep = path.includes('\\') ? '\\' : '/'
  const leaf = Array.from(path.split(/[\\/]/).filter(Boolean).pop() || path)
  const name = leaf.length > 14 ? leaf.slice(0, 6).join('') + '…' + leaf.slice(-7).join('') : leaf.join('')
  const root = path.match(/^(?:[A-Za-z]:)?[\\/]+/)?.[0] || ''
  return root + (path.slice(root.length).replace(/[\\/]+$/, '').match(/[\\/]/) ? '…' + sep : '') + name
}
export const promptFor = (protocol: Shell, cwd: string) =>
  (protocol === 'PowerShell' ? 'PS ' : '') + shortDirectory(cwd) + '>'

export function browseHistory(s: TerminalSession, step: -1 | 1) {
  if (s.cursor === s.history.length) s.draft = s.line
  s.cursor = Math.max(0, Math.min(s.cursor + step, s.history.length))
  s.line = s.history[s.cursor] ?? s.draft
}

export function clearConsole(s: TerminalSession) {
  s.entries = []
  s.cleared++
  s.follow = true
}

export function receiveTerminal(s: TerminalSession, event: TerminalEvent) {
  if (s.closed || s.exited) return
  if (event.cwd && event.type !== 'output') s.cwd = event.cwd
  const entry = s.entries.at(-1)
  if (event.type === 'output') {
    if (entry) entry.output += event.text
    else if (event.text) s.entries.push({ cwd: s.cwd, command: '', output: event.text })
    return
  }
  if (event.text) {
    if (entry) entry.output += event.text
    else s.entries.push({ cwd: s.cwd, command: '', output: event.text })
  }
  s.running = s.interrupting = false
  s.linkError = ''
  if (event.type === 'exit') {
    s.exited = true
    if (!event.text) s.linkError = '终端已退出'
  }
}

export async function submitCommand(s: TerminalSession, call: Call) {
  if (s.closed || s.exited || s.running || !s.line.trim()) return
  const command = s.line
  s.line = s.draft = s.linkError = ''
  s.cursor = s.history.push(command)
  s.follow = true
  if (/^cls$/i.test(command.trim()) ||
    (s.protocol === 'PowerShell' && /^clear(-host)?$/i.test(command.trim()))) {
    clearConsole(s)
    return
  }
  s.entries.push({ cwd: s.cwd, command, output: '' })
  s.running = true
  const sequence = s.history.length
  try { await call('command', s.id, { text: command }) }
  catch (error) {
    if (s.closed || !s.running || s.history.length !== sequence) return
    s.running = s.interrupting = false
    s.linkError = describe(error)
  }
}

export async function interrupt(s: TerminalSession, call: Call) {
  if (s.closed || s.exited || !s.running || s.interrupting) return
  const sequence = s.history.length
  s.interrupting = true
  s.linkError = ''
  try { await call('interrupt', s.id) }
  catch (error) {
    if (s.closed || !s.running || s.history.length !== sequence) return
    s.interrupting = false
    s.linkError = describe(error)
  }
}
