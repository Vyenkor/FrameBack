import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist')
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' }
const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0]
  const file = path.join(root, urlPath === '/' ? 'index.html' : urlPath)
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return }
  res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' })
  fs.createReadStream(file).pipe(res)
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const { port } = server.address()
const executablePath = process.env.CHROME_PATH || [
  '/home/ubuntu/.local/bin/google-chrome',
  '/opt/.devin/chrome/chrome/linux-156.0.8078.47/chrome-linux64/chrome',
  '/usr/bin/chromium',
].find(p => fs.existsSync(p))

const browser = await chromium.launch({ headless: true, executablePath })
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  await page.addInitScript(() => {
    localStorage.setItem('FrameBack.autoConnect', 'no')
    const listeners = []
    const emit = notice => { for (const fn of listeners) fn({ data: notice }) }
    const now = () => new Date().toTimeString().slice(0, 8) + '.000'
    const hex = text => String(text || '').toUpperCase().replace(/[^0-9A-F]/g, '').replace(/../g, '$& ').trim()
    window.chrome = {
      webview: {
        addEventListener: (_type, fn) => listeners.push(fn),
        postMessage: (msg) => {
          let result = null
          if (msg.action === 'ports') result = ['COM3']
          else if (msg.action === 'localIps') result = ['127.0.0.1']
          else if (msg.action === 'create') result = true
          else if (msg.action === 'open') result = 1
          else if (msg.action === 'linkInfo') result = { local: '127.0.0.1:51000', remote: '127.0.0.1:502', peers: [] }
          else if (msg.action === 'preview') {
            const value = hex(msg.text)
            result = { hex: value, length: value ? value.split(' ').length : 0, fields: null, error: value ? null : '请输入十六进制报文', invalidField: value ? null : 'raw' }
          } else if (msg.action === 'send') {
            const request = hex(msg.text)
            const parts = request.split(' ')
            const tid = parts.slice(0, 2).join(' ')
            const response = parts[7] === '01'
              ? `${tid} 00 00 00 04 01 01 01 01`
              : `${tid} 00 00 00 07 01 03 04 00 2A 00 2B`
            setTimeout(() => emit({ type: 'event', session: msg.session, generation: msg.generation,
              data: { type: 'tx', time: now(), hex: request, note: '', status: '' } }), 0)
            setTimeout(() => emit({ type: 'event', session: msg.session, generation: msg.generation,
              data: { type: 'rx', time: now(), hex: response, note: '', status: 'reply', matchedHex: response, elapsedMs: 3 } }), 8)
          }
          queueMicrotask(() => emit({ type: 'result', id: msg.id, session: msg.session, data: result }))
        },
      },
    }
  })

  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle' })
  await page.click('[data-launch=TCP]')
  await page.click('#confirm')
  await page.waitForSelector('#request')
  await page.click('#connect')
  await page.waitForFunction(() => document.querySelector('#connect')?.textContent?.includes('断开'))

  await page.fill('#raw', '00 01 00 00 00 06 01 03 00 00 00 02')
  await page.waitForTimeout(80)
  await page.click('#timer')
  await page.waitForSelector('#tool[open]')
  await page.selectOption('#pollMode', 'true')
  await page.fill('#interval', '100')
  assert.equal(await page.locator('#times').isDisabled(), true)
  await page.click('#start')
  await page.waitForSelector('#timerStatus.running')
  await page.waitForTimeout(430)

  const status = await page.innerText('#timerStatus')
  assert.match(status, /持续轮询中/)
  assert.match(status, /已发送 [2-9] 次/)
  assert.match(status, /正常 [1-9]/)

  await page.waitForSelector('[data-monitor-key="1:holdingRegisters:0"]')
  assert.match(await page.innerText('[data-monitor-key="1:holdingRegisters:0"]'), /42/)
  assert.match(await page.innerText('[data-monitor-key="1:holdingRegisters:1"]'), /43/)
  assert.match(await page.innerText('#monitorPanel'), /保持寄存器/)
  assert.equal(await page.locator('#monitorFormat option:checked').innerText(), '无符号 (U16)')
  await page.selectOption('#monitorFormat', 'BIN')
  assert.equal(await page.locator('#monitorFormat option:checked').innerText(), '二进制 (BIN)')

  const before = await page.innerText('#timerStatus')
  await page.click('#timer')
  await page.waitForTimeout(240)
  const after = await page.innerText('#timerStatus')
  assert.match(after, /已停止/)
  assert.notEqual(before, after)

  await page.click('#monitorPause')
  assert.match(await page.innerText('#monitorPause'), /继续/)
  await page.click('#monitorPause')
  await page.click('#monitorClear')
  assert.match(await page.innerText('#monitorTable'), /成功读取 01–04 后自动记录变量/)

  await page.fill('#raw', '00 02 00 00 00 06 01 01 00 20 00 02')
  await page.waitForSelector('#send:not([aria-disabled])')
  await page.click('#send')
  await page.waitForSelector('[data-monitor-key="1:coils:32"]')
  assert.match(await page.innerText('[data-monitor-key="1:coils:32"]'), /1 开/)
  assert.match(await page.innerText('[data-monitor-key="1:coils:33"]'), /0 关/)

  console.log('master-ui.mjs: ALL CHECKS PASSED')
} finally {
  await browser.close()
  server.close()
}
