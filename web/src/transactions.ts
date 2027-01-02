import type { LinkEvent } from './bridge'
import { functions, isSlave, type Session } from './model'
import { decodeReadResponse, updateMonitor } from './monitor'

export const formats = {U16:'无符号 (U16)', I16:'有符号 (I16)', HEX:'十六进制 (HEX)', BIN:'二进制 (BIN)', Float:'浮点 (Float)'}
type Format = keyof typeof formats
export interface Round {
  id:number
  time:string
  indices:number[]
  state:'等待'|'正常'|'异常'|'超时'|'失败'|'回显'|'接收'
  slaveKey?:string
  unit?:number
  ms?:number
  fn?:number
  addr?:number
  qty?:number
  value?:number|string
  response?:string
  open:boolean
  format:Format
}

export const code = (n:number) => n.toString(16).padStart(2,'0').toUpperCase()
const extraFunctions: Record<number, string> = { 15: '写多个线圈', 16: '写多个保持寄存器' }
export const fnName = (n:number) => functions[n-1] || extraFunctions[n] || '自定义'
export const locationText = (t:Round) => t.addr == null ? '—' :
  '地址 '+t.addr+'　'+(t.qty != null ? '数量 '+t.qty : '写入 '+t.value)
export const direction = (r:LinkEvent) => ({tx:'TX',rx:'RX',timeout:'超时',failed:'发送失败',closed:'断开',peers:''})[r.type]
export const size = (r:LinkEvent) => r.hex ? (r.hex.length+1)/3 : 0
const bytes = (hex:string) => hex ? hex.split(' ').map(b=>parseInt(b,16)) : []
function slaveEventKey(r: LinkEvent, tcp: boolean) {
  if (!tcp) return r.peer ?? ''
  const data = bytes(r.hex)
  const tid = data.length >= 2 ? data[0] * 256 + data[1] : -1
  return `${r.peer ?? ''}:${tid}`
}
function newSlaveRound(s: Session, time: string, key: string) {
  const round: Round = { id: ++s.nextRound, time, indices: [], state: '等待', format: 'U16', open: false, slaveKey: key }
  s.rounds.push(round)
  return round
}
function slaveExpectsResponse(s: Session, r: LinkEvent, tcp: boolean) {
  const data = bytes(r.hex)
  const unit = tcp ? data[6] : data[0]
  if (unit == null) return false
  if (!tcp && unit === 0) return false
  if (unit !== +s.params.slaveUnitId) return false
  return s.params.slaveResponse.mode !== 'Silent'
}

export function hasCRC(data:number[]) {
  if (data.length < 4) return false
  let crc = 65535
  for (const b of data) {
    crc ^= b
    for (let i=0;i<8;i++) crc = (crc>>>1) ^ (crc&1 ? 0xa001 : 0)
  }
  return crc === 0
}

function decode(t:Round, data:number[], tcp:boolean) {
  const i = tcp ? 7 : 1
  t.unit = tcp ? data[6] : data[0]
  t.fn = data[i]
  if (!t.fn) return
  if (t.fn >= 1 && t.fn <= 6) {
    if (tcp ? data.length!==12 || data[2] || data[3] || data[4] || data[5]!==6
            : data.length!==8 || !hasCRC(data)) return
    t.addr = data[i+1]*256+data[i+2]
    const word = data[i+3]*256+data[i+4]
    if (t.fn<=4) t.qty = word
    else t.value = t.fn===5 && (word===65280 || !word) ? (word ? '1 开':'0 关') : word
  } else if (t.fn === 15 || t.fn === 16) {
    if (tcp ? data.length < 13 || data[2] || data[3] || (data[4]*256+data[5]) !== data.length - 6
            : data.length < 9 || !hasCRC(data)) return
    t.addr = data[i+1]*256+data[i+2]
    t.qty = data[i+3]*256+data[i+4]
  }
}


export const transactionRetention = 1000

// rounds/rows are owned here. Prune whole old transactions and shift row indices
// atomically so filtering, raw rows, comparison and expanded rounds stay aligned.
export function pruneTransactions(s: Session, limit = transactionRetention) {
  if (s.rounds.length <= limit) return 0
  const remove = s.rounds.length - limit
  const first = s.rounds[remove]
  const shift = first?.indices[0] ?? 0
  s.rounds.splice(0, remove)
  if (!shift) return 0
  s.rows.splice(0, shift)
  for (const round of s.rounds)
    round.indices = round.indices.map(index => index - shift).filter(index => index >= 0)
  return shift
}

export function appendEvent(s:Session, r:LinkEvent) {
  s.logSeq++
  if (isSlave(s)) {
    const tcp = s.protocol === 'TCP'
    const key = slaveEventKey(r, tcp)
    let t: Round | undefined
    if (r.type === 'rx') {
      t = newSlaveRound(s, r.time, key)
      if (r.status !== 'invalid') decode(t, bytes(r.hex), tcp)
      if (r.status === 'invalid' || !slaveExpectsResponse(s, r, tcp)) t.state = '接收'
    } else if (r.type === 'tx') {
      const peerPrefix = tcp ? `${r.peer ?? ''}:` : ''
      const matchByPeer = tcp && bytes(r.hex).length < 2
      for (let i = s.rounds.length - 1; i >= 0; i--) {
        const candidate = s.rounds[i]
        const matches = matchByPeer ? candidate.slaveKey?.startsWith(peerPrefix) : candidate.slaveKey === key
        if (candidate.state === '等待' && matches) { t = candidate; break }
      }
      t ??= newSlaveRound(s, r.time, key)
    } else {
      if (r.type === 'failed') {
        const peerPrefix = tcp ? `${r.peer ?? ''}:` : ''
        for (let i = s.rounds.length - 1; i >= 0; i--) {
          const candidate = s.rounds[i]
          if (candidate.state === '等待' && candidate.slaveKey?.startsWith(peerPrefix)) { t = candidate; break }
        }
      }
      if (!t) {
        const last = s.rounds.at(-1)
        t = last?.state === '等待' ? last : newSlaveRound(s, r.time, key)
      }
    }
    t.indices.push(s.rows.length)
    s.rows.push(r)
    if (r.type === 'tx' && r.status) {
      t.state = r.status === 'exception' ? '异常' : r.status === 'sent' ? '正常' : '失败'
      t.response = r.hex || undefined
    } else if (r.type === 'failed' && r.status === 'failed') {
      t.state = '失败'
    }
    return pruneTransactions(s)
  }
  let t = s.rounds.at(-1)
  if (!t || t.state!=='等待' || r.type==='tx') {
    s.rounds.push({id:++s.nextRound,time:r.time,indices:[],state:r.type==='rx'?'接收':'等待',format:'U16',open:false})
    t = s.rounds.at(-1)!
    if (r.type==='tx') decode(t,bytes(r.hex),s.protocol==='TCP')
  }
  t.indices.push(s.rows.length)
  s.rows.push(r)
  if (t.state==='接收' || !r.status) return pruneTransactions(s)
  t.ms = r.elapsedMs ?? undefined
  if (r.status==='sent') {
    t.state = '正常'
  } else if (r.status==='reply') {
    t.state = r.type==='rx' && !r.matchedHex && t.addr==null && s.rows[t.indices[0]].hex===r.hex ? '回显' : '正常'
    t.response = r.matchedHex ?? undefined
  } else t.state = r.status==='exception'?'异常':r.status==='timeout'?'超时':'失败'
  if (t.state==='正常' && r.status==='reply') updateMonitor(s.monitor,t,s.protocol==='TCP',r.time)
  return pruneTransactions(s)
}

export function registers(t:Round, tcp:boolean) {
  if (t.state!=='正常' || (t.fn!==3 && t.fn!==4)) return []
  const decoded = decodeReadResponse(t, tcp)
  if (!decoded) return []
  const raw = decoded.values.map(item => item.value)
  const bytes = new Uint8Array(raw.length * 2)
  const view = new DataView(bytes.buffer)
  raw.forEach((value, index) => view.setUint16(index * 2, value))
  const out = []
  for (let i=0;i<raw.length;i+=t.format==='Float'?2:1) {
    const n = raw[i]
    const value = t.format==='I16'?(n>32767?n-65536:n):t.format==='HEX'?'0x'+code(n).padStart(4,'0'):
      t.format==='BIN'?n.toString(2).padStart(16,'0'):t.format==='Float'?
        (i+1<raw.length?Number(view.getFloat32(i*2).toPrecision(7)):'—'):n
    out.push({addr:decoded.values[i].address,value})
  }
  return out
}

export function metrics(rounds:Round[]) {
  let ok=0, errors=0, timeout=0, sum=0, timed=0, total=0
  for (const t of rounds) {
    if (t.state==='接收') continue
    total++
    if (t.state==='正常') ok++
    if (t.state==='失败'||t.state==='异常') errors++
    if (t.state==='超时') timeout++
    if ((t.state==='正常'||t.state==='异常') && t.ms!=null) { sum+=t.ms; timed++ }
  }
  const done=ok+errors+timeout
  return {total,ok,errors,timeout,rate:done?Number((100*ok/done).toFixed(1))+'%':'—',avg:timed?Math.round(sum/timed)+' ms':'—'}
}

export function csv(lines:{t:Round,row:LinkEvent}[]) {
  return '\ufeff事务,时间,方向,十六进制原文,功能码,地址,数量,结果,耗时(ms),对端地址\r\n'+lines.map(({t,row})=>
    [t.id,row.time,direction(row),row.hex,t.fn==null?'':code(t.fn),t.addr,t.qty,t.state,t.ms,row.peer ?? ''].join(',')
  ).join('\r\n')
}
