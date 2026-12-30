import { measureFolds } from './fold-performance.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { create, desktop, evidence, listen, settle } from './support.mjs'

// Both user-facing bounds together, with a live peer that validates every
// sequence number. Preserve the actual traffic so it can be checked again.
const app = await desktop(1024,720)
const p = app.page
const server = await listen()
const count = 1000
const interval = 100
const pairs = []
const hex = bytes => bytes.toString('hex').toUpperCase().match(/../g).join(' ')
const faults = []
let buffer = Buffer.alloc(0)
try {
  await create(p,'TCP',server.port)
  const connected = once(server.server,'connection',{signal:AbortSignal.timeout(8000)})
  await p.click('#connect')
  const [socket] = await connected
  socket.setNoDelay(true)
  socket.on('data',chunk=>{
    buffer = Buffer.concat([buffer,chunk])
    while (buffer.length>=12) {
      const frame = buffer.subarray(0,12)
      buffer = buffer.subarray(12)
      const sequence = pairs.length+1
      if (sequence>count || frame.readUInt16BE()!==sequence ||
          frame.subarray(2).toString('hex')!=='00000006010300000002') {
        faults.push('Unexpected request '+hex(frame))
        return
      }
      const exception = sequence%100===0
      const reply = Buffer.from(exception ? '000000000003018302' : '00000000000701030400000001','hex')
      reply.writeUInt16BE(sequence)
      if (!exception) reply.writeUInt16BE(sequence,9)
      pairs.push({ms:Math.round(performance.now()),request:hex(frame),response:hex(reply)})
      socket.write(reply)
      if (sequence%200===0) console.log('Loopback',sequence,'in',pairs.at(-1).ms-pairs[0].ms,'ms')
    }
  })
  await p.waitForSelector('#connect[aria-label="断开"]')
  await p.click('[data-mode="0"]')
  await p.waitForSelector('#send:not([aria-disabled])')
  await p.click('#timer')
  await p.fill('#interval',String(interval))
  await p.fill('#times',String(count))
  await p.click('#start')
  const end = Date.now()+240000
  let lastCount = 0, lastProgress = Date.now()
  while (!faults.length && pairs.length<count && Date.now()<end && Date.now()-lastProgress<10000) {
    await delay(200)
    if (pairs.length!==lastCount) {
      lastCount = pairs.length
      lastProgress = Date.now()
    }
  }
  assert.deepEqual(faults,[])
  assert.equal(pairs.length,count,await p.locator('#timerStatus').innerText())
  await p.waitForSelector('#send:not([aria-disabled])',{timeout:10000})
  await settle(p)
  await delay(350)
  assert.equal(buffer.length,0)
  assert.deepEqual(faults,[])
  const status = await p.locator('#timerStatus').innerText()
  assert.equal(status,'已完成 1000 次　正常 990　异常 10　超时 0')
  assert.equal(await p.locator('.transaction').count(),1000)
  assert.equal(await p.locator('.transaction .outcome.good').count(),990)
  await p.click('#frames')
  await settle(p)
  const log = await p.locator('#records .row').evaluateAll(els=>els.map(el=>[
    el.querySelector('[data-code]')?.dataset.code,el.querySelector('.bytes').childNodes.length ? [...el.querySelector('.bytes').childNodes].filter(n=>!n.classList?.contains('bad')).map(n=>n.textContent).join('') : '',
  ]))
  assert.equal(log.length,count*2)
  pairs.forEach(({request,response},i)=>{
    assert.deepEqual(log[i*2],['TX',request])
    assert.deepEqual(log[i*2+1],['RX',response])
  })
  assert.equal(await p.locator('.recordBlock').count(),Math.ceil(log.length/32))
  const folds = await measureFolds(p)
  console.log('Live 2000 row animation',folds)
  assert.ok(await p.locator('#grid').evaluate(el=>el.scrollHeight-el.scrollTop-el.clientHeight<3))
  await p.click('#toggleMetrics')
  await settle(p)
  assert.ok(await p.locator('#grid').evaluate(el=>el.scrollHeight-el.scrollTop-el.clientHeight<3))
  assert.equal(await p.innerText('#metrics span:first-child b'),'1000')
  await p.locator('#grid').evaluate(el=>{el.scrollTop=4800})
  await settle(p)
  const first = () => p.locator('#grid').evaluate(el=>el.scrollTop)
  const offset = await first()
  await p.click('#toggleMetrics')
  await settle(p)
  assert.equal(await first(),offset)
  await p.click('#request .foldBtn')
  await settle(p)
  assert.ok(await p.isHidden('#request .editorBody'))
  await p.click('#request .foldBtn')
  await settle(p)
  assert.equal(await first(),offset)
  const deltas = pairs.slice(1).map((pair,i)=>pair.ms-pairs[i].ms).sort((a,b)=>a-b)
  const elapsedMs = pairs.at(-1).ms-pairs[0].ms
  // The time of arrival includes OS scheduling and loopback buffering.
  assert.ok(elapsedMs >= interval * (count-1) - 200)
  await p.click('[data-filter="1"]')
  await p.selectOption('#query','RX')
  await p.click('#filterBox .primary')
  await p.click('[data-filter="2"]')
  await p.fill('#query','01 83 02')
  await p.click('#filterBox .primary')
  await p.waitForFunction(()=>document.querySelectorAll('#records .row').length===10)
  // A filtered list reuses the original source indexes. Removing the first
  // pick must promote B to A, even after thousands of rows have accumulated.
  await p.click('#compare')
  const picks = p.locator('#records [data-pick]')
  await picks.first().click()
  await picks.nth(1).click()
  assert.equal(await picks.nth(1).innerText(),'B')
  await picks.first().click()
  assert.equal(await picks.nth(1).innerText(),'A')
  await p.click('#clearFilter')
  await p.waitForFunction(()=>document.querySelectorAll('#records .row').length===2000)
  const selected = p.locator('[data-pick="399"]')
  await selected.scrollIntoViewIfNeeded()
  await settle(p)
  assert.equal(await selected.innerText(),'A')
  assert.equal(await p.locator('[data-pick][aria-pressed=true]').count(),1)
  await p.click('#compare')
  assert.equal(await picks.count(),0)
  const stats = {interval, count, status, rows:log.length, exceptionsShown:10, elapsedMs,
    minMs:deltas[0],medianMs:deltas[499],p95Ms:deltas[949],maxMs:deltas.at(-1)}
  await fs.writeFile(path.join(evidence,'timer-1000.json'),JSON.stringify({stats,pairs,folds},null,2))
  console.log('Timer and live message history passed',stats)
} finally {
  server.close()
  await app.close()
}
