import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { create, desktop, evidence, listen, settle } from './support.mjs'

const peer = await listen()
const results = []
// Minimum size, both sides of the compact breakpoint, and the two narrower
// desktop gutters. The data grid has its own deliberate horizontal scroll.
for (const [w,h] of [[640,480],[641,480],[830,600],[1100,720],[1104,720]]) {
  const host = await desktop(w,h,1)
  const p = host.page
  const measure = async state => {
    await settle(p)
    const view = await p.evaluate(()=>{
      const roots = [document.documentElement,...document.querySelectorAll(
        'header,aside,main,#startPage,#request,#linkCard,#parameters,.composer,.logbar,dialog[open]')]
      const controls = [...document.querySelectorAll('button:not(:disabled),input,textarea')]
      return {
        width:innerWidth,height:innerHeight,
        overflow:roots.filter(e=>e.scrollWidth-e.clientWidth>1).map(e=>e.id || e.className || e.tagName),
        clipped:controls.filter(e=>e.getClientRects().length>0 && e.getBoundingClientRect().right>innerWidth+1)
          .map(e=>e.id || e.className)
      }
    })
    assert.deepEqual(view,{width:w,height:h,overflow:[],clipped:[]},state+' at '+w)
    const header = await p.locator('header').boundingBox()
    const main = await p.locator('main').boundingBox()
    const exit = await p.locator('.windowButtons .exit').boundingBox()
    assert.equal(header.x,main.x)
    assert.equal(header.width,main.width)
    assert.ok(exit.x+exit.width <= main.x+main.width)
    results.push({state,...view})
  }
  try {
    await measure('start')
    await create(p,'TCP',peer.port)
    await p.waitForSelector('#connect[aria-label="断开"]')
    await measure('raw')
    await p.click('#editLink')
    await measure('connection')
    const popup = await p.locator('#linkCard').boundingBox()
    const address = await p.locator('#editLink').boundingBox()
    assert.ok(popup.y >= address.y + address.height && popup.y + popup.height <= h)
    assert.ok(popup.x >= 0 && popup.x + popup.width <= w)
    assert.ok(await p.locator('#editLink span').evaluate(el => el.clientWidth > 0))
    await p.click('#linkCard .lite')
    assert.ok(await p.isHidden('#linkCard'))
    if (w === 641) {
      await p.click('#transactions')
      const offset = await p.locator('#grid').evaluate(el => {
        el.scrollLeft = el.scrollWidth
        const end = el.scrollLeft
        el.scrollLeft = 0
        return end
      })
      assert.ok(offset > 0,'Narrow windows can still reach the last column')
      await p.click('#frames')
    }
    const bounds = selector => p.locator(selector).boundingBox()
    const tools = await bounds('#streamTools')
    assert.equal(tools.height,52)
    for (const q of ['#frames','#transactions','#findPacket','#logFormat','#compare','#exportLog','#clearLog']) {
      const el = await bounds(q)
      assert.equal(el.y + el.height/2,tools.y + tools.height/2,q)
    }
    const request = await bounds('#request')
    const grip = await bounds('#toggleMetrics')
    assert.deepEqual([grip.width,grip.height],[64,8])
    assert.equal(grip.x+grip.width/2,request.x+request.width/2)
    assert.equal(grip.y+grip.height,request.y)
    assert.equal((await bounds('#metricsDrawer')).height,0)
    await p.click('#toggleMetrics')
    await measure('metrics')
    const card = await bounds('#metrics')
    if (request.width >= 600) assert.equal(card.height,25)
    const grid = await bounds('#grid')
    assert.equal(card.y + card.height,(await bounds('#request')).y)
    assert.ok(grid.y + grid.height <= (await bounds('#toggleMetrics')).y)
    assert.ok(await p.locator('#metrics').evaluate(el => el.scrollWidth <= el.clientWidth))
    await p.click('#toggleMetrics')
    await settle(p)
    await p.click('#toggleLibrary')
    await settle(p)
    const side = await p.locator('#library').boundingBox()
    const center = await p.locator('main').boundingBox()
    assert.ok(side.width >= 260 && side.x + side.width <= w)
    const available = (await p.locator('header').boundingBox()).width
    assert.equal(center.x + center.width > side.x,available < 880,'library placement at '+w)
    assert.ok(await p.locator('#library').evaluate(el => !el.inert))
    await p.press('#libraryQuery','Escape')
    await settle(p)
    assert.ok(await p.locator('#library').evaluate(el => el.inert))
    await p.fill('#raw','00 AA 04')
    await p.click('[data-mode="0"]')
    await measure('assisted')
    if (w > 640) {
      await p.click('#toggleSessions')
      await measure('sessions-collapsed')
      assert.ok(await p.locator('.sideGroupBody').evaluate(el => el.inert))
    }
    await p.click('#toggleRail')
    await measure('compact')
    assert.equal(await p.locator('.sideGroupBody').evaluate(el => el.inert),false)
    await p.click('#timer')
    await measure('timer')
    await p.keyboard.press('Escape')
    await p.click('[data-mode="2"]')
    assert.equal(await p.inputValue('#raw'),'00 AA 04')
  } finally { await host.close() }
}
peer.close()
await fs.writeFile(path.join(evidence,'responsive.json'),JSON.stringify(results,null,2))
console.log('Desktop minimum and breakpoints passed:',results.length)
