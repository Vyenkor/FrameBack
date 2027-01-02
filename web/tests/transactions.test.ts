import { expect, it } from 'vitest'
import { appendEvent, metrics, registers, hasCRC, csv, type Round } from '../src/transactions'
import { Controller, newSession, parameters } from '../src/model'
import { roundLayout, roundWidths, changeRoundWidth } from '../src/columnLayout'
import { getMessageTableState, matchesRound, orderedRawRows } from '../src/messageTable'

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
it('uses consistent bit state text in decoded write-single-coil transactions',()=>{
  const s=newSession('bits','TCP',parameters())
  appendEvent(s,{...base,type:'tx',hex:'00 01 00 00 00 06 01 05 00 10 FF 00'})
  expect(s.rounds[0].value).toBe('1 开')
  appendEvent(s,{...base,type:'tx',hex:'00 02 00 00 00 06 01 05 00 10 00 00'})
  expect(s.rounds[1].value).toBe('0 关')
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
it('groups concurrent TCP slave responses with the requesting master and transaction',()=>{
  const s=newSession('slvgrp','TCP',{...parameters(),role:'slave',localIp:'127.0.0.1',localPort:'5020'})
  const req=(tid:number)=>`00 0${tid} 00 00 00 06 01 03 00 00 00 01`
  const res=(tid:number)=>`00 0${tid} 00 00 00 05 01 03 02 00 2A`
  appendEvent(s,{...base,type:'rx',hex:req(1),peer:'127.0.0.1:5001'})
  appendEvent(s,{...base,type:'rx',hex:req(2),peer:'127.0.0.1:5002'})
  appendEvent(s,{...base,type:'tx',hex:res(1),status:'sent',peer:'127.0.0.1:5001'})
  appendEvent(s,{...base,type:'tx',hex:res(2),status:'sent',peer:'127.0.0.1:5002'})
  expect(s.rounds).toHaveLength(2)
  expect(s.rounds[0].indices).toEqual([0,2])
  expect(s.rounds[1].indices).toEqual([1,3])
  expect(s.rounds.map(t=>t.state)).toEqual(['正常','正常'])
  const rawLines=orderedRawRows(s.rounds,s.rows)
  expect(rawLines.map(({index})=>index)).toEqual([0,1,2,3])
  expect(csv(rawLines).split('\r\n').slice(1).map(line=>line.split(',')[3]))
    .toEqual([req(1),req(2),res(1),res(2)])
})

it('keeps an RTU unicast response out of an earlier broadcast transaction',()=>{
  const s=newSession('rtubroadcast','RTU',{...parameters(),role:'slave',serial:'COM3',slaveUnitId:'2'})
  appendEvent(s,{...base,type:'rx',hex:'00 06 00 00 00 99 48 71'})
  appendEvent(s,{...base,type:'rx',hex:'02 03 00 00 00 01 84 39'})
  appendEvent(s,{...base,type:'tx',hex:'02 03 02 00 55 3C 7B',status:'sent'})
  expect(s.rounds).toHaveLength(2)
  expect(s.rounds[0].indices).toEqual([0])
  expect(s.rounds[1].indices).toEqual([1,2])
  expect(s.rounds.map(t=>t.state)).toEqual(['接收','正常'])
})

it('closes TCP slave requests for unmatched stations instead of leaving them waiting',()=>{
  const s=newSession('tcpstation','TCP',{...parameters(),role:'slave',localIp:'127.0.0.1',localPort:'5020',slaveUnitId:'1'})
  const peer='127.0.0.1:5001'
  appendEvent(s,{...base,type:'rx',hex:'00 01 00 00 00 06 02 03 00 00 00 01',peer})
  appendEvent(s,{...base,type:'rx',hex:'00 01 00 00 00 06 01 03 00 00 00 01',peer})
  appendEvent(s,{...base,type:'tx',hex:'00 01 00 00 00 05 01 03 02 00 2A',status:'sent',peer})
  expect(s.rounds).toHaveLength(2)
  expect(s.rounds[0].indices).toEqual([0])
  expect(s.rounds[1].indices).toEqual([1,2])
  expect(s.rounds.map(t=>t.state)).toEqual(['接收','正常'])
})

it('assigns concurrent TCP slave write failures to the failing master transaction',()=>{
  const s=newSession('slavefailgroup','TCP',{...parameters(),role:'slave',localIp:'127.0.0.1',localPort:'5020'})
  const peerA='127.0.0.1:5001'
  const peerB='127.0.0.1:5002'
  const req='00 01 00 00 00 06 01 03 00 00 00 01'
  appendEvent(s,{...base,type:'rx',hex:req,peer:peerA})
  appendEvent(s,{...base,type:'rx',hex:req,peer:peerB})
  appendEvent(s,{...base,type:'tx',hex:'00 01',peer:peerA})
  appendEvent(s,{...base,type:'failed',hex:'',status:'failed',peer:peerA})
  expect(s.rounds[0].indices).toEqual([0,2,3])
  expect(s.rounds[0].state).toBe('失败')
  expect(s.rounds[1].indices).toEqual([1])
  expect(s.rounds[1].state).toBe('等待')
})

it('matches a one-byte partial TCP slave response by peer',()=>{
  const s=newSession('slaveonebyte','TCP',{...parameters(),role:'slave',localIp:'127.0.0.1',localPort:'5020'})
  const peer='127.0.0.1:5001'
  appendEvent(s,{...base,type:'rx',hex:'00 01 00 00 00 06 01 03 00 00 00 01',peer})
  appendEvent(s,{...base,type:'tx',hex:'00',peer})
  appendEvent(s,{...base,type:'failed',hex:'',status:'failed',peer})
  expect(s.rounds).toHaveLength(1)
  expect(s.rounds[0].indices).toEqual([0,1,2])
  expect(s.rounds[0].state).toBe('失败')
})

it('marks a slave transaction failed after a partial response write',()=>{
  const s=newSession('slavepartial','RTU',{...parameters(),role:'slave',serial:'COM3',slaveUnitId:'2'})
  appendEvent(s,{...base,type:'rx',hex:'02 03 00 00 00 01 84 39'})
  appendEvent(s,{...base,type:'tx',hex:'02 03'})
  appendEvent(s,{...base,type:'failed',hex:'',status:'failed',note:'从站响应串口写入中断，已确认发送 2 字节，后续写入结果未知'})
  expect(s.rounds).toHaveLength(1)
  expect(s.rounds[0].indices).toEqual([0,1,2])
  expect(s.rounds[0].state).toBe('失败')
})

it('exports the peer address as the final CSV field and leaves it empty when absent',()=>{
  const t:Round={id:1,time:base.time,indices:[],open:false,state:'正常',format:'U16'}
  const rows=[
    {t,row:{...base,type:'tx' as const,hex:'01 03',peer:'127.0.0.1:50000'}},
    {t,row:{...base,type:'rx' as const,hex:'01 03',peer:null}},
  ]
  expect(csv(rows)).toBe('\ufeff事务,时间,方向,十六进制原文,功能码,地址,数量,结果,耗时(ms),对端地址\r\n1,23:59:59.999,TX,01 03,,,,正常,,127.0.0.1:50000\r\n1,23:59:59.999,RX,01 03,,,,正常,,')
})

it('decodes successful bit and register reads into independent monitor variables',()=>{
  const s=newSession('mon','TCP',parameters())
  appendEvent(s,{...base,type:'tx',hex:request})
  appendEvent(s,{...base,type:'rx',hex:reply,status:'reply',matchedHex:reply,time:'00:00:00.010'})
  expect(s.monitor.values['1:holdingRegisters:16']).toMatchObject({value:16256,updated:'00:00:00.010',changes:0})
  expect(s.monitor.values['1:holdingRegisters:18']?.value).toBe(65535)

  appendEvent(s,{...base,type:'tx',hex:'00 02 00 00 00 06 01 01 00 20 00 0A'})
  appendEvent(s,{...base,type:'rx',hex:'00 02 00 00 00 05 01 01 02 05 02',status:'reply',matchedHex:'00 02 00 00 00 05 01 01 02 05 02',time:'00:00:00.020'})
  expect(s.monitor.values['1:coils:32']?.value).toBe(1)
  expect(s.monitor.values['1:coils:33']?.value).toBe(0)
  expect(s.monitor.values['1:coils:41']?.value).toBe(1)

  s.monitor.paused=true
  appendEvent(s,{...base,type:'tx',hex:request})
  appendEvent(s,{...base,type:'rx',hex:reply,status:'reply',matchedHex:reply,time:'00:00:00.030'})
  expect(s.monitor.values['1:holdingRegisters:16']?.updated).toBe('00:00:00.010')
  s.monitor.paused=false
  appendEvent(s,{...base,type:'tx',hex:request})
  appendEvent(s,{...base,type:'rx',hex:reply.replace('3F 80','3F 81'),status:'reply',matchedHex:reply.replace('3F 80','3F 81'),time:'00:00:00.040'})
  expect(s.monitor.values['1:holdingRegisters:16']).toMatchObject({value:16257,changes:1})
})

it('keeps monitor variables separate for different stations at the same address',()=>{
  const s=newSession('monunits','TCP',parameters())
  const read=(unit:number,tid:number)=>`00 0${tid} 00 00 00 06 0${unit} 03 00 00 00 01`
  const answer=(unit:number,tid:number,value:string)=>`00 0${tid} 00 00 00 05 0${unit} 03 02 00 ${value}`
  appendEvent(s,{...base,type:'tx',hex:read(1,1)})
  appendEvent(s,{...base,type:'rx',hex:answer(1,1,'0A'),status:'reply',matchedHex:answer(1,1,'0A')})
  appendEvent(s,{...base,type:'tx',hex:read(2,2)})
  appendEvent(s,{...base,type:'rx',hex:answer(2,2,'14'),status:'reply',matchedHex:answer(2,2,'14')})
  expect(s.monitor.values['1:holdingRegisters:0']).toMatchObject({unit:1,value:10})
  expect(s.monitor.values['2:holdingRegisters:0']).toMatchObject({unit:2,value:20})
  expect(Object.keys(s.monitor.values)).toHaveLength(2)
})

it('uses the RTU station in monitor keys',()=>{
  const s=newSession('monunits-rtu','RTU',parameters())
  const unit1='01 03 00 00 00 01 84 0A'
  const unit2='02 03 00 00 00 01 84 39'
  const answer1='01 03 02 00 0A 38 43'
  const answer2='02 03 02 00 14 FC 4B'
  appendEvent(s,{...base,type:'tx',hex:unit1})
  appendEvent(s,{...base,type:'rx',hex:answer1,status:'reply',matchedHex:answer1})
  appendEvent(s,{...base,type:'tx',hex:unit2})
  appendEvent(s,{...base,type:'rx',hex:answer2,status:'reply',matchedHex:answer2})
  expect(s.monitor.values['1:holdingRegisters:0']?.value).toBe(10)
  expect(s.monitor.values['2:holdingRegisters:0']?.value).toBe(20)
})

it('retains only the latest transaction window without breaking row indexes or monitor state',()=>{
  const s=newSession('prune','TCP',parameters())
  appendEvent(s,{...base,type:'tx',hex:request})
  appendEvent(s,{...base,type:'rx',hex:reply,status:'reply',matchedHex:reply})
  for(let i=0;i<1000;i++) appendEvent(s,{...base,type:'tx',hex:request,time:'00:00:01.'+String(i).padStart(3,'0')})
  expect(s.rounds).toHaveLength(1000)
  expect(s.rows).toHaveLength(1000)
  expect(s.rounds[0].id).toBe(2)
  expect(s.rounds[0].indices[0]).toBe(0)
  expect(s.rows[s.rounds[0].indices[0]].type).toBe('tx')
  expect(s.rounds.at(-1)!.indices.every(index=>s.rows[index])).toBe(true)
  expect(s.monitor.values['1:holdingRegisters:16']?.value).toBe(16256)
})


it('shifts byte-comparison selections and keeps raw filtering valid after retention pruning',()=>{
  const s=newSession('prune-ui','TCP',parameters())
  s.generation=7
  const ctl=new Controller((async()=>undefined) as any)
  const tx=(time='00:00:00.000')=>({...base,type:'tx' as const,hex:request,time})
  ctl.receive(s,7,tx())
  ctl.receive(s,7,{...base,type:'rx',hex:reply,status:'reply',matchedHex:reply})
  for(let i=0;i<999;i++) ctl.receive(s,7,tx('00:00:01.000'))
  const firstRetained=s.rows[2]
  const later=s.rows[100]
  const state=getMessageTableState(s)
  state.picked=[2,100]
  ctl.receive(s,7,tx('00:00:02.000'))
  expect(s.rounds).toHaveLength(1000)
  expect(state.picked).toEqual([0,98])
  expect(s.rows[state.picked[0]]).toBe(firstRetained)
  expect(s.rows[state.picked[1]]).toBe(later)
  state.filters[1]='TX'
  expect(s.rounds[0].indices.some(i=>matchesRound(state,s.rounds[0],s.rows[i]))).toBe(true)
  expect(s.rows[state.picked[0]].hex).toBe(request)
})

