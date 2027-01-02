import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import path from 'node:path'
import { capture, create, desktop, evidence, listen } from './support.mjs'

const host=await desktop(1013,905)
const p=host.page
p.setDefaultTimeout(6500)
const a=await listen(), b=await listen()
try {
  const opened=once(a.server,'connection')
  await create(p,'TCP',a.port)
  const [first]=await opened
  await p.waitForSelector('#editLink[data-link=online]')
  await p.fill('#raw','00 01')
  await p.waitForSelector('#send:not([aria-disabled])')
  await p.press('#connect','Control+Enter')
  await p.press('#editLink','Enter')
  await p.press('#port','Control+Enter')
  assert.ok(await p.isVisible('#linkCard'))
  assert.match(await p.getAttribute('#editLink','title'), /Modbus TCP.*已连接.*\d+:\d+/)
  assert.equal(await p.locator('#records .row').count(),0)
  assert.equal(await p.innerText('#connect'),'断开')
  await p.fill('#port','0')
  await p.click('#applyLink')
  await p.waitForSelector('#linkError:visible')
  assert.ok(!first.destroyed)
  await p.fill('#port',String(b.port))
  await p.evaluate(() => {
    const port = window.chrome.webview
    const original = port.postMessage.bind(port)
    port.postMessage = message => {
      if (message.action === 'disconnect') {
        port.postMessage = original
        throw new Error('断开连接失败')
      }
      return original(message)
    }
  })
  await p.click('#applyLink')
  await p.waitForSelector('#linkError:visible')
  assert.ok(await p.isVisible('#linkCard'))
  assert.equal(await p.innerText('#linkError'),'断开连接失败')
  assert.equal(await p.innerText('#editLink'),'127.0.0.1:'+a.port)
  assert.equal(await p.inputValue('#port'),String(b.port))
  await p.evaluate(() => {
    const port = window.chrome.webview
    const original = port.postMessage.bind(port)
    port.postMessage = message => {
      if (message.action === 'disconnect') {
        port.postMessage = original
        setTimeout(() => original(message), 120)
        return
      }
      return original(message)
    }
  })
  const second=once(b.server,'connection')
  await p.click('#applyLink')
  await p.click('#newTab')
  await p.waitForSelector('#startPage')
  const [socket]=await second
  await p.locator('.session').first().click()
  await p.waitForSelector('#connect[aria-label="断开"]')
  assert.ok(await p.isHidden('#linkCard'))
  assert.equal(await p.innerText('#editLink'),'127.0.0.1:'+b.port)
  await p.click('[data-mode="0"]')
  const read=async n=>{
    await p.waitForSelector('#send:not([aria-disabled])')
    const sent=once(socket,'data')
    await p.locator('#addr').press('Control+Enter')
    assert.equal((await sent)[0].toString('hex'),'000'+n+'00000006010300000002')
    socket.write(Buffer.from('000'+n+'000000','hex'))
    await p.waitForSelector('.lastState[title=等待]')
    socket.write(Buffer.from('07010304ffff0001','hex'))
    await p.waitForSelector('.lastState[title=正常]')
  }
  await read(1)
  assert.equal(await p.getAttribute('#frames','aria-pressed'),'true')
  await p.click('#transactions')
  assert.equal(await p.locator('#streamTools select').count(),0)
  const resultHeader = p.locator('#head #resultFilter')
  await resultHeader.selectOption('异常')
  assert.equal(await p.locator('.transaction').count(),0)
  await p.click('#toggleMetrics')
  await capture(p,'metrics-filtered')
  assert.deepEqual(await p.locator('#metrics b').allTextContents().then(values=>values.filter((_,i)=>i!==2)),
    ['1','100%','1','0','0','12','13'])
  assert.equal(await p.locator('#head .th').nth(4).locator('b').innerText(),'异常')
  await p.click('#frames')
  assert.equal(await p.locator('#resultFilter,#direction').count(),0)
  assert.equal(await p.locator('#head [data-filter]').count(),3)
  assert.ok(await p.locator('#clearFilter').isHidden())
  assert.equal(await p.getAttribute('#toggleMetrics','aria-expanded'),'true')
  await p.click('#toggleMetrics')
  assert.equal(await p.locator('#records .row').count(),3)
  await p.click('[data-filter="1"]')
  await p.selectOption('#query','TX')
  await p.click('#filterBox .primary')
  assert.equal(await p.locator('#records .row').count(),1)
  await p.click('#transactions')
  assert.equal(await resultHeader.inputValue(),'异常')
  await p.click('#clearFilter')
  assert.equal(await resultHeader.inputValue(),'')
  await capture(p,'transaction-header')
  await p.click('[data-round="1"]')
  await p.selectOption('.registers select','I16')
  assert.equal(await p.locator('.registers select option:checked').innerText(),'有符号 (I16)')
  assert.deepEqual(await p.locator('.regCard b').allInnerTexts(),['-1','1'])
  for (const q of ['#preview','.wire code','.regCard']) {
    assert.equal(await p.locator(q).first().evaluate(el=>getComputedStyle(el).userSelect),'text')
  }
  assert.equal(await p.locator('.wire').count(),3)
  await p.click('#frames')
  assert.equal(await p.locator('#records .row').count(),1)
  await p.click('#clearFilter')
  assert.equal(await p.locator('#records .row').count(),3)
  await capture(p,'raw-header')
  await p.locator('#records').press('Control+a')
  const selected=await p.evaluate(()=>getSelection().toString())
  assert.match(selected,/00 01 00 00 00 06 01 03/)
  assert.doesNotMatch(selected,/清空|搜索|成功率|全部结果/)
  await p.evaluate(()=>getSelection().removeAllRanges())
  await p.click('#transactions')
  await p.click('#clearLog')
  assert.equal(await p.locator('.transaction').count(),0)
  await p.click('#notice button')
  assert.equal(await p.locator('.transaction').count(),1)
  await read(2)
  await p.fill('#findPacket','#2')
  assert.equal(await p.locator('.transaction').count(),1)
  const client=await host.context.newCDPSession(p)
  const folder=await fs.mkdtemp(path.join(evidence,'csv-'))
  await client.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:folder})
  await p.click('#exportLog')
  let file
  for(let i=0;i<60 && !file;i++){
    await p.waitForTimeout(100)
    file=(await fs.readdir(folder)).find(n=>n.endsWith('.csv'))
  }
  assert.ok(file,'CSV download')
  const csv=await fs.readFile(path.join(folder,file),'utf8')
  assert.ok(csv.startsWith('\ufeff事务,时间,方向'))
  assert.match(csv,/2,[^,]+,TX,00 02 00 00 00 06 01 03 00 00 00 02,03,0,2,正常,/)
  assert.doesNotMatch(csv,/^1,/m)
  assert.deepEqual(host.errors,[])
  console.log('Reconnect, split TCP response, signed registers, clear/undo, shortcut and filtered CSV passed')
}finally { a.close(); b.close(); await host.close() }
