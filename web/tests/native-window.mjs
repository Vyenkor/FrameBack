import assert from 'node:assert/strict'
import { PNG } from 'pngjs'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { desktop, create, evidence, listen, settle } from './support.mjs'

// Leave both window dimensions and WebView2 scaling at their operating-system defaults.
const app = await desktop(0, 0, 0)
const { page: p } = app
const peer = await listen()
const metrics = () => p.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])
async function verifyCaption(state) {
  await p.mouse.move(2, 2)
  await settle(p)
  const buttons = p.locator('.windowButtons button')
  assert.equal(await buttons.count(),3)
  for (let i=0;i<3;i++) {
    const button=buttons.nth(i)
    const image=PNG.sync.read(await button.screenshot({path:path.join(evidence,'caption-'+state+'-'+i+'.png')}))
    const cols=new Set(), rows=new Set()
    for (let y=0;y<image.height;y++) for (let x=0;x<image.width;x++) {
      if (image.data[4*(y*image.width+x)]<175) {cols.add(x); rows.add(y)}
    }
    assert.ok(cols.size>=6 && rows.size>=(i===0?1:6),state+' caption icon '+i+' is missing')
    assert.match(await button.evaluate(el=>getComputedStyle(el).fontFamily),/^"?Segoe MDL2 Assets"?$/)
  }
}
let closed = false
try {
  const log = app.log.join('')
  const values = log.match(/DEFAULT (\d+) (\d+) (\d+) (\d+) (\d+)/)
  assert.ok(values, log)
  const [w, h, dpi, workWidth, workHeight] = values.slice(1).map(Number)
  const topInset = Number(log.match(/TOP_INSET (\d+)/)?.[1])
  assert.equal(topInset, 0, 'WebView must reach the top edge without a native strip')
  const scale = dpi / 96
  const initial = await metrics()
  assert.equal(initial[2], scale)
  assert.ok(Math.abs(initial[0] * scale - w) < scale)
  assert.ok(Math.abs(initial[1] * scale - h) < scale)
  if (workWidth >= 1344 * scale) assert.equal(initial[0], 1280)
  if (workHeight >= 864 * scale) assert.equal(initial[1], 800)
  await verifyCaption('home')
  await create(p, 'TCP', peer.port)
  // Dragging from a section label must not select the whole device workspace.
  const from = await p.locator('#streamTools .segment').boundingBox()
  const to = await p.locator('#records .empty').boundingBox()
  await p.mouse.move(from.x+24,from.y+8)
  await p.mouse.down()
  await p.mouse.move(to.x+50,to.y+10,{steps:10})
  await p.mouse.up()
  assert.equal(await p.evaluate(()=>getSelection().toString()),'')
  await p.locator('#records .empty').click()
  await p.keyboard.press('Control+a')
  assert.equal(await p.evaluate(()=>getSelection().toString()),'')
  await p.click('#editLink')
  for (const selector of ['.side span','#streamTools .segment button','#linkCard label','#streamTools button','#head .th','.empty']) {
    assert.equal(await p.locator(selector).first().evaluate(el=>getComputedStyle(el).userSelect),'none',selector)
  }
  for (const selector of ['#ip','#port','#raw']) {
    if (selector==='#raw') await p.keyboard.press('Escape')
    if (selector==='#raw') await p.fill(selector,'00 F1 00')
    await p.locator(selector).press('Control+a')
    assert.ok(await p.locator(selector).evaluate(el=>el.selectionStart===0 && el.selectionEnd===el.value.length && el.value.length>0))
  }
  const glyphs = () => p.locator('.windowButtons button').allTextContents()
  assert.deepEqual(await glyphs(), ['\uE921','\uE922','\uE8BB'])
  assert.ok(await p.evaluate(()=>document.fonts.check('10px "Segoe MDL2 Assets"')))
  await p.click('.windowButtons [aria-label="最大化"]')
  await p.waitForSelector('.windowButtons [aria-label="还原"]')
  await settle(p)
  assert.deepEqual(await glyphs(), ['\uE921','\uE923','\uE8BB'])
  await verifyCaption('maximized')
  const maximized = await metrics()
  assert.ok(maximized[0] >= initial[0] && maximized[1] >= initial[1])
  assert.ok(Math.abs(maximized[0] * scale - workWidth) < scale, app.log.join(''))
  assert.ok(Math.abs(maximized[1] * scale - workHeight) < scale, app.log.join(''))
  await p.click('.windowButtons [aria-label="还原"]')
  await p.waitForSelector('.windowButtons [aria-label="最大化"]')
  await settle(p)
  assert.deepEqual(await metrics(), initial)
  await verifyCaption('restored')
  // A standard Windows sizing border must not accumulate on each restore.
  for (let pass = 0; pass < 2; pass++) {
    await p.click('.windowButtons [aria-label="最大化"]')
    await p.waitForSelector('.windowButtons [aria-label="还原"]')
    await settle(p)
    assert.deepEqual(await metrics(), maximized)
    await p.click('.windowButtons [aria-label="还原"]')
    await p.waitForSelector('.windowButtons [aria-label="最大化"]')
    await settle(p)
    assert.deepEqual(await metrics(), initial)
  }
  assert.equal(await p.inputValue('#raw'), '00 F1 00')
  await p.focus('#raw')
  await p.keyboard.press('Control+a')
  await p.locator('#raw').click({ button: 'right' })
  for (let i = 0; i < 60 && !app.log.join('').includes('MENU '); i++) await delay(50)
  const menu = app.log.join('').match(/MENU ([^\r\n]+)/)?.[1]?.split(',') ?? []
  for (const name of ['cut','copy','paste','selectAll']) assert.ok(menu.includes(name), app.log.join(''))
  assert.ok(menu.every(item => ['undo','redo','cut','copy','paste','selectAll'].includes(item)))
  for (let i = 0; i < 2; i++) {
    let socket
    if (i) {
      const connected = once(peer.server, 'connection')
      await create(p, 'TCP', peer.port)
      ;[socket] = await connected
      await p.waitForSelector('#connect[aria-label="断开"]')
      await p.fill('#raw', '00 F1 00')
    } else {
      await p.waitForSelector('#connect[aria-label="断开"]')
      socket = peer.sockets[0]
    }
    const sent = once(socket, 'data')
    await p.waitForSelector('#send:not([aria-disabled])')
    await p.click('#send')
    const [data] = await sent
    assert.equal(data.toString('hex'), '00f100')
  }
  const closing = Promise.all(peer.sockets.map(s => once(s, 'close')))
  await app.close()
  closed = true
  await Promise.race([closing, delay(4000, undefined, { ref: false }).then(() => { throw Error('TCP handle still open') })])
  const report = { topInset, initial, maximized, clientPixels: [w,h], dpi, workPixels: [workWidth, workHeight], menu, released: peer.sockets.length }
  await fs.writeFile(path.join(evidence,'native-window.json'), JSON.stringify(report,null,2))
  console.log('Native window, edit menu and pending connection cleanup passed', report)
} finally {
  peer.close()
  if (!closed) await app.close(false)
}

const mini = await desktop(1024,720,1)
try {
  await mini.page.click('.windowButtons [aria-label="最小化"]')
  for (let n=0; n<60 && !mini.log.join('').includes('MINIMIZED'); n++) await delay(50)
  assert.match(mini.log.join(''),/MINIMIZED/, 'Windows must minimize the window')
  console.log('Native minimize passed')
} finally { await mini.close() }
