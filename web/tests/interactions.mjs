import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { capture, create, desktop, evidence, listen, settle } from './support.mjs'

const app = await desktop()
const { page: p } = app
const peer = await listen()
const modes = []
const ready = () => p.waitForSelector('#send:not([aria-disabled])')
const focus = () => p.evaluate(() => document.activeElement.id || document.activeElement.tagName)
const box = selector => p.locator(selector).boundingBox()
const geometry = () => p.evaluate(() => ['#request','.log','[data-mode="2"]'].map(q => {
  const rect = document.querySelector(q).getBoundingClientRect()
  return [rect.y, rect.height]
}))
const css = (selector, key) => p.locator(selector).evaluate((el, name) => getComputedStyle(el)[name], key)
const styleMs = async (selector, key) => parseFloat(await css(selector,key)) * 1000
const tab = i => p.locator('.session').nth(i).click()
const drag = async (delta, selector = "#grip") => {
  const grip = await box(selector)
  const x = grip.x + grip.width / 2
  const y = grip.y + grip.height / 2
  await p.mouse.move(x, y)
  await p.mouse.down()
  await p.mouse.move(x,y+delta,{steps:12})
  await p.mouse.up()
}
async function changeMotion(mode) {
  await p.click('#options')
  await p.selectOption('#motion', mode)
  await p.keyboard.press('Escape')
  await p.waitForFunction(value => document.documentElement.dataset.motion === value, mode)
}
async function run() {
  assert.equal(await css('body','backgroundColor'),'rgb(237, 238, 240)')
  assert.equal(await p.locator('.launch svg.facet').count(),4)
  assert.equal(await css('.launch button:first-child','height'),'116px')
  assert.equal(await css('.launch button:first-child svg','width'),'40px')
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await create(p, 'TCP', peer.port)
  await p.fill('#raw','01 02 03 04')
  const modeButtons = p.locator('#request [data-mode]')
  assert.deepEqual(await modeButtons.allTextContents(),['原始十六进制','读取','写入'])
  const selected = p.locator('#request [data-mode][aria-pressed=true]')
  assert.equal(await selected.innerText(),'原始十六进制')
  for (const [key,expected] of [['ArrowRight','读取'],['ArrowRight','写入'],['ArrowRight','原始十六进制'],
    ['ArrowLeft','写入'],['ArrowLeft','读取'],['ArrowLeft','原始十六进制']]) {
    await selected.press(key)
    assert.equal(await selected.innerText(),expected)
  }
  assert.equal(await p.inputValue('#raw'),'01 02 03 04')
  const start = await geometry()
  assert.equal((await box('#raw')).height,32)
  assert.equal(await p.locator('.foldBtn').count(),1)
  assert.equal(await p.getAttribute('#toggleMetrics','aria-expanded'),'false')
  await p.hover('#toggleMetrics')
  await p.waitForSelector('#tip:visible')
  assert.equal(await p.innerText('#tip'),'展开通讯统计')
  await p.click('#toggleMetrics')
  await settle(p)
  assert.equal(await p.getAttribute('#toggleMetrics','aria-expanded'),'true')
  assert.equal(await p.getAttribute('#toggleMetrics','aria-label'),'收起通讯统计')
  assert.deepEqual(await geometry(),start)
  await drag(-60)
  assert.equal(await p.getAttribute('#grip','aria-valuenow'),'124')
  for(const i of [0,1,2]) {
    await p.click('[data-mode="'+i+'"]')
    assert.equal(await p.getAttribute('#grip','aria-valuenow'),'124')
  }
  await p.click('#request .foldBtn')
  assert.ok(await p.isHidden('#raw'))
  await p.click('#request .foldBtn')
  await create(p,'TCP',peer.port)
  assert.equal((await box('#raw')).height,32)
  assert.equal(await p.getAttribute('#toggleMetrics','aria-expanded'),'false')
  await p.fill('#raw','DE AD BE EF')
  await p.locator('#raw').evaluate(e => e.setSelectionRange(3,8))
  await tab(0)
  assert.equal(await p.getAttribute('#grip','aria-valuenow'),'124')
  await tab(1)
  assert.deepEqual(await p.locator('#raw').evaluate(e=>[e.selectionStart,e.selectionEnd]), [3,8])
  await tab(0)
  assert.equal(await p.getAttribute('#toggleMetrics','aria-expanded'),'true')
  await p.press('#toggleMetrics','Escape')
  await settle(p)
  await p.dblclick('#grip')
  assert.deepEqual(await geometry(), start)
  console.log('Resize and independent drafts passed')
  await p.evaluate(() => {
    const trace = window.motionTrace = []
    for (const kind of ['animationstart','transitionrun']) {
      document.addEventListener(kind, e => {
        const {animationName,animationDuration,transitionProperty,transitionDuration,transitionTimingFunction}=getComputedStyle(e.target)
        trace.push({id:e.target.id,kind,name:e.animationName || e.propertyName,animationName,animationDuration,transitionProperty,transitionDuration,transitionTimingFunction})
      },true)
    }
  })
  await p.click('#toggleRail')
  await settle(p)
  assert.equal((await box('#rail')).x,0)
  assert.equal((await box('#rail')).width,60)
  assert.equal((await box('#toggleRail')).x,(await box('header')).x)
  const outer = await box('main')
  for (const key of ['x','width']) assert.equal((await box('header'))[key],outer[key])
  const link = await box('#linkCard'), log = await box('.log'), request = await box('#request')
  assert.equal(link.x,outer.x+1)
  assert.equal(link.width,outer.width-2)
  assert.equal(link.y+link.height,log.y)
  assert.equal(log.y+log.height,request.y)
  for (const q of ['#linkCard','.log','#request']) {
    assert.equal(await css(q,'borderRadius'),'0px')
    assert.equal(await css(q,'borderTopWidth'), q === '#linkCard' ? '0px' : '1px')
  }
  assert.equal((await box('#rail')).y,8)
  assert.equal((await box('main')).y,44)
  for (const selector of ['header','.lockup','#toggleRail','#sessionTabs [aria-selected=true]']) {
    const b = await box(selector)
    assert.equal(b.y+b.height/2,22,selector)
  }
  for (const selector of ['header','#rail']) {
    assert.equal(await css(selector,'borderWidth'),'0px')
    assert.equal(await css(selector,'backgroundColor'),'rgba(0, 0, 0, 0)')
  }
  assert.equal(await css('main','backgroundColor'),'rgb(255, 255, 255)')
  assert.equal(await css('main','borderRadius'),'10px')
  assert.equal((await box('.brand img')).width,119)
  assert.equal((await box('.lockup')).width,28)
  assert.equal(await styleMs('.lockup','transitionDuration'),200)
  assert.equal(await styleMs('.sideGroupToggle','transitionDuration'),55)
  assert.equal(await p.inputValue('#raw'),'01 02 03 04')
  await p.locator('#options').press('Enter')
  await p.waitForSelector('#settings.open')
  await settle(p)
  await p.keyboard.press('Escape')
  assert.equal(await focus(),'options')
  await p.locator('#add').press('Space')
  await p.waitForSelector('#setup[open]')
  assert.equal(await styleMs('#setup','animationDuration'),160)
  await p.keyboard.press('Escape')
  await p.click('#toggleRail')
  await settle(p)
  await p.evaluate(() => { for (let i=0;i<6;i++) document.querySelector('#toggleRail').click() })
  await settle(p)
  assert.equal((await box('#rail')).x,0)
  assert.equal((await box('#rail')).width,216)
  await p.hover('#add')
  await p.waitForSelector('#tip:visible')
  assert.equal(await p.locator('#tip').innerText(),'新建会话')
  await p.keyboard.press('Escape')
  await p.waitForSelector('#tip[hidden]', {state:'attached'})
  await p.focus('#add')
  await p.focus('#toggleRail')
  await p.waitForSelector('#tip:visible')
  assert.equal(await p.locator('#tip').innerText(),'折叠侧边栏')
  await p.keyboard.press('Escape')
  await p.click('[data-mode="0"]')
  await p.click('[data-mode="1"]')
  await p.click('[data-mode="2"]')
  await tab(1)
  await tab(0)
  await settle(p)
  const trace = await p.evaluate(() => window.motionTrace)
  assert.ok(trace.some(x => x.name === 'grid-template-columns' && x.transitionDuration === '0.2s'))
  assert.ok(trace.some(x => x.name === 'surfaceIn' && x.animationDuration === '0.16s'))
  assert.ok(trace.some(x => x.name === 'selectTab' && x.animationDuration === '0.12s'))
  assert.ok(trace.some(x => x.name === 'background-color' && x.transitionDuration.includes('0.12s')))
  console.log('Rail, menu, keyboard, tooltip and animation timings passed')
  const client = once(peer.server,'connection')
  await p.click('#connect')
  await ready()
  const [socket] = await client
  await p.click('#frames')
  const rx = []
  socket.on('data', data => rx.push(data.toString('hex')))
  for (const mode of ['auto','reduce','off','system']) {
    await changeMotion(mode === 'system' ? 'auto' : mode)
    if (mode === 'system') await p.emulateMedia({ reducedMotion:'reduce' })
    const before = await p.locator('#records .row').count()
    await p.press('#toggleMetrics','Enter')
    await settle(p)
    assert.equal(await styleMs('#metricsDrawer','transitionDuration'),mode === 'auto' ? 160 : 0)
    assert.equal(await p.getAttribute('#toggleMetrics','aria-expanded'),'true')
    await p.press('#toggleMetrics','Control+Enter')
    await p.press('#toggleMetrics','Space')
    await settle(p)
    assert.equal(await styleMs('#metricsDrawer','transitionDuration'),mode === 'auto' ? 120 : 0)
    assert.equal(await p.getAttribute('#toggleMetrics','aria-expanded'),'false')
    assert.equal(await p.locator('#records .row').count(),before)
    const railMs = await styleMs('body','transitionDuration')
    assert.equal(railMs, mode === 'auto' ? 200 : 0)
    if (mode === 'off') assert.equal(await styleMs('#connect','transitionDuration'),0)
    await p.click('#toggleRail')
    await settle(p)
    await p.click('#toggleRail')
    await settle(p)
    await p.click('#request .foldBtn')
    await settle(p)
    assert.ok(await p.isHidden('#raw'))
    await p.click('#request .foldBtn')
    await settle(p)
    assert.ok(await p.isVisible('#raw'))
    const received = once(socket,'data')
    await p.focus('#send')
    await p.keyboard.press('Space')
    const [payload] = await received
    assert.equal(payload.toString('hex'),'01020304')
    await p.waitForSelector('.lastState[title=等待]')
    socket.write(Buffer.from([0x81, 0xF0, 0x00]))
    await ready()
    const endFocus = await focus()
    assert.equal(endFocus,'send')
    const list = await p.locator('#records .row').evaluateAll(nodes => nodes.slice(-2).map(n => [
      n.querySelector('.direction').dataset.code, n.querySelector('.bytes').innerText,
    ]))
    assert.deepEqual(list, [['TX','01 02 03 04'],['RX','81 F0 00']])
    assert.equal(await p.locator('#records .row').count(),before+2)
    assert.equal(await css('#records .row:nth-last-child(2) .direction','color'),'rgb(33, 86, 171)')
    assert.equal(await css('#records .row:last-child .direction','color'),'rgb(0, 109, 99)')
    modes.push({mode,railMs,rows:list,focus:endFocus})
  }
  assert.deepEqual(rx, Array(4).fill('01020304'))
  console.log('Three application modes and OS reduced motion passed')
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await p.click('[data-mode="0"]')
  await ready()
  await p.locator('#addr').evaluate(el=>{
    for(let i=1;i<=120;i++) {
      el.value=String(i)
      el.dispatchEvent(new InputEvent('input',{bubbles:true}))
    }
    el.value='ABC'
    el.dispatchEvent(new InputEvent('input',{bubbles:true}))
  })
  await p.waitForSelector('#reqError:visible')
  assert.equal(await p.inputValue('#addr'),'ABC')
  assert.ok(await p.isDisabled('#send'))
  await p.fill('#addr','120')
  await ready()
  assert.equal(await p.innerText('#preview'),'00 01 00 00 00 06 01 03 00 78 00 02')
  assert.equal(rx.length,4)
  console.log('Rapid edit burst and manual-only sending passed')
  await fs.writeFile(path.join(evidence,'motion.json'), JSON.stringify({modes, trace, rapidEdits:121},null,2))
}
try { await run() }
catch(e) {
  console.error('Focus:', await focus(), '\nPage:',(await p.locator('body').innerText()).slice(-500), app.errors)
  await capture(p,'interaction-failure').catch(()=>{})
  throw e
} finally { peer.close(); await app.close() }
