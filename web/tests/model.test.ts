import { describe, expect, it, vi } from 'vitest'
import type { Call, LinkEvent } from '../src/bridge'
import { Controller, type Preview, newSession, parameters, activeForm, canSend, validate, compactName, linkStatus } from '../src/model'

const session = () => newSession('s1', 'TCP', parameters())
const raw = (hex: string): Preview => ({ hex, length: hex.split(' ').length, fields: null, error: null, invalidField: null })

describe('connection settings', () => {
  it('does not forward a hidden client port when opening a listener', async () => {
    const s = newSession('listener', 'TCP', { ...parameters(), role:'server', localPort:'5020', port:'3000000000' })
    const call = vi.fn(async (action: string) => action === 'open' ? 7 : undefined)
    await new Controller(call as Call).connect(s)
    expect(call).toHaveBeenCalledWith('open', s.id, { endpoint: expect.objectContaining({
      port: 0, localPort: 5020, role: 'server'
    }) })
    expect(s.params.port).toBe('3000000000')
    expect(s.opening).toBe(false)
  })
  it('clears monitor values only when reopening a different endpoint', async () => {
    const s = session()
    let generation = 0
    const ctl = new Controller((async (action: string) => action === 'open' ? ++generation : undefined) as Call)
    const variable = {
      key: '1:holdingRegisters:0', unit: 1, area: 'holdingRegisters' as const,
      address: 0, value: 10, updated: '12:00:00.000', changedAt: 1, changes: 0,
    }
    await ctl.connect(s)
    s.monitor.values[variable.key] = variable

    await ctl.connect(s)
    expect(s.monitor.values[variable.key]?.value).toBe(10)

    s.params.ip = '192.168.1.21'
    await ctl.connect(s)
    expect(s.monitor.values).toEqual({})
  })
  it('matches the next suggested host without exceeding the IPv4 range', () => {
    expect(parameters().ip).toBe('192.168.1.20')
    expect(parameters(1).ip).toBe('192.168.1.21')
    expect(parameters(234).ip).toBe('192.168.1.254')
    expect(parameters(235).ip).toBe('192.168.1.20')
  })
  it.each(['', '1.1.2', '1.2.3.256', '1.2.3.-1', '10.10.010.1', 'a.1.2.3', '1e1.1.2.3'])('rejects %s', ip => {
    expect(validate('TCP', { ...parameters(), ip })?.key).toBe('ip')
  })
  it.each(['', '0', '65536', '500.1', '1e2'])('rejects port %s', port => {
    expect(validate('TCP', { ...parameters(), port })?.key).toBe('port')
  })
  it('accepts both endpoints and preserves port suffix', () => {
    expect(validate('TCP', parameters())).toBeNull()
    expect(validate('RTU', { ...parameters(), serial: 'COM12' })).toBeNull()
    expect(validate('RTU', parameters())?.key).toBe('serial')
    expect(compactName('255.255.255.255:65535')).toBe('255.255.…55:65535')
  })
  it('keeps the session offline when opening fails', async () => {
    const s = newSession('s2', 'RTU', { ...parameters(), serial: 'COM22' })
    const ctl = new Controller(async () => { throw Error('COM22 被占用，请关闭占用程序后重新打开串口') })
    await ctl.connect(s)
    expect(s.linkError).toContain('COM22 被占用')
    expect(linkStatus(s)).toBe('串口未打开')
    expect(canSend(s)).toBe(false)
  })
  it('distinguishes a refused connection from a remote close after a completed write', async () => {
    const s = session()
    const ctl = new Controller((async (action: string) => {
      if (action === 'open') throw Error('设备拒绝连接，请检查端口')
      return raw('A0')
    }) as Call)
    await ctl.connect(s)
    expect(linkStatus(s)).toBe('连接失败')
    s.generation = 42
    s.busy = true
    s.result = 'waiting'
    ctl.receive(s, 42, { type: 'tx', time: '11:22:33.444', hex: 'A0', note: '', status: '' })
    ctl.receive(s, 42, { type: 'closed', time: '11:22:33.455', hex: '', note: '设备已断开连接', status: 'closed' })
    expect(linkStatus(s)).toBe('未连接')
    expect(s.linkError).toBe('设备已断开连接')
    expect(s.busy).toBe(false)
    expect(s.result).toBe('')
    expect(s.rows.map(row => row.type)).toEqual(['tx'])
    expect(canSend(s)).toBe(false)
  })
  it('retains an actual write failure after the underlying link closes', () => {
    const s = session()
    s.generation = 1
    s.busy = true
    const ctl = new Controller((async () => raw('00')) as Call)
    const failed: LinkEvent = { type: 'failed', time: '11:22:33.333', hex: '', note: '连接中断，已发送 0 字节', status: 'failed' }
    ctl.receive(s, 1, failed)
    ctl.receive(s, 1, { ...failed, type: 'closed', note: '连接已断开', status: 'closed' })
    expect(s.result).toBe('failed')
    expect(s.resultNote).toBe(failed.note)
    expect(s.rows).toEqual([failed])
    expect(s.tx + s.rx).toBe(0)
  })
})

describe('preview ordering and send gate', () => {
  it('keeps the most recent edit when replies arrive in reverse order', async () => {
    const resolvers: ((r: Preview) => void)[] = []
    const s = session()
    s.generation = 4
    const ctl = new Controller((() => new Promise<Preview>(resolve => resolvers.push(resolve))) as Call)
    s.raw = '01'
    const first = ctl.validateDraft(s)
    s.raw = '02'
    const second = ctl.validateDraft(s)
    expect(canSend(s)).toBe(false)
    resolvers[1](raw('02'))
    await second
    resolvers[0](raw('01'))
    await first
    expect(s.preview?.hex).toBe('02')
    expect(s.version).toBe(2)
    expect(canSend(s)).toBe(true)
  })
  it('keeps rejected draft and preceding valid parameters', async () => {
    const s = session()
    s.assisted = s.editingHex = true
    s.frame = 'C1'
    const before = { ...activeForm(s) }
    const ctl = new Controller((async () => ({ error: '长度错误', invalidField: 'fn' })) as Call)
    await ctl.validateDraft(s)
    expect(s.frame).toBe('C1')
    expect(activeForm(s)).toEqual(before)
    expect(s.invalid).toBe('frame')
    expect(s.error).toBe('长度错误')
    expect(canSend(s)).toBe(false)
  })
  it('decodes manual TID and updates only the matching operation', async () => {
    const s = session()
    s.assisted = s.editingHex = true
    s.reading.addr = '256'
    s.writing.coil = '1'
    const response = { ...raw('AB CD 00 00 00 06 07 06 00 22 01 02'),
      fields: { ...s.writing, addr: '34', fn: '6', value: '258', unit: '7', tid: 43981, coil: '' } }
    const ctl = new Controller((async () => response) as Call)
    await ctl.validateDraft(s)
    expect(s.write).toBe(true)
    expect(s.tid).toBe(43981)
    expect(s.writing.value).toBe('258')
    expect(s.writing.coil).toBe('1')
    expect(s.reading.addr).toBe('256')
  })
  it('waits for native TX, rejects repeat and advances an assisted TID only on actual write', async () => {
    const s = session()
    s.generation = 3
    s.tid = 65535
    s.version = 8
    s.assisted = true
    s.preview = raw('FF FF 00 00 00 06 01 03 00 00 00 02')
    const call = vi.fn(async () => undefined)
    const ctl = new Controller(call as Call)
    await Promise.all([ctl.send(s), ctl.send(s), ctl.send(s)])
    expect(call).toHaveBeenCalledTimes(1)
    expect(s.rows).toHaveLength(0)
    expect(s.tid).toBe(65535)
    expect(s.busy).toBe(true)
    ctl.receive(s, 3, { type: 'tx', time: '11:22:33.444', hex: s.preview.hex, note: '', status: '' })
    expect(s.tid).toBe(0)
    expect(s.tx).toBe(1)
  })
  it('ignores old connection events and never creates RX on timeout', () => {
    const s = session()
    s.generation = 8
    s.busy = true
    const ctl = new Controller((async () => raw('00')) as Call)
    const incoming: LinkEvent = { type: 'rx', hex: '09', time: '10:11:12.139', note: '', status: 'reply' }
    ctl.receive(s, 7, incoming)
    expect(s.busy).toBe(true)
    ctl.receive(s, 8, { ...incoming, type: 'timeout', hex: '', status: 'timeout' })
    expect(s.rx).toBe(0)
    expect(s.rows).toHaveLength(1)
    expect(s.result).toBe('timeout')
    ctl.receive(s, 8, { ...incoming, status: '' })
    expect(s.rx).toBe(1)
    expect(s.result).toBe('timeout')
    s.closed = true
    ctl.receive(s, 8, incoming)
    expect(s.rx).toBe(1)
  })
  it('presents the write reminder on the success icon without annotating the bytes', () => {
    const s = session()
    s.generation = 8
    s.busy = s.assisted = s.write = true
    const ctl = new Controller((async () => raw('00')) as Call)
    const incoming: LinkEvent = { type: 'rx', time: '13:11:42.001', hex: '00 01 00 00 00 06 01 06 00 00 00 02', note: '', status: 'reply' }
    ctl.receive(s, 8, incoming)
    expect(s.resultNote).toBe('收到回复，可手动读取核对')
    expect(s.rows[0].note).toBe('')
    s.assisted = false
    ctl.receive(s, 8, incoming)
    expect(s.resultNote).toBe('')
  })
  it('does not show a reply reminder on TCP server assisted write completion', () => {
    const s = newSession('srv', 'TCP', { ...parameters(), role: 'server', localIp: '127.0.0.1', localPort: '5020' })
    s.generation = 2
    s.assisted = s.write = true
    const ctl = new Controller((async () => raw('00')) as Call)
    ctl.receive(s, 2, {
      type: 'tx',
      time: '13:11:42.001',
      hex: '00 01 00 00 00 06 01 06 00 00 00 02',
      note: '',
      status: 'sent',
      peer: '127.0.0.1:50000'
    })
    expect(s.result).toBe('sent')
    expect(s.resultNote).toBe('')
    expect(s.rounds[0].state).toBe('正常')
  })
})
