import { code, fnName, locationText, type Round } from './transactions'
import { formatHexAs, type ConversionFormat } from './conversion'
import { reactive } from 'vue'
import type { LinkEvent } from './bridge'
import type { Session } from './model'

export type MessageFilters = [time: string, direction: string, hex: string]
export type ByteDiff = { offsets: number[], length: number }
export type MessageTableState = { metricsOpen:boolean, raw:boolean, format:ConversionFormat, search:string, fc:string, outcome:string, filters: MessageFilters, comparing: boolean, picked: number[] }

const widths: [number | null, number | null] = reactive([null, null])
const sessionStates = new WeakMap<Session, MessageTableState>()
const minimums = [102, 76] as const


export function getMessageTableState(session: Session): MessageTableState {
  let state = sessionStates.get(session)
  if (!state) {
    state = { metricsOpen:false, raw:true, format:'HEX', search:'', fc:'', outcome:'', filters: ['', '', ''], comparing: false, picked: [] }
    sessionStates.set(session, state)
  }
  return state
}

export function matchesMessage(row: LinkEvent, filters: MessageFilters): boolean {
  const [time, direction, hex] = filters
  const eventType = direction === 'TX' ? 'tx' : direction === 'RX' ? 'rx' :
    direction === '超时' ? 'timeout' : direction === '发送失败' ? 'failed' : direction.toLowerCase()
  return row.time.includes(time) && (!direction || row.type === eventType) &&
    (!hex || (` ${row.hex} `).includes(` ${hex} `))
}

export function matchesRound(state:MessageTableState,t:Round,row:LinkEvent) {
  if (state.raw || state.comparing) {
    if (!matchesMessage(row,state.filters)) return false
  } else if ((state.outcome && state.outcome !== t.state) || (state.fc && String(t.fn) !== state.fc)) return false
  const term=state.search.trim().toLowerCase()
  const formatted = state.format === 'HEX' || !row.hex ? '' : formatHexAs(row.hex, state.format)
  return !term || [row.hex,row.hex.replaceAll(' ',''),formatted,row.time,t.state,t.fn==null?'原始报文':code(t.fn)+' '+fnName(t.fn),locationText(t),'#'+t.id].join(' ').toLowerCase().includes(term)
}

export function orderedRawRows(rounds: Round[], rows: LinkEvent[],
  matches?: (round: Round, row: LinkEvent) => boolean): Array<{ t: Round, row: LinkEvent, index: number }> {
  const roundByIndex = new Map<number, Round>()
  for (const round of rounds) for (const index of round.indices) roundByIndex.set(index, round)
  const result: Array<{ t: Round, row: LinkEvent, index: number }> = []
  rows.forEach((row, index) => {
    const round = roundByIndex.get(index)
    if (round && (!matches || matches(round, row))) result.push({ t: round, row, index })
  })
  return result
}

export function filterMessages(rows: LinkEvent[], filters: MessageFilters): Array<{ row: LinkEvent, index: number }> {
  const result: Array<{ row: LinkEvent, index: number }> = []
  const filtering = filters.some(Boolean)
  rows.forEach((row,index) => {
    if (!filtering || matchesMessage(row, filters)) result.push({row,index})
  })
  return result
}

export function getColumnWidths(): [number | null, number | null] {
  return [...widths]
}

export function setColumnWidth(index: 0 | 1, width: number): number {
  const next = Math.max(minimums[index], Math.min(1200, Math.round(width)))
  widths[index] = next
  return next
}

export function resetColumnWidth(index: 0 | 1): void {
  widths[index] = null
}

export function resetColumnWidths(): void {
  widths[0] = null
  widths[1] = null
}

export function resolveColumnWidths(): [number, number] {
  return [widths[0] ?? 120, widths[1] ?? 84]
}

export function diffByteOffsets(aHex: string, bHex: string): ByteDiff {
  const a = aHex ? aHex.split(' ') : []
  const b = bHex ? bHex.split(' ') : []
  const length = Math.max(a.length, b.length)
  const offsets: number[] = []
  for (let offset = 0; offset < length; offset++) {
    if (a[offset] !== b[offset]) offsets.push(offset)
  }
  return { offsets, length }
}
