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
const geometry = () => p.evaluate(() => ['#request','.log','[data-editor="0"]'].map(q => {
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
async function stable() {
  const original = await geometry()
  for (const q of ['[data-editor="1"]','[data-op="1"]','[data-op="0"]','[data-editor="0"]']) {
    await p.click(q)
    assert.deepEqual(await geometry(), original)
  }
}
async function changeMotion(mode) {
  await p.click('#options')
  await p.selectOption('#motion', mode)
  await p.keyboard.press('Escape')
  await p.waitForFunction(value => document.documentElement.dataset.motion === value, mode)
}
async function run() {
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await create(p, 'TCP', peer.port)
  await p.fill('#raw','01 02 03 04')
  const start = await geometry()
  // The shared workspace owns the bottom border. The section itself
  // measures 183px, 184px including that outside pixel.
  assert.equal(start[0][1],183)
  assert.equal(await css('main','borderBottomWidth'),'1px')
  assert.equal((await box('#raw')).height,56)
  assert.equal(await css('#raw','resize'),'none')
  await stable()
  assert.equal((await box('#grip')).height,9)
  assert.equal(await p.locator('#grip').evaluate(el => getComputedStyle(el,'::before').content),'none')
  assert.equal(await p.locator('#state,.log footer,.total').count(),0)
  const counts = await box('.logbar #count'), heading = await box('.logbar h2')
  assert.ok(counts.x > heading.x + heading.width)
  assert.ok(Math.abs(counts.y+counts.height/2-heading.y-heading.height/2)<1)
  for (const key of ['x','width']) assert.equal((await box('header'))[key],(await box('main'))[key])
  await drag(40,'#linkGrip')
  assert.equal((await box('#logPanel')).height,start[1][1]-40)
  await p.dblclick('#linkGrip')
  assert.deepEqual(await geometry(),start)
  for (const [panel,body] of [['linkCard','.fields'],['logPanel','#grid'],['request','.editorBody']]) {
    const toggle = p.locator('#'+panel+' .foldBtn')
    await toggle.click()
    assert.equal(await toggle.getAttribute('aria-expanded'),'false')
    await settle(p)
    assert.ok(await p.isHidden('#'+panel+' '+body))
    await toggle.press('Enter')
    await settle(p)
    assert.ok(await p.isVisible('#'+panel+' '+body))
  }
  await p.click('#logPanel .foldBtn')
  await settle(p)
  assert.equal(await css('#grid','contentVisibility'),'hidden')
  assert.equal((await box('#request')).y,(await box('.logbar')).y+(await box('.logbar')).height)
  await drag(40)
  assert.equal((await box('#raw')).height,96)
  await p.dblclick('#grip')
  await p.click('#logPanel .foldBtn')
  await settle(p)
  await p.click('#request .foldBtn')
  await p.click('[data-editor="0"]')
  assert.ok(await p.isVisible('#raw'))
  await drag(32)
  assert.equal((await box('#request')).height,167)
  await drag(-106)
  assert.equal((await box('#request')).height,273)
  await stable()
  await p.click('[data-editor="1"]')
  await drag(40)
  assert.equal((await box('#request')).height,233)
  await p.locator('#grip').press('ArrowUp')
  assert.equal((await box('#request')).height,253)
  await p.locator('#grip').press('End')
  assert.equal((await box('#request')).height,487)
  await p.locator('#grip').press('Home')
  assert.equal((await box('#request')).height,167)
  await p.dblclick('#grip')
  assert.equal((await box('#request')).height,183)
  await p.locator('[data-editor="1"]').press('ArrowLeft')
  assert.equal(await p.inputValue('#raw'),'01 02 03 04')
  await p.locator('#grip').press('ArrowUp')
  await p.locator('#linkGrip').press('ArrowDown')
  await p.click('#linkCard .foldBtn')
  await create(p, 'TCP', peer.port)
  assert.ok(await p.isVisible('#linkGrip'))
  assert.equal(await p.getAttribute('#linkGrip','aria-valuenow'),'16')
  assert.equal((await box('#request')).height,183)
  await p.fill('#raw','DE AD BE EF')
  await p.locator('#raw').evaluate(e => e.setSelectionRange(3,8))
  await tab(0)
  assert.ok(await p.isHidden('#linkGrip'))
  await p.click('#linkCard .foldBtn')
  assert.equal(await p.getAttribute('#linkGrip','aria-valuenow'),'36')
  await p.dblclick('#linkGrip')
  assert.equal((await box('#request')).height,203)
  await tab(1)
  assert.deepEqual(await p.locator('#raw').evaluate(e=>[e.selectionStart,e.selectionEnd]), [3,8])
  await tab(0)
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
  assert.equal((await box('main')).y,52)
  for (const selector of ['header','.lockup','#toggleRail','#sessionTabs [aria-selected=true]']) {
    const b = await box(selector)
    assert.equal(b.y+b.height/2,26,selector)
  }
  for (const selector of ['header','#rail']) {
    assert.equal(await css(selector,'borderWidth'),'0px')
    assert.equal(await css(selector,'backgroundColor'),'rgba(0, 0, 0, 0)')
  }
  assert.equal(await css('main','backgroundColor'),'rgb(255, 255, 255)')
  assert.equal(await css('main','borderRadius'),'12px')
  assert.equal((await box('.brand img')).width,119)
  assert.equal((await box('.lockup')).width,28)
  assert.equal(await styleMs('.lockup','transitionDuration'),200)
  assert.equal(await styleMs('.side>span','transitionDuration'),55)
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
  await p.click('[data-editor="1"]')
  await p.click('[data-op="1"]')
  await p.click('[data-editor="0"]')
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
  const rx = []
  socket.on('data', data => rx.push(data.toString('hex')))
  for (const mode of ['auto','reduce','off','system']) {
    await changeMotion(mode === 'system' ? 'auto' : mode)
    if (mode === 'system') await p.emulateMedia({ reducedMotion:'reduce' })
    const before = await p.locator('#records .row').count()
    const railMs = await styleMs('body','transitionDuration')
    assert.equal(railMs, mode === 'auto' ? 200 : 0)
    if (mode === 'off') assert.equal(await styleMs('#connect','transitionDuration'),0)
    await p.click('#toggleRail')
    await settle(p)
    await p.click('#toggleRail')
    await settle(p)
    const duration = await p.evaluate(async () => {
      document.querySelector('#logPanel .foldBtn').click()
      await new Promise(requestAnimationFrame)
      const animation = document.querySelector('#request').getAnimations().find(a =>
        a.effect.getKeyframes().some(k => k.transform?.includes('translateY')))
      return animation?.effect.getTiming().duration || 0
    })
    assert.equal(duration,mode==='auto' ? 140 : 0)
    await settle(p)
    assert.ok(await p.isHidden('#grid'))
    await p.click('#logPanel .foldBtn')
    await settle(p)
    assert.ok(await p.isVisible('#grid'))
    const received = once(socket,'data')
    await p.focus('#send')
    await p.keyboard.press('Space')
    const [payload] = await received
    assert.equal(payload.toString('hex'),'01020304')
    assert.equal(await p.locator('#result .indicator').getAttribute('aria-label'),'等待回复')
    await delay(240)
    const spinner = await p.locator('#result .spin').count()
    assert.equal(spinner, mode === 'auto' ? 1 : 0)
    if (spinner) assert.equal(await styleMs('#result .spin','animationDuration'),800)
    socket.write(Buffer.from([0x81, 0xF0, 0x00]))
    await ready()
    const endFocus = await focus()
    assert.equal(endFocus,'send')
    const list = await p.locator('#records .row').evaluateAll(nodes => nodes.slice(-2).map(n => [
      n.querySelector('.direction').dataset.code, n.querySelector('.bytes').innerText,
    ]))
    assert.deepEqual(list, [['TX','01 02 03 04'],['RX','81 F0 00']])
    assert.equal(await p.locator('#records .row').count(),before+2)
    modes.push({mode,railMs,spinner,rows:list,focus:endFocus})
  }
  assert.deepEqual(rx, Array(4).fill('01020304'))
  console.log('Three application modes and OS reduced motion passed')
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await p.click('[data-editor="1"]')
  assert.equal(await p.inputValue('#fn'),'5')
  await p.click('[data-op="0"]')
  await ready()
  assert.equal(await p.inputValue('#fn'),'3')
  await p.locator('#frame').evaluate(el => {
    for(let i=1;i<=120;i++) {
      el.value = 'ABCD000000060706' + i.toString(16).padStart(4,'0') + 'F000'
      el.dispatchEvent(new InputEvent('input', {bubbles:true}))
    }
    el.value = 'ABC'
    el.dispatchEvent(new InputEvent('input', {bubbles:true}))
  })
  await p.waitForSelector('#reqError:visible')
  assert.equal(await p.inputValue('#frame'),'ABC')
  assert.ok(await p.isDisabled('#send'))
  assert.equal(await p.inputValue('#fn'),'3')
  assert.equal(rx.length,4)
  await p.fill('#frame','abcd0000000607060078f000')
  await ready()
  assert.equal(await p.inputValue('#value'),'61440')
  assert.equal(await p.inputValue('#addr'),'120')
  assert.equal(await p.inputValue('#unit'),'7')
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
