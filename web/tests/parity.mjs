import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs/promises'
import { once } from 'node:events'
import { PNG } from 'pngjs'
import { compactReference, create, desktop, evidence, layouts, listen, prototype, root, settle } from './support.mjs'

const reference = await fs.readFile(prototype, 'utf8')
const css = await fs.readFile(path.join(root, 'web/src/prototype.css'), 'utf8')
assert.equal(css.trim().replaceAll('\r',''), reference.match(/<style>([\s\S]*?)<\/style>/)[1].trim().split(/\r?\n/).filter(line => !line.trim().startsWith('#sim') && !line.includes('交互探索页')).join('\n'))
const rows = []
const selectors = ['#toggleLibrary','#toggleMetrics','#metricsDrawer','#metrics','#streamTools','.transaction','.regCard','.wire','#preview','.sendLine','#editLink','.brand img', '.lockup', '.sideGroupToggle', '.sideGroupToggle > span', '.sideGroupClip', '#options', '.recent time', '.recent small', '#toggleRail', '#rail', '#tabs', '.session', '#add', 'header', '#newTab', '.tabGroup', '.tabGroup button',
  '.side', '#startPage', '#startPage h1', '.launch button', '.recent button', '.session span', 'main', 'main > section:not(#linkCard)', '#linkCard', '#applyLink', 'main h2', '#findPacket', '#connect', '#linkCard label', '#linkCard input',
  '#linkCard select', '.row.head', '#records', '#records .row', '#records .bytes', '#metrics .volume', '#metrics b',
  '#head select[aria-label="结果"]', '#grip', '#request .segment', '#request .segment button', '#parameters label', '#parameters input', '#parameters select',
  '.editorBody', '.rawField', '#request textarea', '#tool textarea', '.previewLine', '#summary', '#send', '#motion', 'dialog[open]', '#setup[open] button',
  '#setup[open] input', '#setup[open] select', '#grid', '#head .th', '#head [data-filter]', '[data-col]', '#compare',
  '#clearFilter', '#choose', '#viewDiff', '#records .direction', '#filterBox', '#query',
  '#timerStatus', '.lastState', '#request .tools', '.tools button', '#notice', '#notice button',
  '#toolName', '#toolBody', '#toolBody .fields', '#toolBody .pane', '#tool button', '#tool input', '#tool label',
  '#matrix', '#matrix th', '#matrix td', '#matrix td span', '#terminal', '#prompt', '#command', '#console', '#console b']
async function geometry(page) {
  return page.evaluate(selectors => {
    const all = {}
    for (const q of selectors) {
      const nodes = [...document.querySelectorAll(q)].filter(el =>
        el.getClientRects().length && el.checkVisibility() && !el.closest('.sideGroupBody[inert]') && (el.id !== 'grid' || el.clientHeight > 0))
      all[q] = nodes.map(el => {
        const { x, y, width, height } = el.getBoundingClientRect()
        const style = getComputedStyle(el)
        return [x, y, width, height, style.backgroundColor, style.color, style.fontSize, style.lineHeight,
          style.fontWeight, style.padding, style.borderRadius, style.boxShadow, style.outline, style.outlineOffset]
      })
    }
    return all
  }, selectors)
}

async function compare(a, b, label, width, height, scale) {
  if (['recent','closed-tab','recent-all'].includes(label)) {
    const times = await a.evaluate(() => JSON.parse(localStorage.getItem('FrameBack.sessionHistory.v1')).map(x=>x.opened))
    await b.evaluate(times => {
      recent.forEach((item,i) => item.opened = times[i])
      drawStart()
    },times)
  }
  // Blur both surfaces, then let fades finish. Only the reference is hydrated
  // with actual records. No production elements or styles are replaced.
  for (const page of [a,b]) {
    await page.mouse.move(3, 3)
    if (label === 'keyboard') {
      await page.locator('#raw').press('Tab')
      await page.keyboard.press('Escape')
      assert.equal(await page.evaluate(() => document.activeElement.id), 'send')
    } else await page.evaluate(() => document.activeElement?.blur())
    if (label === 'tab-hover') await page.locator('#sessionTabs [role=tab]').first().hover()
    if (label === 'side-hover') await page.locator('#rail .side').hover({ position:{ x:12, y:16 } })
    await settle(page)
  }
  const [left, right] = await Promise.all([geometry(a), geometry(b)])
  const mismatches = selectors.filter(s => JSON.stringify(left[s]) !== JSON.stringify(right[s]))
  const clock = () => a.evaluate(()=>document.querySelector('#elapsed')?.textContent)
  let one, two
  for (let attempt=0;attempt<4;attempt++) {
    const before=await clock()
    if(before) await b.evaluate(value=>{
      const el=document.getElementById('elapsed')
      if(el) {
        window.clockObserver?.disconnect()
        el.textContent=value
        const o=new MutationObserver(()=>{if(el.textContent!==value)el.textContent=value})
        window.clockObserver=o
        o.observe(el,{childList:true})
        setTimeout(()=>o.disconnect(),250)
      }
    },before)
    ;[one,two]=await Promise.all([a.screenshot(),b.screenshot()])
    if(before===await clock())break
  }
  const actual = PNG.sync.read(one)
  const ref = PNG.sync.read(two)
  const key = [width, height, scale, label].join('-')
  assert.deepEqual([actual.width, actual.height], [ref.width, ref.height], key + ' render size')
  // Compare the full viewport, except the native caption controls and the
  // exact strip formerly occupied by the prototype scenario selector.
  const firstButton = await a.locator('.windowButtons button').first().boundingBox()
  const lastButton = await a.locator('.windowButtons button').last().boundingBox()
  const windowButtons = { ...firstButton, width: lastButton.x + lastButton.width - firstButton.x }
  const referenceSettings = await b.locator('#settings').boundingBox()
  const currentSettings = await a.locator('#settings').boundingBox()
  const scenarioBox = await b.locator('#scene').boundingBox()
  const badge = await b.locator('#sim').boundingBox()
  const excluded = [[Math.min(windowButtons.x,badge.x),Math.max(windowButtons.x + windowButtons.width,badge.x + badge.width),
    Math.min(windowButtons.y,badge.y),Math.max(windowButtons.y + windowButtons.height,badge.y + badge.height)]]
  if (referenceSettings && currentSettings && scenarioBox) {
    excluded.push([referenceSettings.x, referenceSettings.x + referenceSettings.width,
      referenceSettings.y, Math.max(scenarioBox.y + scenarioBox.height, currentSettings.y + 1)])
  }
  const covered = new Uint8Array(actual.width * actual.height).fill(1)
  for (const [l,r,t,d] of excluded) for (let y = Math.max(0,Math.round(t*scale)); y < Math.min(actual.height,Math.round(d*scale)); y++) {
    const i = y * actual.width
    covered.fill(0, i + Math.max(0, Math.round(l*scale)), i + Math.min(actual.width,Math.round(r*scale)))
  }
  let compared = 0, different = 0, strong = 0
  const zones = {}
  for (let i = 0; i < covered.length; i++) if (covered[i]) {
    compared++
    let max = 0
    for (let offset = 4*i; offset < 4*i+3; offset++) max = Math.max(max,Math.abs(actual.data[offset]-ref.data[offset]))
    if (max > 0) different++
    if (max > 8) {
      strong++
      const zone = Math.floor(i / actual.width / scale / 50) * 50
      zones[zone] = (zones[zone] || 0) + 1
    }
  }
  const item = { key, components: Object.values(left).flat().length, mismatches, excluded, compared, different, strong,
    motion: await a.evaluate(() => document.querySelector('#motion').value),
    reducedMotion: await a.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches),
    ratio: Number((different / compared).toFixed(7)), strongRatio: Number((strong / compared).toFixed(7)) }
  console.log(key, item.components, mismatches.join(','), different + '/' + compared, 'delta>8', strong)
  if (mismatches.length || strong > 0) {
    console.log('Layout differences', JSON.stringify(mismatches.slice(0, 3).map(k=>[k,left[k],right[k]])).slice(0,900), zones)
  }
  await fs.writeFile(path.join(evidence, key + '-app.png'), one)
  await fs.writeFile(path.join(evidence, key + '-reference.png'), two)
  rows.push(item)
}

async function scenario(width, height, scale) {
  const app = await desktop(width, height, scale, {compare:true})
  const p = app.page
  let referenceWindow
  const peer = await listen()
  try {
    referenceWindow = await desktop(width, height, scale, {reference:true,compare:true})
    const ref = referenceWindow.page
    await compactReference(ref)
    const device = await p.evaluate(() => [innerWidth,innerHeight,devicePixelRatio])
    console.log('WebView2 actual viewport', device)
    assert.deepEqual(device, [width, height, scale])
    assert.deepEqual(await ref.evaluate(() => [innerWidth,innerHeight,devicePixelRatio]), device)
    await compare(p,ref,'start',width,height,scale)
    await compare(p,ref,'tab-hover',width,height,scale)
    await compare(p,ref,'side-hover',width,height,scale)
    for (const view of [p,ref]) {
      await view.click('#options')
      await view.selectOption('#motion','off')
      await view.keyboard.press('Escape')
      await view.click('[data-launch=TCP]')
      await view.waitForSelector('#new-ip:focus')
      assert.equal(await view.innerText('#setupTitle'),'新建 TCP 会话')
      assert.ok(await view.isHidden('#setup .protocols'))
    }
    await compare(p,ref,'quick',width,height,scale)
    for (const view of [p,ref]) {
      await view.click('#cancel')
      await view.selectOption('#motion','auto',{force:true})
    }
    const initialConnect = once(peer.server, 'connection')
    await create(p, 'TCP', peer.port)
    await initialConnect
    await p.waitForSelector('#connect[aria-label="断开"]')
    await p.click('#connect')
    await p.waitForSelector('#connect[aria-label="连接"]')
    await p.click('#transactions')
    await ref.evaluate(port => {
      const a = create('TCP')
      a.ip = '127.0.0.1'
      a.port = String(port)
      sessions.splice(0,sessions.length,a)
      change(a)
    }, peer.port)
    const check = label => compare(p, ref, label, width, height, scale)
    const checkHorizontalFit = async () => {
      // scrollWidth and clientWidth can be equal with one physical pixel of overflow.
      const offset = await p.locator('#grid').evaluate(el => {
        el.scrollLeft = 100
        const x = el.scrollLeft
        el.scrollLeft = 0
        return x
      })
      assert.equal(offset,0,'Default columns should fit at '+width+' and scale '+scale)
    }
    await check('raw')
    await checkHorizontalFit()
    for (const view of [p,ref]) await view.click('#toggleSessions')
    await check('session-group-collapsed')
    for (const view of [p,ref]) await view.click('#toggleSessions')
    for (const view of [p,ref]) await view.click('#newTab')
    await check('recent')
    for (const view of [p,ref]) await view.click('[data-recent="0"]')
    for (const view of [p,ref]) {
      await view.locator('.tabGroup').first().hover()
      await view.locator('.tabClose').first().click()
    }
    await check('closed-tab')
    for (const view of [p,ref]) await view.click('[data-recent="0"]')
    for (const view of [p, ref]) {
      // Compare still dialogs without transient GPU scale layers. Independently
      // compare the full motion keyframes of both surfaces in motion-parity.mjs.
      await view.selectOption('#motion','off',{force:true})
      await view.click('#add')
    }
    await check('protocol')
    for (const view of [p,ref]) {
      await view.click('[data-protocol=TCP]')
      assert.equal(await view.inputValue('#new-ip'),'192.168.1.21')
      assert.equal(await view.inputValue('#new-port'),'502')
    }
    await check('create-tcp')
    for (const view of [p, ref]) {
      assert.equal(await view.locator('.session').count(), 1, 'Editing connection fields cannot create a session')
      assert.equal(await view.locator('#setup[open]').count(), 1)
      await view.keyboard.press('Escape')
      await view.selectOption('#motion','auto',{force:true})
      for (let i = 0; i < 4; i++) await view.locator('#grip').press('ArrowUp')
    }
    await check('resized')
    for (const view of [p,ref]) {
      await view.evaluate(()=>{
        const grip = document.getElementById('grip')
        for(const key of ['ArrowDown','ArrowDown','ArrowUp','ArrowUp']) {
          grip.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}))
        }
      })
      await settle(view)
      const remaining = await view.locator('#grid').evaluate(el=>el.scrollHeight-el.clientHeight-el.scrollTop)
      assert.ok(Math.abs(remaining)<3, 'The empty state must follow a rapid resize: '+remaining)
    }
    const both = fn => Promise.all([p,ref].map(fn))
    const click = selector => both(view => view.click(selector))
    const fill = (selector,text) => both(view => view.fill(selector,text))
    const escape = () => both(view => view.keyboard.press('Escape'))
    await both(view=>view.dblclick('#grip'))
    await p.evaluate(()=>{
      window.captures=[]
      window.chrome.webview.addEventListener('message',({data})=>{
        if(data.type==='event')window.captures.push(data.data)
      })
    })
    const pair=once(peer.server,'connection')
    await p.click('#connect')
    const [socket]=await pair
    await p.waitForSelector('#connect[aria-label="断开"]')
    await ref.evaluate(local => { window.__localAddr = local; s.online = true; s.connectedAt = Date.now(); draw() }, '127.0.0.1:' + socket.remotePort)
    await check('empty')
    await click('#editLink')
    await check('editing')
    await click('#editLink')
    const request='00 01 00 00 00 06 01 03 00 00 00 02'
    await both(view=>view.selectOption('#motion','off',{force:true}))
    await fill('#raw',request)
    // Feed only the reference page with the independently observed transport events.
    const sync = async () => {
      const events=await p.evaluate(()=>window.captures)
      await ref.evaluate(events=>{
        for(const e of events.slice(s.rows.length)) {
          const type={tx:'TX',rx:'RX',timeout:'超时',failed:'发送失败'}[e.type]
          append(s,type,e.hex,e.note)
          const t=s.rounds.at(-1)
          s.rows.at(-1).time=e.time
          if(type==='TX')t.time=e.time
          if(e.elapsedMs!=null)t.ms=e.elapsedMs
          if(e.status==='reply')t.state='正常'
        }
        redrawTable()
      },events)
    }
    await p.waitForSelector('#send:not([aria-disabled])')
    const sent=once(socket,'data')
    await p.click('#send')
    assert.equal((await sent)[0].toString('hex'),'000100000006010300000002')
    await p.waitForSelector('[data-round="1"]')
    await sync()
    await ref.evaluate(()=>{s.busy=true;draw()})
    await check('waiting')
    socket.write(Buffer.from('000100000007010304000c0001','hex'))
    await p.waitForSelector('.outcome.good')
    await sync()
    await ref.evaluate(()=>{s.busy=false;draw()})
    await check('connected')
    await checkHorizontalFit()
    await click('#toggleMetrics')
    await check('metrics-drawer')
    await click('#toggleMetrics')
    await both(settle)
    await click('[data-round="1"]')
    await check('registers')
    for(const f of ['I16','BIN','Float','HEX']) {
      await both(view=>view.selectOption('.registers select',f))
      await check('format-'+f.toLowerCase())
    }
    await click('[data-round="1"]')
    await both(view=>view.locator('[data-col="3"]').press('ArrowLeft'))
    await check('round-width')
    assert.equal(await p.locator('#resetCols').count(),0)
    await both(view=>view.locator('[data-col="3"]').dblclick())
    await both(view=>view.selectOption('#funcFilter','3'))
    await both(view=>view.selectOption('#head select[aria-label="结果"]','正常'))
    await fill('#findPacket','000C')
    await check('round-filter')
    await click('#clearFilter')
    await click('#frames')
    await check('frames')
    await checkHorizontalFit()
    const time=await p.locator('#records .row time').first().innerText()
    await check('keyboard')
    await click('[data-filter="1"]')
    await check('direction-filter')
    await both(view => view.selectOption('#query','TX'))
    await click('#filterBox .primary')
    await click('[data-filter="0"]')
    await fill('#query',time.slice(0,5))
    await click('#filterBox .primary')
    await click('[data-filter="2"]')
    await fill('#query','01 03')
    await check('byte-filter')
    await click('#filterBox .primary')
    await check('filtered')
    await click('[data-filter="2"]')
    await fill('#query','FE 43')
    await click('#filterBox .primary')
    await check('empty-filter')
    await click('#clearFilter')
    await both(async view => {
      const col = view.locator('[data-col="0"]')
      const box = await col.boundingBox()
      await view.mouse.move(box.x+7,box.y+7)
      await view.mouse.down()
      await view.mouse.move(box.x+37,box.y+7)
      await view.mouse.up()
      await view.locator('[data-col="1"]').press('ArrowLeft')
    })
    await check('columns')
    assert.equal(await p.locator('#resetCols').count(),0)
    for(const i of [0,1]) await both(view=>view.locator('[data-col="'+i+'"]').dblclick())
    await click('#compare')
    await click('[data-pick="0"]')
    await check('choose')
    await click('[data-pick="1"]')
    await click('#viewDiff')
    await check('diff')
    await click('#allBytes')
    await check('all-bytes')
    await click('#dismiss')
    await click('#compare')
    await both(view => view.locator('#records .row .bytes').last().dblclick())
    await p.waitForFunction(()=>document.querySelector('#summary').textContent==='13 字节')
    await check('reused')
    await click('#notice button')
    await fill('#raw','01 03 00 00 00 02')
    await click('#crc')
    await p.waitForFunction(()=>document.querySelector('#summary').textContent.includes('C4 0B'))
    await check('crc')
    await click('#timer')
    await fill('#interval','600')
    await fill('#times','1')
    await check('timer')
    await fill('#interval','70')
    await check('timer-error')
    await fill('#interval','600')
    const scheduled = once(socket,'data',{ signal:AbortSignal.timeout(5000) })
    await p.click('#start')
    const [scheduledRequest] = await scheduled
    assert.equal(scheduledRequest.toString('hex'),'010300000002c40b')
    await p.waitForFunction(()=>document.querySelector('#timerStatus').textContent.startsWith('1 / 1'))
    await sync()
    await ref.evaluate(()=>{
      $('tool').close()
      s.busy=true
      s.run={sent:1,total:1,interval:600,ok:0,errors:0,timeouts:0}
      draw()
    })
    await check('timer-running')
    socket.write(Buffer.from('41a500ff','hex'))
    await p.waitForFunction(()=>document.querySelector('#timerStatus').textContent.startsWith('已完成 1 次'))
    await sync()
    await ref.evaluate(()=>{s.busy=false;s.run.ok=1;stopTimer('已完成');draw()})
    await check('timer-completed')
    await click('#crc')
    await fill('#raw',request)
    await both(view => view.selectOption('#motion','auto',{force:true}))

    for (const view of [p,ref]) await view.click('[data-mode="0"]')
    await p.waitForFunction(() => document.querySelector('#frame').value.length === 35)
    await check('assembly')
    await fill('#qty','0')
    await p.waitForSelector('#reqError:visible')
    await check('bad-request')
    await fill('#qty','2')
    await click('[data-mode="1"]')
    await check('select-coil')
    for (const view of [p,ref]) await view.selectOption('#coil','1')
    await p.waitForSelector('#preview:not(:empty)')
    await check('coil')
    for (const view of [p,ref]) {
      await view.selectOption('#fn','6')
      await view.fill('#value','1234')
    }
    await p.waitForFunction(() => document.querySelector('#frame').value.endsWith('04 D2'))
    await check('write')
    for (const verdict of ['write-reply','exception','timeout']) {
      const wire = Buffer.from((await p.inputValue('#frame')).replaceAll(' ',''),'hex')
      const sent = once(socket, 'data', {signal:AbortSignal.timeout(6500)})
      await p.click('#send')
      assert.deepEqual((await sent)[0],wire)
      const valid = verdict === 'write-reply'
      const exception = verdict === 'exception'
      const response = valid ? wire : Buffer.from([wire[0],wire[1],0,0,0,3,1,0x86,2])
      if (valid || exception) socket.write(response)
      // Wait for this transaction's acknowledgement or the real 3s timeout.
      await p.waitForSelector('#send:not([aria-disabled])', {timeout:6500})
      await sync()
      await ref.evaluate(tid=>{s.tid=tid;s.nextTid=undefined;draw()},wire.readUInt16BE())
      await check(verdict)
    }
    // Check the live transition at every viewport, including the sticky header.
    // Chromium can reuse a glyph raster from a fractional transition frame.
    // Capture the still through the UI's motion setting, after asserting that
    // the actual animated end state has exactly the same positions and widths.
    const foldedLayout = async view => {
      await settle(view)
      return view.locator('#rail, #toggleRail, #grid, #head, #head .th, #head button, #head [data-col], #records .row')
        .evaluateAll(nodes => nodes.map(el => {
          const { x, y, width, height } = el.getBoundingClientRect()
          return [x, y, width, height, el.getAttribute('aria-valuenow')]
        }))
    }
    await click('#toggleRail')
    const animated = await both(foldedLayout)
    assert.deepEqual(animated[0], animated[1], 'animated collapse layout')
    await click('#toggleRail')
    await both(settle)
    await both(view => view.selectOption('#motion','off',{force:true}))
    await click('#toggleRail')
    assert.deepEqual(await both(foldedLayout), animated, 'static and animated collapse layouts')
    await check('compact')
    for (const view of [p,ref]) {
      await view.click('#toggleRail')
      await settle(view)
      await view.click('#add')
      await view.click('[data-protocol=RTU]')
    }
    await p.waitForSelector('#setup[aria-busy="false"]', { timeout: 10000 }).catch(async error => {
      console.error('RTU setup', await p.locator('#setup').evaluate(el => [el.open, el.ariaBusy, el.innerText]))
      throw error
    })
    if (await p.locator('#new-serial option:not(:disabled)').count()) {
      const actualPort = await p.inputValue('#new-serial')
      await ref.evaluate(port => {
        const list = document.querySelector('#new-serial')
        if (![...list.options].some(o => o.value === port)) list.add(new Option(port,port))
        list.value = port
        list.dispatchEvent(new Event('input',{bubbles:true}))
      },actualPort)
      await check('create-rtu')
      for (const view of [p,ref]) await view.click('#confirm')
      await p.waitForSelector('#connect:not([aria-busy="true"])')
      if (await p.getAttribute('#connect','aria-label') === '关闭串口') {
        await p.click('#connect')
        await p.waitForSelector('#connect[aria-label="打开串口"]')
      } else if (await p.locator('#linkCard').isVisible()) {
        await p.keyboard.press('Escape')
      }
      await p.click('#transactions')
      assert.deepEqual(await p.locator('#request [data-mode]').allTextContents(),['原始十六进制','读取','写入'])
      assert.equal(await p.locator('#request [data-mode]').first().getAttribute('aria-pressed'),'true')
      for (const view of [p,ref]) await view.selectOption('#motion','auto',{force:true})
      await check('rtu')
      for (const view of [p,ref]) await view.click('[data-mode="0"]')
      await p.waitForFunction(() => document.querySelector('#frame').value.length === 23)
      await check('rtu-assembly')
      await fill('#station','999')
      await p.waitForSelector('#reqError:visible')
      await check('bad-station')
      await fill('#station','1')
      for (const view of [p,ref]) {
        await view.click('[data-mode="1"]')
        await view.selectOption('#fn','6')
        await view.fill('#addr','32')
        await view.fill('#value','65000')
      }
      await p.waitForSelector('#preview:not(:empty)')
      await check('rtu-write')
    } else {
      await p.keyboard.press('Escape')
      console.warn('No Windows COM port found for the RTU layout check.')
    }
    await both(view => view.selectOption('#motion','off',{force:true}))
    const cwd = root
    for (const [mode,key] of [['PowerShell','powershell'],['CMD','cmd']]) {
      await click('#add')
      await click('[data-protocol="'+mode+'"]')
      await p.waitForFunction(()=>document.querySelector('#new-cwd').value.length>0)
      await fill('#new-cwd',cwd)
      await check('create-'+key)
      await click('#confirm')
      await p.waitForSelector('#setup[open]',{state:'detached',timeout:18000})
      await p.waitForFunction(mode=>document.querySelector('#terminal h2')?.textContent===mode,mode)
      await p.waitForSelector('#command',{timeout:15000})
      assert.equal(await p.getAttribute('#prompt','title'),cwd)
      await check(key)
      await fill('#command','echo FrameBack')
      await both(view=>view.press('#command','Enter'))
      await p.waitForFunction(()=>document.querySelector('#console').innerText.includes('FrameBack\nFrameBack'))
      await p.waitForSelector('#commandForm button[aria-label=提交命令]')
      await check(key+'-history')
    }
    await click('#newTab')
    await check('recent-all')
    await click('[data-recent="1"]')
    await check('switched')
    await click('#toggleRail')
    await check('rail')
    await click('#toggleRail')
    await both(view=>view.selectOption('#motion','auto',{force:true}))
  } finally {
    peer.close()
    await Promise.all([referenceWindow?.close(),app.close()])
  }
}

{
  const single = process.env.SINGLE_LAYOUT
  const targets = single === 'design' ? layouts.filter(([,h])=>h===905)
    : single === 'narrow' ? [[1024,720,1]]
    : single ? [[1280,800,Number(single)]] : layouts
  for (const [width,height,scale] of targets) await scenario(width,height,scale)
  await fs.writeFile(path.join(evidence, single ? 'parity-subset.json' : 'parity.json'), JSON.stringify(rows, null, 2))
  assert.ok(rows.every(r => !r.mismatches.length), 'reference geometry and style mismatch')
  assert.ok(rows.every(r => r.different === 0), 'pixel differences in shared regions')
}
