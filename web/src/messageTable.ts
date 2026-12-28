import type { LinkEvent } from './bridge'
import type { Session } from './model'

export type MessageFilters = [time: string, direction: string, hex: string]
export type ByteDiff = { offsets: number[], length: number }
export type MessageTableState = { filters: MessageFilters, comparing: boolean, picked: number[] }

const widths: [number | null, number | null] = [null, null]
const sessionStates = new WeakMap<Session, MessageTableState>()
const minimums = [102, 76] as const
const defaultMinimums = [104, 80] as const

export function getMessageTableState(session: Session): MessageTableState {
  let state = sessionStates.get(session)
  if (!state) {
    state = { filters: ['', '', ''], comparing: false, picked: [] }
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

export function resolveColumnWidths(containerWidth: number, comparing: boolean): [number, number] {
  const available = containerWidth - 34 - (comparing ? 36 : 0)
  const base = Math.min(200, Math.floor((available - 330) / 2))
  return widths.map((width, index) => width ?? Math.max(defaultMinimums[index], base)) as [number, number]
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
