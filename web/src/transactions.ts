import type { LinkEvent } from './bridge'
import { functions, isSlave, type Session } from './model'

export const formats = {U16:'无符号', I16:'有符号', HEX:'十六进制', BIN:'二进制', Float:'浮点'}
type Format = keyof typeof formats
export interface Round {
  id:number
  time:string
  indices:number[]
  state:'等待'|'正常'|'异常'|'超时'|'失败'|'回显'|'接收'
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
  t.fn = data[i]
  if (!t.fn) return
  if (t.fn >= 1 && t.fn <= 6) {
    if (tcp ? data.length!==12 || data[2] || data[3] || data[4] || data[5]!==6
            : data.length!==8 || !hasCRC(data)) return
    t.addr = data[i+1]*256+data[i+2]
    const word = data[i+3]*256+data[i+4]
    if (t.fn<=4) t.qty = word
    else t.value = t.fn===5 && (word===65280 || !word) ? (word ? '开':'关') : word
  } else if (t.fn === 15 || t.fn === 16) {
    if (tcp ? data.length < 13 || data[2] || data[3] || (data[4]*256+data[5]) !== data.length - 6
            : data.length < 9 || !hasCRC(data)) return
    t.addr = data[i+1]*256+data[i+2]
    t.qty = data[i+3]*256+data[i+4]
  }
}

export function appendEvent(s:Session, r:LinkEvent) {
  if (isSlave(s)) {
    let t = s.rounds.at(-1)
    if (r.type === 'rx') {
      if (t?.state === '等待') t.state = '接收'
      s.rounds.push({ id: s.rounds.length + 1, time: r.time, indices: [], state: '等待', format: 'U16', open: false })
      t = s.rounds.at(-1)!
      decode(t, bytes(r.hex), s.protocol === 'TCP')
    } else if (!t || t.state !== '等待') {
      s.rounds.push({ id: s.rounds.length + 1, time: r.time, indices: [], state: '等待', format: 'U16', open: false })
      t = s.rounds.at(-1)!
    }
    t.indices.push(s.rows.length)
    s.rows.push(r)
    if (r.type === 'tx' && r.status) {
      t.state = r.status === 'exception' ? '异常' : r.status === 'sent' ? '正常' : '失败'
      t.response = r.hex || undefined
    }
    return
  }
  let t = s.rounds.at(-1)
  if (!t || t.state!=='等待' || r.type==='tx') {
    s.rounds.push({id:s.rounds.length+1,time:r.time,indices:[],state:r.type==='rx'?'接收':'等待',format:'U16',open:false})
    t = s.rounds.at(-1)!
    if (r.type==='tx') decode(t,bytes(r.hex),s.protocol==='TCP')
  }
  t.indices.push(s.rows.length)
  s.rows.push(r)
  if (t.state==='接收' || !r.status) return
  t.ms = r.elapsedMs ?? undefined
  if (r.status==='sent') {
    t.state = '正常'
  } else if (r.status==='reply') {
    t.state = r.type==='rx' && !r.matchedHex && t.addr==null && s.rows[t.indices[0]].hex===r.hex ? '回显' : '正常'
    t.response = r.matchedHex ?? undefined
  } else t.state = r.status==='exception'?'异常':r.status==='timeout'?'超时':'失败'
}

export function registers(t:Round, tcp:boolean) {
  if (!t.response || t.state!=='正常' || !t.qty || t.addr==null || (t.fn!==3 && t.fn!==4)) return []
  const data = bytes(t.response), start = tcp ? 9 : 3
  if (data[start-1]!==t.qty*2 || data.length!==start+t.qty*2+(tcp?0:2)) return []
  const view = new DataView(Uint8Array.from(data).buffer,start)
  const out = []
  for (let i=0;i<t.qty;i+=t.format==='Float'?2:1) {
    const n = view.getUint16(i*2)
    const value = t.format==='I16'?view.getInt16(i*2):t.format==='HEX'?'0x'+code(n).padStart(4,'0'):
      t.format==='BIN'?n.toString(2).padStart(16,'0'):t.format==='Float'?
        (i+1<t.qty?Number(view.getFloat32(i*2).toPrecision(7)):'—'):n
    out.push({addr:t.addr+i,value})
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
