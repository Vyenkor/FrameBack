import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { once } from 'node:events'
import { compactReference, create, desktop, evidence, listen, prototype, settle } from './support.mjs'

const app = await desktop()
const browser = await chromium.launch({ channel:'msedge', headless:true })
const ref = await browser.newPage({ viewport:{ width:1280,height:800 }, locale:'zh-CN' })
const p = app.page
const results = {}
const peer = await listen()
async function trace(page,trigger,target,name,action='click') {
  await settle(page)
  return page.evaluate(({trigger,target,name,action}) => new Promise((resolve,reject) => {
    const kind = ['grid-template-columns','transform'].includes(name) ? 'transitionrun' : 'animationstart'
    const fail = setTimeout(() => reject(new Error('Missing ' + name + ' on ' + target)),2500)
    function record(event) {
      if (!event.target.matches(target) || (event.animationName || event.propertyName) !== name) return
      const animation = event.target.getAnimations().find(a => (a.animationName || a.transitionProperty) === name)
      if (!animation) return
      clearTimeout(fail)
      document.removeEventListener(kind,record,true)
      const { duration,delay,easing,iterations,direction } = animation.effect.getTiming()
      resolve({name,duration,delay,easing,iterations,direction,frames:animation.effect.getKeyframes()})
    }
    document.addEventListener(kind,record,true)
    const control = document.querySelector(trigger)
    if (action === 'dblclick') control.dispatchEvent(new MouseEvent('dblclick',{ bubbles:true }))
    else control.click()
  }),{trigger,target,name,action})
}
async function pair(label,trigger,target,name,ms,action='click') {
  const [actual,reference]=await Promise.all([p,ref].map(page=>trace(page,trigger,target,name,action)))
  assert.deepEqual(actual,reference,label)
  assert.equal(actual.duration,ms)
  results[label]=actual
}
async function button(page,selector='#add') {
  const sample = () => page.locator(selector).evaluate(button => {
    const s = getComputedStyle(button)
    return [s.backgroundColor,s.transform,s.transitionDuration,s.transitionTimingFunction]
  })
  await page.hover(selector)
  await settle(page)
  const hovered = await sample()
  await page.mouse.down()
  await settle(page)
  const pressed = await sample()
  await page.mouse.move(5,200)
  await page.mouse.up()
  await settle(page)
  return {hovered,pressed,released:await sample()}
}
try {
  await ref.goto(pathToFileURL(prototype).href)
  await compactReference(ref)
  const [launch, expected] = await Promise.all([p,ref].map(async page => {
    await page.emulateMedia({reducedMotion:'no-preference'})
    return button(page,'[data-launch="TCP"]')
  }))
  assert.deepEqual(launch,expected)
  assert.equal(launch.hovered[1],'matrix(1, 0, 0, 1, 0, -2)')
  assert.equal(launch.released[1],'none')
  results.launch = launch
  const initialConn = once(peer.server,'connection')
  await create(p,'TCP',peer.port)
  await initialConn
  await p.waitForSelector('#connect[aria-label="断开"]')
  await p.click('#connect')
  await p.waitForSelector('#connect[aria-label="连接"]')
  const secondConn = once(peer.server,'connection')
  await create(p,'TCP',peer.port)
  await secondConn
  await p.waitForSelector('#connect[aria-label="断开"]')
  await p.click('#connect')
  await p.waitForSelector('#connect[aria-label="连接"]')
  await p.locator('.session').first().click()
  await ref.evaluate(port => {
    sessions.splice(0,sessions.length,create('TCP',0),create('TCP',1))
    sessions[0].ip='127.0.0.1'; sessions[0].port=String(port)
    for (const item of sessions) change(item)
    change(sessions[0])
  },peer.port)
  await p.locator('.session').last().click()
  await ref.evaluate(() => change(sessions[1]))
  await Promise.all([p,ref].map(page=>page.emulateMedia({reducedMotion:'no-preference'})))
  const [actual,reference]=await Promise.all([p,ref].map(view=>button(view)))
  assert.deepEqual(actual,reference)
  assert.ok(actual.pressed[1].includes('0.97'))
  assert.equal(actual.released[1],'none')
  results.button=actual
  await pair('session','.session:first-child','.session.active','selectTab',120)
  for(const i of [0,1,2]){
    const values=await Promise.all([p,ref].map(async page=>{
      await page.click('[data-mode="'+i+'"]')
      return page.locator('[data-mode].chosen').evaluate(el=>[el.textContent,el.getAttribute('aria-pressed'),getComputedStyle(el).animationName])
    }))
    assert.deepEqual(values[0],values[1])
    results['mode'+i]=values[0]
  }
  await pair('collapse','#toggleRail','body','grid-template-columns',200)
  await pair('settings','#options','#settings','surfaceIn',160)
  for (const page of [p,ref]) await page.keyboard.press('Escape')
  await pair('expand','#toggleRail','body','grid-template-columns',200)
  await pair('dialog','#add','#setup','surfaceIn',160)
  const both = fn => Promise.all([p,ref].map(fn))
  await both(view => view.keyboard.press('Escape'))
  await pair('newTab','#newTab','#startPage','fadeIn',140)
  await pair('switchTab','#sessionTabs [role="tab"]','.session.active','selectTab',120)
  await both(view=>view.click('#frames'))
  await pair('filter','[data-filter="2"]','#filterBox','surfaceIn',160)
  await both(view => view.keyboard.press('Escape'))
  await pair('timer','#timer','#tool','surfaceIn',160)
  await both(view=>view.click('#dismiss'))
  await both(view=>view.click('[data-mode="2"]'))
  await both(view=>view.fill('#raw','01 03 00 00 00 02'))
  const states = async (label, selector) => {
    const [software,original]=await both(view=>button(view,selector))
    assert.deepEqual(software,original,label)
    results[label]=software
  }
  await states('crcOff','#crc')
  await both(view=>view.click('#crc'))
  await states('crcOn','#crc')
  await states('tabHover','.tabGroup:nth-child(2) [role=tab]')
  await states('disabledSend','#send')
  const opened = once(peer.server,'connection')
  await p.click('#connect')
  const [socket] = await opened
  await p.waitForSelector('#connect[aria-label="断开"]')
  socket.write(Buffer.from([0,42,255]))
  await p.waitForSelector('#records .row')
  socket.write(Buffer.from([0,42,255]))
  await p.waitForFunction(()=>document.querySelectorAll('#records .row').length===2)
  await ref.evaluate(()=>{ s.online=true;s.connectedAt=Date.now();append(s,'TX','00 2A FF');append(s,'RX','00 2A FF');draw() })
  await pair('choose','#compare','#choose','fadeIn',120)
  await both(view=>view.click('#compare'))
  await pair('reuse','#records .row','.sendLine','reuseFlash',600,'dblclick')
  await both(view=>view.click('#notice button'))
  await pair('undoNotice','#records .row','#notice','fadeIn',120,'dblclick')
  await both(view=>view.click('#notice button'))
  await states('enabledSend','#send')
  await fs.writeFile(path.join(evidence,'motion-reference.json'), JSON.stringify(results,null,2))
  console.log('Matched original timings, easing and keyframes:',Object.keys(results).join(', '))
} catch(error) {
  console.error('Completed motion comparisons:',Object.keys(results))
  throw error
} finally { peer.close(); await browser.close(); await app.close() }
