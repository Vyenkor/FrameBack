import assert from 'node:assert/strict'
import { desktop, create, capture } from './support.mjs'

const instance = await desktop()
const { page } = instance
try {
  const info = await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio, document.visibilityState])
  console.log('WebView2', info, instance.log)
  assert.equal(await page.locator('.session').count(), 0)
  await capture(page, 'home')
  await create(page)
  assert.equal(await page.locator('.connectionStatus').innerText(), '未连接')
  await capture(page, 'tcp-disconnected')
  await page.click('[data-editor="1"]')
  await page.waitForFunction(() => document.querySelector('#frame').value === '00 01 00 00 00 06 01 03 00 00 00 02')
  await capture(page, 'tcp-assembly')
  console.log('Desktop smoke passed', instance.errors)
} finally { await instance.close() }
