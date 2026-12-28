import assert from 'node:assert/strict'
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
  await create(p, 'TCP', peer.port)
  await p.fill('#raw', '00 F1 00')
  const glyphs = () => p.locator('.windowButtons button').allTextContents()
  assert.deepEqual(await glyphs(), ['\uE921','\uE922','\uE8BB'])
  assert.ok(await p.evaluate(()=>document.fonts.check('10px "Segoe MDL2 Assets"')))
  await p.click('.windowButtons [aria-label="最大化"]')
  await p.waitForSelector('.windowButtons [aria-label="还原"]')
  await settle(p)
  assert.deepEqual(await glyphs(), ['\uE921','\uE923','\uE8BB'])
  const maximized = await metrics()
  assert.ok(maximized[0] >= initial[0] && maximized[1] >= initial[1])
  assert.ok(Math.abs(maximized[0] * scale - workWidth) < scale, app.log.join(''))
  assert.ok(Math.abs(maximized[1] * scale - workHeight) < scale, app.log.join(''))
  await p.click('.windowButtons [aria-label="还原"]')
  await p.waitForSelector('.windowButtons [aria-label="最大化"]')
  await settle(p)
  assert.deepEqual(await metrics(), initial)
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
    if (i) {
      await create(p, 'TCP', peer.port)
      await p.fill('#raw', '00 F1 00')
    }
    const connected = once(peer.server, 'connection')
    await p.click('#connect')
    const [socket] = await connected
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
