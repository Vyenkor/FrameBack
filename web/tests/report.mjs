import fs from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { evidence, layouts } from './support.mjs'

const source = JSON.parse(await fs.readFile(path.join(evidence, 'parity.json'), 'utf8'))
const rows = source.map(row => {
  assert.match(row.key,/^\d+-\d+-[0-9.]+-[a-z0-9-]+$/)
  const [x,y,scale,...ids] = row.key.split('-')
  return { ...row, size:x+'-'+y, scale, mode:ids.join('-') }
})
const serial = JSON.parse(await fs.readFile(path.join(evidence,'tcp-peer-and-app.json'),'utf8')).ports
// Keep an independent list so a missing scene cannot be masked by a new one.
const modes = [
  'start','tab-hover','side-hover','quick','raw','session-group-collapsed','recent','closed-tab',
  'protocol','create-tcp','resized','empty','editing','waiting','connected','metrics-drawer',
  'registers','format-i16','format-bin','format-float','format-hex','round-width','round-filter',
  'frames','keyboard','direction-filter','byte-filter','filtered','empty-filter','columns',
  'choose','diff','all-bytes','reused','crc','timer','timer-error','timer-running','timer-completed',
  'assembly','bad-request','select-coil','coil','write','write-reply','exception','timeout','compact',
  ...(serial.length ? ['create-rtu','rtu','rtu-assembly','bad-station','rtu-write'] : []),
  'create-powershell','powershell','powershell-history','create-cmd','cmd','cmd-history','recent-all','switched','rail'
]
const cases = modes.length
assert.deepEqual([...new Set(rows.map(row=>row.mode))],modes)
for (const [w,h,scale] of layouts)
  assert.deepEqual(rows.filter(row=>row.scale===String(scale) && row.size===w+'-'+h).map(row=>row.mode),modes)
assert.equal(rows.length, cases * layouts.length, 'Expected the complete design and desktop capture matrix')
assert.equal(new Set(rows.map(r=>r.key)).size,rows.length)
for (const row of rows) {
  assert.deepEqual(row.mismatches,[])
  assert.equal(row.different,0,row.key)
  assert.ok(row.compared>0 && row.components>0)
  for (const suffix of ['app','reference']) {
    const img = await fs.readFile(path.join(evidence,row.key+'-'+suffix+'.png'))
    const [w,h] = row.size.split('-').map(Number)
    assert.deepEqual([img.readUInt32BE(16),img.readUInt32BE(20)],[w*row.scale,h*row.scale])
  }
}
const template = await fs.readFile(path.join(import.meta.dirname,'compare-template.html'),'utf8')
const file = path.join(evidence,'FrameBack-界面对照.html')
await fs.writeFile(file, template.replace('REPORT_DATA',JSON.stringify(rows).replaceAll('<','\\u003c')))
const browser = await chromium.launch({channel:'msedge',headless:true})
try {
  const page = await browser.newPage({ viewport:{width:1280,height:960} })
  const errors = []
  page.on('pageerror',e=>errors.push(String(e)))
  await page.goto(pathToFileURL(file).href)
  assert.deepEqual(await page.locator('#mode option').evaluateAll(els=>els.map(el=>el.value)),modes)
  assert.equal(await page.locator('#mode option').count(),cases)
  assert.equal(await page.locator('#size option').count(),4)
  assert.equal(await page.locator('#scale option').count(),3)
  for (const href of await page.locator('a').evaluateAll(links=>links.map(link=>link.getAttribute('href'))))
    await fs.access(path.join(evidence,href))
  await page.evaluate(()=>Promise.all([...document.images].map(img=>img.decode())))
  await page.screenshot({path:path.join(evidence,'comparison-preview.png'),fullPage:true})
  await page.selectOption('#mode',serial.length ? 'rtu-write' : 'write')
  await page.selectOption('#size','1024-720')
  await page.selectOption('#scale','1.5')
  await page.evaluate(()=>Promise.all([...document.images].map(img=>img.decode())))
  const shown = await page.locator('#app').getAttribute('src')
  assert.equal(shown,'1024-720-1.5-'+(serial.length ? 'rtu-write' : 'write')+'-app.png')
  await page.click('[data-position="0"]')
  assert.equal(await page.inputValue('#slider'),'0')
  await page.locator('#slider').press('ArrowRight')
  assert.equal(await page.inputValue('#slider'),'1')
  await page.click('#showMarks')
  assert.equal(await page.locator('#marks').isVisible(),false)
  for (const size of ['906-905','1333-905']) {
    await page.selectOption('#size',size)
    assert.equal(await page.inputValue('#scale'),'1')
    assert.equal(await page.locator('#scale option').count(),1)
    await page.evaluate(()=>Promise.all([...document.images].map(img=>img.decode())))
    assert.ok((await page.locator('#app').getAttribute('src')).startsWith(size+'-1-'))
  }
  await page.selectOption('#size','1280-800')
  assert.equal(await page.locator('#scale option').count(),3)
  await page.setViewportSize({width:390,height:800})
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true)
  assert.deepEqual(errors,[])
  console.log('Offline comparison viewer passed:',rows.length,'pairs')
} finally { await browser.close() }
