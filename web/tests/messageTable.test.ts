import { afterEach, describe, expect, it } from 'vitest'
import type { LinkEvent } from '../src/bridge'
import {
  diffByteOffsets, filterMessages, getColumnWidths, getMessageTableState,
  resetColumnWidth, resetColumnWidths, resolveColumnWidths, setColumnWidth,
} from '../src/messageTable'
import { Controller, newSession, parameters, type Session } from '../src/model'

const row = (type: LinkEvent['type'], time: string, hex: string): LinkEvent => ({
  type, time, hex, note: '', status: '',
})

afterEach(() => resetColumnWidths())

describe('message filtering', () => {
  const rows = [
    row('tx', '12:30:01.001', '01 03 00 10'),
    row('rx', '12:30:01.012', '01 03 00 10 00 01'),
    row('timeout', '12:31:02.010', ''),
  ]

  it('combines time, direction and whole-byte HEX filters without changing source indexes', () => {
    const visible = filterMessages(rows, ['12:30', 'rx', '00 10'])
    expect(visible).toEqual([{ row: rows[1], index: 1 }])
    expect(filterMessages(rows, ['', 'TX', '']).map(item => item.index)).toEqual([0])
  })

  it('counts hidden replies without marking a scrolled or background table unread', () => {
    const s = newSession('a', 'TCP', parameters())
    s.follow = false
    s.generation = 1
    getMessageTableState(s).filters = ['12:30', 'TX', '03 00']
    const controller = new Controller(async () => { throw Error('No transport call expected') })
    controller.receive(s,1,rows[1])
    controller.receive(s,1,rows[2])
    expect(s.unread).toBe(false)
    expect(s.rx).toBe(1)
    controller.receive(s,1,rows[0])
    expect(s.unread).toBe(true)
    expect(s.rows).toHaveLength(3)
  })

  it('matches a complete byte token and retains status rows for non-HEX filters', () => {
    expect(filterMessages(rows, ['', '', '03 00']).map(item => item.index)).toEqual([0, 1])
    expect(filterMessages(rows, ['', '超时', '']).map(item => item.index)).toEqual([2])
    expect(filterMessages(rows, ['', '', '00 1']).map(item => item.index)).toEqual([])
  })
})

describe('session-scoped table state', () => {
  it('retains a session table state across component remounts without sharing it with another session', () => {
    const a = {} as Session
    const b = {} as Session
    const state = getMessageTableState(a)
    state.filters[0] = '12:30'
    state.comparing = true
    state.picked.push(1)
    expect(getMessageTableState(a)).toBe(state)
    expect(getMessageTableState(b)).toEqual({ filters: ['', '', ''], comparing: false, picked: [] })
  })
})

describe('message table columns', () => {
  it('uses responsive 200px defaults and preserves globally adjusted widths', () => {
    expect(resolveColumnWidths(900, false)).toEqual([200, 200])
    expect(resolveColumnWidths(550, false)).toEqual([104, 93])
    expect(resolveColumnWidths(900, true)).toEqual([200, 200])
    expect(setColumnWidth(0, 120)).toBe(120)
    expect(setColumnWidth(1, 40)).toBe(76)
    expect(getColumnWidths()).toEqual([120, 76])
    expect(resolveColumnWidths(400, false)).toEqual([120, 76])
  })

  it('clamps large widths and resets one column or both columns', () => {
    expect(setColumnWidth(0, 2400)).toBe(1200)
    resetColumnWidths()
    expect(getColumnWidths()).toEqual([null, null])
    setColumnWidth(1, 120)
    expect(resolveColumnWidths(500, false)[1]).toBe(120)
    resetColumnWidth(1)
    expect(getColumnWidths()).toEqual([null, null])
  })
})

describe('offset difference', () => {
  it('returns changed offsets and counts the longer frame for all-byte mode', () => {
    expect(diffByteOffsets('01 03 00 01', '01 04 00 01 FF')).toEqual({ offsets: [1, 4], length: 5 })
  })

  it('returns no differing offsets for identical frames', () => {
    expect(diffByteOffsets('01 03', '01 03')).toEqual({ offsets: [], length: 2 })
  })
})
