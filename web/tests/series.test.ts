import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import { Controller, canSend, newSession, parameters, type Preview } from '../src/model'
import { locked, running, seriesIssue, seriesText, stopSeries } from '../src/series'
import type { Call, LinkEvent } from '../src/bridge'

const preview = (hex: string): Preview => ({hex, length:hex.split(' ').length, error:null, fields:null, invalidField:null})
const body = '01 03 00 00 00 02'
function setup() {
  const s = reactive(newSession('a','TCP',parameters()))
  s.raw = body
  s.generation = 7
  s.version = 4
  s.preview = preview(body)
  const events: {action:string,id:string,data:Record<string,unknown>}[] = []
  const call = vi.fn(async (action: string, id: string, data: Record<string,unknown>) => {
    events.push({action,id,data})
    if (action === 'preview') return preview(String(data.text)+(data.kind === 'crc' ? ' C4 0B' : ''))
  })
  const ctl = new Controller(call as Call)
  const written = () => events.filter(e => e.action === 'send').map(e=>e.data)
  const event = (type: LinkEvent['type'], status: LinkEvent['status'] = '', hex = '', g = 7) =>
    ctl.receive(s,g,{type,time:'14:00:00.500',status,hex,note:''})
  const tx = () => event('tx','',s.preview!.hex)
  return { s, ctl, written, event, tx, call }
}

describe('bounded, non-overlapping scheduled sends', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  it.each(['disconnect', 'selection', 'broadcast'])('stops when the server target changes (%s)', async change => {
    const { s, ctl, written, tx } = setup()
    s.params.role = 'server'
    const a = { id: 'a', address: '127.0.0.1:3001' }, b = { id: 'b', address: '127.0.0.1:3002' }
    s.peers = [a,b]
    s.targetPeer = change === 'broadcast' ? 'all' : a.id
    expect(ctl.startSeries(s,100,3)).toBe(true)
    tx()
    await vi.advanceTimersByTimeAsync(0)
    if (change === 'selection') s.targetPeer = b.id
    else ctl.receive(s,7,{type:'peers',peers:[b],time:'',status:'',hex:'',note:''})
    await vi.advanceTimersByTimeAsync(250)
    expect(written()).toHaveLength(1)
    expect(s.series?.phase).toBe('stopped')
    if (change === 'disconnect') {
      expect(s.targetPeer).toBe('')
      expect(canSend(s)).toBe(false)
      expect(ctl.startSeries(s,100,3)).toBe(false)
    }
    if (change === 'broadcast') expect(written()[0]).toMatchObject({ target:'all', targetIds:['a','b'] })
  })
  it.each(['first', 'last'])('keeps a failed broadcast result when the failed peer reports %s', async order => {
    const { s, ctl, written } = setup()
    s.params.role = 'server'
    const a = { id: 'a', address: '127.0.0.1:3001' }, b = { id: 'b', address: '127.0.0.1:3002' }
    s.peers = [a,b]
    s.targetPeer = 'all'
    const failed: LinkEvent = { type: 'failed', status: 'failed', time: '', hex: '', peer: a.address, note: '发送至 ' + a.address + ' 失败' }
    const sent: LinkEvent = { type: 'tx', status: 'sent', time: '', hex: body, peer: b.address, note: '' }
    const rows = order === 'first' ? [failed, sent] : [sent, failed]
    expect(ctl.startSeries(s,100,3)).toBe(true)
    for (const row of rows) ctl.receive(s,7,row)
    expect(s.result).toBe('failed')
    expect(s.resultNote).toBe(failed.note)
    ctl.receive(s,7,{type:'peers',peers:[b],time:'',status:'',hex:'',note:''})
    await vi.advanceTimersByTimeAsync(500)
    expect(s.result).toBe('failed')
    expect(s.resultNote).toBe(failed.note)
    expect(s.rows).toEqual(rows)
    expect(s.rounds.map(r => r.state)).toEqual(order === 'first' ? ['失败','正常'] : ['正常','失败'])
    expect(s.series).toMatchObject({ phase: 'failed', sent: 1, ok: 0 })
    expect(written()).toHaveLength(1)

    s.targetPeer = b.id
    const next = ctl.send(s)
    ctl.receive(s,7,sent)
    await next
    expect(s.result).toBe('sent')
    expect(s.resultNote).toBe('')
    expect(written()).toHaveLength(2)
  })
  it.each([[99,1],[60001,1],[500,0],[500,1001],[100.5,3],[400,1.5],[NaN,1]])('rejects %s ms, %s rounds', (ms,times) => {
    const {s,ctl,written} = setup()
    expect(seriesIssue(s,ms,times)).not.toBe('')
    expect(ctl.startSeries(s,ms,times)).toBe(false)
    expect(written()).toEqual([])
  })
  it('rejects pending previews, offline targets and stale invalid frames', () => {
    const {s,ctl,written} = setup()
    expect(seriesIssue(s,60000,1000)).toBe('')
    s.generation = 0
    expect(ctl.startSeries(s,100,1)).toBe(false)
    s.generation = 7
    s.validating = true
    expect(ctl.startSeries(s,100,1)).toBe(false)
    s.validating = false
    s.error = '长度错误'
    expect(ctl.startSeries(s,100,1)).toBe(false)
    expect(written()).toEqual([])
  })
  it('writes immediately but counts confirmed TX only, defers while pending and records each result exactly once', async () => {
    const {s,ctl,written,event,tx} = setup()
    expect(ctl.startSeries(s,500,3)).toBe(true)
    expect(written()).toHaveLength(1)
    expect(seriesText(s)).toContain('0 / 3')
    expect(ctl.startSeries(s,500,3)).toBe(false)
    tx()
    expect(seriesText(s)).toContain('1 / 3')
    event('rx','','10 20')
    await vi.advanceTimersByTimeAsync(1200)
    expect(written()).toHaveLength(1)
    event('rx','reply','01')
    await vi.advanceTimersByTimeAsync(1)
    expect(written()).toHaveLength(2)
    tx()
    event('rx','exception','02')
    expect(locked(s)).toBe(true)
    await vi.advanceTimersByTimeAsync(490)
    await ctl.send(s)
    expect(written()).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(10)
    expect(written()).toHaveLength(3)
    tx()
    event('timeout','timeout')
    await vi.advanceTimersByTimeAsync(4000)
    expect(seriesText(s)).toBe('已完成 3 次　正常 1　异常 1　超时 1')
    expect(running(s)).toBe(false)
    expect(canSend(s)).toBe(true)
    expect(written().map(r=>r.version)).toEqual([4,5,6])
    expect(s.tx).toBe(3)
    expect(s.rx).toBe(3)
  })
  it('uses native CRC preview for both manual and scheduled requests without touching the typed text', async () => {
    const {s,ctl,written,event,tx} = setup()
    s.autoCRC = true
    await ctl.validateDraft(s)
    await ctl.send(s)
    tx()
    event('rx','reply','01')
    await vi.advanceTimersByTimeAsync(0)
    ctl.startSeries(s,100,2)
    tx()
    event('rx','reply','02')
    await vi.advanceTimersByTimeAsync(100)
    tx()
    event('rx','reply','03')
    await vi.advanceTimersByTimeAsync(0)
    expect(written().map(r=>r.text)).toEqual(Array(3).fill(body+' C4 0B'))
    expect(s.raw).toBe(body)
    s.autoCRC = false
    await ctl.validateDraft(s)
    await ctl.send(s)
    expect(written()[3].text).toBe(body)
  })
  it.each(['beforeTx','pending','between','disconnect','remote','closed','generation'])('cancels future rounds on %s',async reason => {
    const {s,ctl,written,event,tx} = setup()
    ctl.startSeries(s,120,4)
    if (reason === 'beforeTx') stopSeries(s)
    tx()
    if (reason === 'pending') stopSeries(s)
    event('rx','reply','01')
    await vi.advanceTimersByTimeAsync(10)
    if (reason === 'between') stopSeries(s)
    if (reason === 'disconnect') await ctl.connect(s)
    if (reason === 'remote') event('closed','closed')
    if (reason === 'closed') s.closed = true
    if (reason === 'generation') s.generation++
    await vi.advanceTimersByTimeAsync(30000)
    expect(written()).toHaveLength(1)
    expect(running(s)).toBe(false)
    expect(seriesText(s)).toBe('已停止，已发送 1 次')
  })
  it('never counts a short write as a completed frame, never retries on write failure',async () => {
    const {s,ctl,written,event} = setup()
    ctl.startSeries(s,400,12)
    event('tx','','01')
    event('failed','failed')
    event('closed','closed')
    await vi.advanceTimersByTimeAsync(10000)
    expect(s.tx).toBe(1)
    expect(written()).toHaveLength(1)
    expect(seriesText(s)).toBe('发送失败，已发送 0 次')
  })
  it('does not arm the next round when stopped during revalidation',async () => {
    const {s,ctl,written,event,tx} = setup()
    ctl.startSeries(s,200,2)
    tx()
    event('rx','reply','01')
    stopSeries(s)
    await vi.advanceTimersByTimeAsync(10000)
    expect(written()).toHaveLength(1)
    expect(seriesText(s)).toBe('已停止，已发送 1 次')
  })
  it('stops on native rejection before a byte has been written',async () => {
    const {s,ctl,call} = setup()
    call.mockRejectedValueOnce(new Error('连接已变更'))
    ctl.startSeries(s,200,4)
    await vi.advanceTimersByTimeAsync(1000)
    expect(s.busy).toBe(false)
    expect(s.resultNote).toBe('连接已变更')
    expect(seriesText(s)).toBe('发送失败，已发送 0 次')
  })
  it('completes multi-round scheduled sending in TCP server mode without waiting for slave replies', async () => {
    const calls: { action: string, args: any }[] = []
    let s!: ReturnType<typeof newSession>
    const ctl = new Controller((async (action, _id, args: any) => {
      calls.push({ action, args })
      if (action === 'preview') return { hex: args.text, length: args.text.split(' ').length, fields: null, error: null, invalidField: null }
      if (action === 'send') {
        ctl.receive(s, s.generation, { type: 'tx', time: '00:00:00.000', hex: args.text, note: '', status: '', peer: '127.0.0.1:50000' })
      }
      return undefined
    }) as Call)
    s = newSession('srv', 'TCP', { ...parameters(), role: 'server', localIp: '127.0.0.1', localPort: '5020' })
    s.generation = 2
    s.peers = [{ id: 'c1', address: '127.0.0.1:50000' }]
    s.targetPeer = 'c1'
    s.raw = body
    await ctl.validateDraft(s)
    expect(ctl.startSeries(s, 100, 3)).toBe(true)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(100)
    await vi.advanceTimersByTimeAsync(100)
    await vi.advanceTimersByTimeAsync(0)
    expect(calls.filter(c => c.action === 'send')).toHaveLength(3)
    expect(running(s)).toBe(false)
    expect(seriesText(s)).toBe('已完成 3 次　正常 3　异常 0　超时 0')
  })
})
