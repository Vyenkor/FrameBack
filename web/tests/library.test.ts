import { describe, expect, it } from 'vitest'
import { emptyLibrary, findPackets, mergeLibrary, movePacket, readLibrary } from '../src/library'
import { Controller, newSession, parameters } from '../src/model'
import type { Series } from '../src/series'
import type { Call } from '../src/bridge'

function sample() {
  const lib = emptyLibrary()
  lib.folders.unshift({ id:'f', name:'JAKA', packets:[
    {id:'a',name:'读取',hex:'00 aa',note:'备注'}, {id:'b',name:'状态',hex:'bcde',note:''}
  ] })
  return lib
}

describe('local packet library', () => {
  it('retains order, names and notes and normalizes whole bytes', () => {
    const lib = readLibrary(JSON.stringify(sample()))
    expect(lib.folders[0].packets[0]).toEqual({id:'a',name:'读取',hex:'00 AA',note:'备注'})
    expect(findPackets(lib,'0 0 aA')[0].packets[0].id).toBe('a')
    expect(findPackets(lib,'状态')[0].packets[0].id).toBe('b')
    movePacket(lib,'a','f',1)
    expect(lib.folders[0].packets.map(p=>p.id)).toEqual(['b','a'])
    movePacket(lib,'b','')
    expect(lib.folders[1].packets[0].name).toBe('状态')
  })
  it('merges one folder or a full library without overwriting existing content', () => {
    const target = emptyLibrary()
    const lib = readLibrary(JSON.stringify(sample()))
    expect(mergeLibrary(target,{ version:1,folders:[lib.folders[0]] })).toEqual({added:2,skipped:0})
    expect(mergeLibrary(target,lib)).toEqual({added:0,skipped:2})
    lib.folders[0].packets[0].hex = 'FF'
    expect(mergeLibrary(target,lib)).toEqual({added:1,skipped:1})
    expect(target.folders[1].packets.map(p=>p.hex)).toEqual(['00 AA','BC DE','FF'])
  })
  it.each(['A','0 0','G0',''])('rejects the entire file for invalid HEX %s',hex=>{
    const lib=sample()
    lib.folders[0].packets[1].hex=hex
    expect(()=>readLibrary(JSON.stringify(lib))).toThrow()
  })
  it('rejects corrupt identities or unknown formats',()=>{
    const lib=sample()
    lib.folders[0].packets[1].id='a'
    for (const v of [lib,null,{version:2,folders:[]},{}]) expect(()=>readLibrary(JSON.stringify(v))).toThrow()
  })
})

describe('confirmed library send',()=>{
  it.each(['selected', 'all'])('rejects a changed %s destination during asynchronous preview', async mode=>{
    const s = newSession('server','TCP',{ ...parameters(),role:'server' })
    const a = { id:'a',address:'127.0.0.1:3001' }, b = { id:'b',address:'127.0.0.1:3002' }
    s.generation = 2
    s.peers = [a,b]
    s.targetPeer = mode === 'all' ? 'all' : 'a'
    const calls:string[] = []
    const c = new Controller((async (action:string) => {
      calls.push(action)
      if (calls.length === 1) {
        s.peers = [b]
        if (mode === 'selected') s.targetPeer = 'b'
      }
      return { hex:'AA', length:1 }
    }) as Call)
    await c.sendLibrary(s,'AA',2,()=>true)
    expect(calls[0]).toBe('preview')
    expect(calls).not.toContain('send')
    expect(s.busy || s.librarySending).toBe(false)
  })
  it.each(['switched','disconnected','mismatch','timer','old generation'])('blocks %s before writing',async reason=>{
    const s=newSession('id','RTU',parameters())
    s.generation=3
    s.raw='11'
    s.autoCRC=true
    const calls:string[]=[]
    let active=true
    const c=new Controller((async (action:string, _:string, req:{text:string})=>{
      calls.push(action)
      if (reason==='switched') active=false
      if (reason==='disconnected') s.generation=0
      return {hex:reason==='mismatch'?'AA':req.text,length:1}
    }) as Call)
    if (reason==='timer') s.series={phase:'running'} as Series
    await c.sendLibrary(s,'FF',reason==='old generation'?2:3,()=>active)
    expect(calls).not.toContain('send')
    expect(s.raw).toBe('11')
    expect(s.autoCRC).toBe(true)
    expect(s.busy).toBe(false)
    if (reason === 'switched' || reason === 'disconnected') {
      expect(s.result).toBe('')
      expect(s.resultNote).toBe('')
    }
  })

  it('sends exact saved RTU bytes without altering raw draft, autoCRC or write reminder', async () => {
    const s = newSession('rtu1', 'RTU', { ...parameters(), serial: 'COM3' })
    s.generation = 4
    s.raw = '11 22'
    s.autoCRC = true
    s.assisted = true
    s.write = true
    const calls: Array<{ action: string, req: Record<string, unknown> }> = []
    const savedHex = '01 03 00 00 00 02 C4 0B'
    const c = new Controller((async (action: string, _id: string, req: Record<string, unknown>) => {
      calls.push({ action, req })
      if (action === 'preview') {
        const text = typeof req.text === 'string' ? req.text : '01 05 00 00 FF 00 8C 3A'
        return { hex: text, length: text.split(' ').length, fields: null, error: null, invalidField: null }
      }
      return undefined
    }) as Call)

    await c.sendLibrary(s, savedHex, 4, () => true)
    expect(calls.map(x => x.action)).toEqual(['preview', 'send'])
    expect(calls[0].req).toMatchObject({ kind: 'raw', text: savedHex })
    expect(calls[1].req).toMatchObject({ generation: 4, text: savedHex, version: calls[0].req.version })
    expect(s.busy).toBe(true)
    expect(s.librarySending).toBe(true)

    c.receive(s, 4, { time: '12:00:00.000', type: 'tx', hex: savedHex, note: '', status: '', elapsedMs: null })
    c.receive(s, 4, { time: '12:00:00.012', type: 'rx', hex: '01 03 04 00 0A 00 14 DA 35', note: '', status: 'reply', elapsedMs: 12 })

    expect(s.busy).toBe(false)
    expect(s.librarySending).toBe(false)
    expect(s.result).toBe('reply')
    expect(s.resultNote).toBe('')
    expect(s.raw).toBe('11 22')
    expect(s.autoCRC).toBe(true)
    expect(s.assisted).toBe(true)
    expect(s.write).toBe(true)
  })
})
