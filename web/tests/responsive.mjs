import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { create, desktop, evidence, settle } from './support.mjs'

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
    await create(p)
    await measure('raw')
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
await fs.writeFile(path.join(evidence,'responsive.json'),JSON.stringify(results,null,2))
console.log('Desktop minimum and breakpoints passed:',results.length)
