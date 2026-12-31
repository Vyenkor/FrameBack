import assert from 'node:assert/strict'
import { desktop, create, capture, listen } from './support.mjs'

const peer = await listen()
const instance = await desktop()
const { page } = instance
try {
  const info = await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio, document.visibilityState])
  console.log('WebView2', info, instance.log)
  assert.equal(await page.locator('.session').count(), 0)
  await capture(page, 'home')
  await create(page, 'TCP', peer.port)
  await page.waitForSelector('#connect[aria-label="断开"]')
  assert.equal(await page.locator('.connectionStatus').innerText(), '已连接')
  assert.equal(await page.getAttribute('#frames', 'aria-pressed'), 'true')
  await capture(page, 'tcp-connected')
  await page.click('[data-mode="0"]')
  await page.waitForFunction(() => document.querySelector('#frame').value === '00 01 00 00 00 06 01 03 00 00 00 02')
  await capture(page, 'tcp-assembly')
  console.log('Desktop smoke passed', instance.errors)
} finally { peer.close(); await instance.close() }
