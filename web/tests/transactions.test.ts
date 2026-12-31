import { expect, it } from 'vitest'
import { appendEvent, metrics, registers, hasCRC, csv, type Round } from '../src/transactions'
import { newSession, parameters } from '../src/model'
import { roundLayout, roundWidths, changeRoundWidth } from '../src/columnLayout'
import { getMessageTableState, matchesRound } from '../src/messageTable'

const request='00 01 00 00 00 06 01 03 00 10 00 03'
const reply='00 01 00 00 00 09 01 03 06 3F 80 00 00 FF FF'
const base={time:'23:59:59.999',note:'',status:''} as const

it('decodes only complete matched data across reads, retaining the actual chunks',()=>{
  const s=newSession('1','TCP',parameters())
  appendEvent(s,{...base,type:'tx',hex:request})
  appendEvent(s,{...base,type:'rx',hex:'00 01'})
  const t=s.rounds[0]
  expect(registers(t,true)).toEqual([])
  appendEvent(s,{...base,type:'rx',hex:reply.slice(6),status:'reply',matchedHex:reply,time:'00:00:00.004',elapsedMs:5})
  expect(t.indices).toEqual([0,1,2])
  expect(metrics(s.rounds)).toMatchObject({total:1,avg:'5 ms',rate:'100%'})
  expect(registers(t,true).at(-1)).toEqual({addr:18,value:65535})
  t.format='I16'
  expect(registers(t,true).at(-1)?.value).toBe(-1)
  t.format='Float'
  expect(registers(t,true)).toEqual([{addr:16,value:1},{addr:18,value:'—'}])
  t.format='HEX'
  expect(registers(t,true)[0].value).toBe('0x3F80')
  t.format='BIN'
  expect(registers(t,true)[1].value).toBe('0000000000000000')
  expect(registers({...t,response:reply.slice(0,-3)},true)).toEqual([])
})
it('preserves timeout and excludes unsolicited traffic from the success denominator',()=>{
  const s=newSession('2','TCP',parameters())
  appendEvent(s,{...base,type:'tx',hex:request})
  appendEvent(s,{...base,type:'timeout',hex:'',status:'timeout',elapsedMs:3000})
  appendEvent(s,{...base,type:'rx',hex:reply})
  expect(metrics(s.rounds)).toMatchObject({total:1,timeout:1,ok:0,rate:'0%',avg:'—'})
  expect(s.rounds.map(t=>t.state)).toEqual(['超时','接收'])
  const filters=getMessageTableState(s)
  filters.search='地址 16'
  filters.fc='3'
  filters.outcome='超时'
  expect(matchesRound(filters,s.rounds[0],s.rows[0])).toBe(true)
  expect(matchesRound(filters,s.rounds[1],s.rows[2])).toBe(false)
})
it('applies only the active table column filters during switching and byte comparison',()=>{
  const s=newSession('filter','TCP',parameters())
  appendEvent(s,{...base,type:'tx',hex:request})
  appendEvent(s,{...base,type:'rx',hex:reply,status:'reply',matchedHex:reply})
  const filters=getMessageTableState(s)
  expect(filters.raw).toBe(true)
  filters.raw=false
  filters.filters[1]='RX'
  filters.outcome='正常'
  const visible=()=>s.rows.filter(row=>matchesRound(filters,s.rounds[0],row)).map(row=>row.type)
  expect(visible()).toEqual(['tx','rx'])
  filters.outcome='异常'
  expect(visible()).toEqual([])
  filters.fc='4'
  filters.raw=true
  expect(visible()).toEqual(['rx'])
  filters.raw=false
  filters.comparing=true
  expect(visible()).toEqual(['rx'])
  filters.comparing=false
  expect(visible()).toEqual([])
})

it('counts partial writes and their error once',()=>{
  const s=newSession('3','TCP',parameters())
  appendEvent(s,{...base,type:'tx',hex:'00 01'})
  appendEvent(s,{...base,type:'failed',hex:'',status:'failed'})
  expect(metrics(s.rounds)).toMatchObject({total:1,errors:1})
  expect(s.rounds[0].indices).toEqual([0,1])
})
it('recognizes RTU CRC and excludes the trailer from register values',()=>{
  expect(hasCRC([1,3,0,0,0,2,196,11])).toBe(true)
  expect(hasCRC([1,3,0,0,0,2,196,12])).toBe(false)
  const t:Round={id:1,time:base.time,indices:[],open:true,state:'正常',fn:3,addr:0,qty:1,format:'U16',response:'01 03 02 00 0A 38 43'}
  expect(registers(t,false)).toEqual([{addr:0,value:10}])
})
it('fits fractional viewports without shrinking intentionally wider columns',()=>{
  const width = 822 + 2/3
  const columns = roundLayout(width)
  expect(columns.reduce((sum,w)=>sum+w,24)).toBe(822)
  expect(columns.slice(4,6)).toEqual([100,100])
  expect(roundLayout(440).reduce((sum,w)=>sum+w,24)).toBeGreaterThan(440)
})
it('shares trailing width between adjacent columns and resets after a drag',()=>{
  const a=roundLayout(900)
  expect(a.slice(4,6)).toEqual([100,100])
  changeRoundWidth(4,110,a)
  expect(roundLayout(900).slice(4,6)).toEqual([110,90])
  changeRoundWidth(3,a[3]-20,roundLayout(900))
  expect(roundLayout(900).slice(4,6)).toEqual([130,90])
  roundWidths.fill(null)
  expect(roundLayout(900)).toEqual(a)
})
it('completes TCP server write transactions immediately and keeps subsequent peer RX separate',()=>{
  const s=newSession('srv','TCP',{...parameters(),role:'server',localIp:'127.0.0.1',localPort:'5020'})
  appendEvent(s,{...base,type:'tx',hex:'4F 4B',status:'sent',peer:'127.0.0.1:50000'})
  appendEvent(s,{...base,type:'rx',hex:'41 54',status:'',peer:'127.0.0.1:50000'})
  expect(s.rounds.map(r=>r.state)).toEqual(['正常','接收'])
  expect(metrics(s.rounds)).toEqual({total:1,ok:1,errors:0,timeout:0,rate:'100%',avg:'—'})
})
it('exports the peer address as the final CSV field and leaves it empty when absent',()=>{
  const t:Round={id:1,time:base.time,indices:[],open:false,state:'正常',format:'U16'}
  const rows=[
    {t,row:{...base,type:'tx' as const,hex:'01 03',peer:'127.0.0.1:50000'}},
    {t,row:{...base,type:'rx' as const,hex:'01 03',peer:null}},
  ]
  expect(csv(rows)).toBe('\ufeff事务,时间,方向,十六进制原文,功能码,地址,数量,结果,耗时(ms),对端地址\r\n1,23:59:59.999,TX,01 03,,,,正常,,127.0.0.1:50000\r\n1,23:59:59.999,RX,01 03,,,,正常,,')
})
