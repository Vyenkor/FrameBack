import { expect, it } from 'vitest'
import { Controller, newSession, parameters } from '../src/model'
import type { Action, Call } from '../src/bridge'
import { monitorIssue, readVariable, startMonitor, stopMonitor } from '../src/monitor'

it('decodes monitor responses with data type and byte order', () => {
  const response = '00 01 00 00 00 07 01 03 04 07 5B CD 15'
  expect(readVariable(response, true, { fn: '3', type: 'U32', order: 'BE' })).toBe(123456789)
  expect(readVariable(response, true, { fn: '3', type: 'U32', order: 'WS' })).toBe(3440707419)
  expect(readVariable('00 01 00 00 00 07 01 03 04 3F 80 00 00', true, { fn: '3', type: 'Float', order: 'BE' })).toBe(1)
  expect(readVariable('01 01 01 01 90 48', false, { fn: '1', type: 'BIT', order: 'BE' })).toBe('开')
})

it('validates polling interval and variable addresses', () => {
  const s = newSession('m', 'TCP', parameters())
  expect(monitorIssue(s)).toBe('请先连接')
  s.generation = 1
  expect(monitorIssue(s)).toBe('')
  s.monitor.interval = '20'
  expect(monitorIssue(s)).toBe('轮询间隔范围为 200 至 60000 毫秒')
  s.monitor.interval = '1000'
  s.monitor.rows[0].addr = '65535'
  s.monitor.rows[0].type = 'U32'
  expect(monitorIssue(s)).toContain('当前地址超出寄存器范围')
})

it('polls one variable through the native monitor command', async () => {
  const s = newSession('m', 'TCP', parameters())
  s.generation = 1
  const sent: unknown[] = []
  let controller!: Controller
  const call: Call = async <T = void>(action: Action, _session?: string, args?: object): Promise<T> => {
    if (action === 'monitorSend') {
      sent.push(args)
      const tid = (args as { fields: { tid: number } }).fields.tid
      const tx = `00 ${tid.toString(16).padStart(2, '0')} 00 00 00 06 01 03 00 00 00 01`.toUpperCase()
      const rx = `00 ${tid.toString(16).padStart(2, '0')} 00 00 00 05 01 03 02 00 0A`.toUpperCase()
      queueMicrotask(() => {
        controller.receive(s, 1, { type: 'tx', time: '10:00:00.000', hex: tx, note: '', status: '' })
        controller.receive(s, 1, { type: 'rx', time: '10:00:00.005', hex: rx, note: '', status: 'reply', matchedHex: rx, elapsedMs: 5 })
      })
      return undefined as T
    }
    if (action === 'preview') return { hex: '', length: 0, fields: null, error: '请输入十六进制报文', invalidField: 'raw' } as T
    return undefined as T
  }
  controller = new Controller(call)

  expect(startMonitor(s, controller)).toBe(true)
  for (let i = 0; i < 100 && !s.monitor.rows[0].value; i++) await new Promise(resolve => setTimeout(resolve, 2))
  stopMonitor(s)
  expect(s.monitor.rows[0].value).toBe('10')
  expect(s.monitor.rows[0].state).toBe('正常')
  expect(sent.length).toBeGreaterThan(0)
  expect(sent[0]).toMatchObject({ generation: 1, fields: { fn: '3', addr: '0', qty: '1', tid: 1 } })
})

it('stops an in-flight poll without applying late replies', async () => {
  const s = newSession('m', 'TCP', parameters())
  s.generation = 1
  const call: Call = async <T = void>(action: Action): Promise<T> => {
    if (action === 'preview') return { hex: '', length: 0, fields: null, error: '请输入十六进制报文', invalidField: 'raw' } as T
    return undefined as T
  }
  const controller = new Controller(call)

  expect(startMonitor(s, controller)).toBe(true)
  await Promise.resolve()
  expect(s.monitor.rows[0].state).toBe('等待')
  stopMonitor(s)
  const rx = '00 01 00 00 00 05 01 03 02 00 0A'
  controller.receive(s, 1, { type: 'rx', time: '10:00:00.005', hex: rx, note: '', status: 'reply', matchedHex: rx, elapsedMs: 5 })
  expect(s.monitor.rows[0].state).toBe('')
  expect(s.monitor.rows[0].value).toBe('')
})
