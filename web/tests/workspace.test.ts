import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import { reactive } from 'vue'
import type { Call } from '../src/bridge'
import { newSession, parameters, validate, endpoint } from '../src/model'
import { Workspace, home, tabName, tabStatus } from '../src/workspace'
import { newTerminal, promptFor, submitCommand, browseHistory, receiveTerminal, clearConsole, interrupt } from '../src/terminal'
import { SessionHistory, sameProfile, historyDetail } from '../src/history'
import { paths } from '../src/icons'

const device = (id: string) => newSession(id, 'TCP', parameters())
const shell = () => newTerminal('t', 'PowerShell', 'D:\\新项目\\测试', 1)
const command = (async () => undefined) as Call

describe('confirmed Graphite reference', () => {
  it('keeps baud rate in the profile but only shows protocol in device history', () => {
    expect(historyDetail({mode:'RTU',serial:'COM3',speed:'115200',bits:'8',parity:'无',stop:'1',dtr:false,rts:false})).toBe('RTU')
    expect(historyDetail({mode:'TCP',ip:'127.0.0.1',port:'502'})).toBe('TCP')
  })
  const reference = '../Agent/Codex/FrameBack-Graphite.html'
  const lab = fs.existsSync(reference) ? fs.readFileSync(reference, 'utf8') : ''
  it.skipIf(!lab)('keeps the confirmed stylesheet and only strips preview selectors and its comment', () => {
    const sheet = lab.match(/<style>([\s\S]*?)<\/style>/)![1].trim().split(/\r?\n/)
      .filter(line => !line.trim().startsWith('#sim') && !line.includes('交互探索页')).join('\n')
    expect(fs.readFileSync('src/prototype.css', 'utf8').trim().replaceAll('\r', '')).toBe(sheet)
  })
  it.skipIf(!lab)('matches the reference path for each product icon', () => {
    const source = lab.match(/const paths=\{([\s\S]*?)\r?\n\}/)![1] + ',home:' + lab.match(/paths\.home=('[^']+')/)![1]
    for (const [,name,d] of source.matchAll(/(\w+):'([^']+)'/g)) {
      if (name !== 'lab' && name !== 'log') expect(paths[name as keyof typeof paths], name).toBe(d)
    }
    expect(paths.log).toBe('M4 3H20V21H4ZM8 8H16M8 12H16M8 16H13')
    expect(paths.log).not.toBe(paths.cmd)
    expect(paths.library).toBe('M5 3H19V21L12 16L5 21Z')
    expect(paths.library).not.toBe(paths.fold)
    expect(paths.library).not.toBe(paths.unfold)
    expect(paths.library).not.toBe(paths.log)
    expect('lab' in paths).toBe(false)
    const facets = JSON.parse(lab.match(/const facets=(.*)/)![1])
    const icon = fs.readFileSync('src/Icon.vue', 'utf8')
    for (const [name, shape] of Object.entries(facets)) {
      expect(icon).toContain("name === '" + name + "'")
      expect(icon).toContain(shape)
    }
  })
})

it('persists only valid connection fields, keeps 30, and reuses live profiles', () => {
  let saved = 'corrupt'
  const storage = { getItem: () => saved, setItem: (_:string, value:string) => {saved=value} }
  const list = new SessionHistory(storage)
  const d = device('a')
  d.raw = 'AA BB'
  for (let i=1; i<=31; i++) { d.params.port=String(i); list.record(d) }
  d.params.port='2'
  list.record(d)
  d.params.ip='bad'
  list.record(d)
  expect(list.rows.map(a=>'port' in a && a.port)).toEqual(['2',...Array.from({length:29},(_,i)=>String(31-i))])
  const t = shell()
  t.history.push('do not store')
  list.record(t)
  expect(saved).not.toMatch(/AA BB|do not store|generation/)
  const restored = new SessionHistory(storage)
  expect(restored.rows).toEqual(list.rows)
  const rtu = newSession('r', 'RTU', { ...parameters(), serial: 'COM3', dtr: true, rts: false })
  list.record(rtu)
  expect(list.rows[0]).toMatchObject({ mode: 'RTU', serial: 'COM3', dtr: true, rts: false })
  const legacy = new SessionHistory({
    getItem: () => JSON.stringify([{ mode: 'RTU', serial: 'COM4', speed: '9600', bits: '8', parity: '无', stop: '1', opened: 1 }]),
    setItem: () => {},
  })
  expect(legacy.rows[0]).toMatchObject({ mode: 'RTU', serial: 'COM4', dtr: false, rts: false })
  const tcpSrv = newSession('srv', 'TCP', { ...parameters(), role: 'server', localIp: '127.0.0.1', localPort: '5020' })
  expect(validate('TCP', tcpSrv.params)).toBeNull()
  expect(endpoint(tcpSrv)).toBe('监听 127.0.0.1:5020')
  expect(validate('TCP', { ...parameters(), role: 'server', localPort: '' })).toEqual({ key: 'localPort', message: '本地端口范围为 1 至 65535' })
  expect(validate('TCP', { ...parameters(), role: 'client', localIp: 'bad' })).toEqual({ key: 'localIp', message: '请输入有效的本地 IPv4 地址' })
  list.record(tcpSrv)
  expect(list.rows[0]).toMatchObject({ mode: 'TCP', role: 'server', localIp: '127.0.0.1', localPort: '5020' })
  expect(sameProfile(t,restored.rows[0])).toBe(true)
  t.cwd='D:\\elsewhere'
  expect(sameProfile(t,restored.rows[0])).toBe(false)
})

describe('tabs own views, sessions own resources', () => {
  it('replaces the active home, closes to the right then to the left and never leaves a blank screen', () => {
    const w = reactive(new Workspace())
    expect(w.sessions).toHaveLength(0)
    expect(w.history.rows).toHaveLength(0)
    expect(w.tabs.map(tabName)).toEqual(['新标签页'])
    w.open(device('a'))
    w.open(home())
    w.open(shell())
    w.open(device('b'))
    expect(w.tabs.map(t => t.id)).toEqual(['a', 't', 'b'])
    w.open(w.sessions[1])
    w.closeTab('t')
    expect(w.active.id).toBe('b')
    w.closeTab('b')
    expect(w.active.id).toBe('a')
    w.closeTab('a')
    expect(w.tabs.map(tabName)).toEqual(['新标签页'])
    expect(w.sessions).toHaveLength(3)
    w.open(w.sessions[1])
    expect(w.tabs.map(tabName)).toEqual(['PowerShell 1'])
  })
  it('keeps UI and device state when closed then reopened from the sidebar', () => {
    const w = new Workspace(), d = device('a')
    d.generation = 42
    d.raw = '01'
    d.scroll = 180
    w.open(d)
    w.closeTab(d.id)
    expect(d.closed).toBe(false)
    w.open(w.sessions[0])
    expect(w.active).toBe(d)
    expect(w.active).toMatchObject({ generation:42, raw:'01', scroll:180 })
    w.remove('a')
    expect(w.sessions).toEqual([])
    expect(w.history.rows).toHaveLength(1)
    expect(w.history.rows[0]).toEqual({mode:'TCP',role:'client',ip:'192.168.1.20',port:'502',localIp:'',localPort:'',opened:expect.any(Number)})
    expect(w.active.protocol).toBe('home')
  })
  it('never duplicates a session, keeps MRU order and wraps arrow navigation', () => {
    const w = new Workspace()
    for (let i = 0; i < 10; i++) w.open(device('d'+i))
    expect(w.adjacent('ArrowRight')?.id).toBe('d0')
    w.open(w.adjacent('Home')!)
    expect(w.adjacent('ArrowLeft')?.id).toBe('d9')
    expect(w.adjacent('End')?.id).toBe('d9')
    expect(w.history.rows).toHaveLength(1)
    expect(w.tabs.length).toBe(10)
    w.closeTab('d5')
    expect(w.active.id).toBe('d0')
  })
})

describe('terminal model', () => {
  it('keeps Unicode and drive roots without truncating short paths', () => {
    expect(promptFor('CMD','D:/项目 A&B')).toBe('D:/项目 A&B>')
    expect(promptFor('PowerShell','E:\\开发工作区\\FrameBack-交互探索\\Agent\\Codex')).toBe('PS E:\\…\\Codex>')
    expect(promptFor('CMD','D:\\项目\\0123456789ABCDEFGHIJK')).toBe('D:\\…\\012345…EFGHIJK>')
    expect(promptFor('CMD','C:\\')).toBe('C:\\>')
  })
  it('sends one explicit command, keeps prompt per entry, accumulates output, and follows native cwd changes', async () => {
    const s = shell(), call = vi.fn(command)
    s.line = 'echo 你好'
    await submitCommand(s, call as Call)
    await submitCommand(s, call as Call)
    expect(call).toHaveBeenCalledExactlyOnceWith('command', 't', { text:'echo 你好' })
    expect(s.entries[0].output).toBe('')
    expect(tabStatus(s)).toBe('正在运行')
    receiveTerminal(s, { type:'output', text:'你', cwd:'' })
    receiveTerminal(s, { type:'output', text:'好\n', cwd:'' })
    receiveTerminal(s, { type:'done', text:'', cwd:'D:\\' })
    expect(s.entries[0]).toMatchObject({ cwd:'D:\\新项目\\测试', output:'你好\n' })
    expect(s.cwd).toBe('D:\\')
    expect(tabStatus(s)).toBe('就绪')
  })
  it('clears display but keeps history, draft and navigation boundaries', async () => {
    const s = shell()
    for (const text of ['pwd','echo 42']) {
      s.line = text
      await submitCommand(s, command)
      receiveTerminal(s, { type:'done', text:'ok', cwd:s.cwd })
    }
    clearConsole(s)
    expect(s.entries).toEqual([])
    s.line = 'draft'
    for (const [step, expected] of [[-1,'echo 42'],[-1,'pwd'],[-1,'pwd'],[1,'echo 42'],[1,'draft']] as const) {
      browseHistory(s, step)
      expect(s.line).toBe(expected)
    }
  })
  it('waits for the prompt, ignores duplicate interrupts and preserves the draft', async () => {
    const s = shell(), call = vi.fn(command)
    s.line = 'ping localhost'
    await submitCommand(s, call as Call)
    s.line = 'echo next'
    await interrupt(s, call as Call)
    await interrupt(s, call as Call)
    await submitCommand(s, call as Call)
    expect(call).toHaveBeenCalledTimes(2)
    expect(s.interrupting && s.running).toBe(true)
    receiveTerminal(s, { type:'done', text:'^C', cwd:s.cwd })
    expect(s.entries[0].output).toBe('^C')
    expect(s.interrupting || s.running || s.exited).toBe(false)
    await submitCommand(s, call as Call)
    expect(s.history).toEqual(['ping localhost', 'echo next'])
  })
  it('shows interruption failures only while their command is running', async () => {
    const s = shell()
    s.line = 'sleep 30'
    await submitCommand(s, command)
    const fail = (async () => { throw new Error('仍在等待中断') }) as Call
    await interrupt(s, fail)
    expect(s.linkError).toBe('仍在等待中断')
    expect(s.running).toBe(true)
    const stale = interrupt(s, fail)
    receiveTerminal(s, { type:'done', text:'', cwd:s.cwd })
    s.line = 'echo next'
    await submitCommand(s, command)
    await stale
    expect(s.linkError).toBe('')
    expect(s.running).toBe(true)
  })
  it('ignores stale output and handles process exit and interrupt', async () => {
    const s = shell(), call = vi.fn(command)
    s.line = 'echo 1'
    await submitCommand(s, call as Call)
    await interrupt(s, call as Call)
    expect(call).toHaveBeenLastCalledWith('interrupt', 't')
    receiveTerminal(s, { type:'exit', text:'已退出', cwd:s.cwd })
    receiveTerminal(s, { type:'output', text:'stale', cwd:'' })
    expect(s.entries[0].output).toBe('已退出')
    expect(tabStatus(s)).toBe('终端已退出')
    s.line = 'pwd'
    await submitCommand(s, call as Call)
    expect(call).toHaveBeenCalledTimes(2)
  })
})
