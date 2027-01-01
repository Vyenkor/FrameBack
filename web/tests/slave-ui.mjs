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
    const slaves = new Map()
    const configs = new Map()
    window.__slaveWrite = (session, area, address, value) => {
      const cfg = configs.get(session)
      if (cfg?.response?.writeProtect) return false
      const snap = slaves.get(session)
      if (!snap) return false
      if (area === 'coils') snap.coils[address] = value !== 0
      if (area === 'holdingRegisters') snap.holdingRegisters[address] = value
      return true
    }
    const makeSnapshot = (cfg) => ({
      unitId: cfg.unitId,
      coilsCount: cfg.coils,
      discreteInputsCount: cfg.discreteInputs,
      holdingRegistersCount: cfg.holdingRegisters,
      inputRegistersCount: cfg.inputRegisters,
      coils: Array(cfg.coils).fill(false),
      discreteInputs: Array(cfg.discreteInputs).fill(false),
      holdingRegisters: Array(cfg.holdingRegisters).fill(0),
      inputRegisters: Array(cfg.inputRegisters).fill(0),
    })
    window.__pushNotice = (notice) => {
      for (const fn of listeners) fn({ data: notice })
    }
    window.chrome = {
      webview: {
        addEventListener: (_type, fn) => listeners.push(fn),
        postMessage: (msg) => {
          let result = null
          if (msg.action === 'ports') result = ['COM3', 'COM4']
          else if (msg.action === 'localIps') result = ['127.0.0.1', '192.168.1.10']
          else if (msg.action === 'windowState') result = { maximized: false }
          else if (msg.action === 'create') result = true
          else if (msg.action === 'slaveConfig') {
            const snap = makeSnapshot(msg.slave)
            for (const cell of msg.slave.initialValues || []) {
              if (cell.area === 'coils') snap.coils[cell.address] = cell.value !== 0
              if (cell.area === 'holdingRegisters') snap.holdingRegisters[cell.address] = cell.value
            }
            slaves.set(msg.session, snap)
            configs.set(msg.session, msg.slave)
            window.__lastSlaveConfig = msg.slave
            result = snap
          } else if (msg.action === 'slavePolicy') {
            configs.set(msg.session, msg.slave)
            window.__lastSlaveConfig = msg.slave
            result = slaves.get(msg.session) || makeSnapshot(msg.slave)
          } else if (msg.action === 'slaveEdit') {
            const snap = slaves.get(msg.session)
            for (const cell of msg.edits || []) {
              if (cell.area === 'coils') snap.coils[cell.address] = cell.value !== 0
              if (cell.area === 'discreteInputs') snap.discreteInputs[cell.address] = cell.value !== 0
              if (cell.area === 'holdingRegisters') snap.holdingRegisters[cell.address] = cell.value
              if (cell.area === 'inputRegisters') snap.inputRegisters[cell.address] = cell.value
            }
            result = { ...snap, coils: [...snap.coils], discreteInputs: [...snap.discreteInputs], holdingRegisters: [...snap.holdingRegisters], inputRegisters: [...snap.inputRegisters] }
            slaves.set(msg.session, result)
          } else if (msg.action === 'slaveReset') {
            const prev = slaves.get(msg.session)
            result = makeSnapshot({ unitId: prev.unitId, coils: prev.coilsCount, discreteInputs: prev.discreteInputsCount, holdingRegisters: prev.holdingRegistersCount, inputRegisters: prev.inputRegistersCount })
            slaves.set(msg.session, result)
          } else if (msg.action === 'open') result = 1
          else if (msg.action === 'linkInfo') result = { local: '127.0.0.1:5020', remote: '', peers: [] }
          queueMicrotask(() => {
            for (const fn of listeners) fn({ data: { type: 'result', id: msg.id, session: msg.session, data: result } })
          })
        },
      },
    }
  })

  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle' })

  // 1. Open TCP new session dialog and verify unified terminology
  await page.click('[data-launch=TCP]')
  await page.waitForSelector('#setup[open]')
  const tcpRoleTexts = await page.locator('#setup .tcpRole button').allInnerTexts()
  assert.deepEqual(tcpRoleTexts, ['TCP 主站', 'TCP 从站'])

  // 2. Switch to TCP 从站 and create session
  await page.click('#setup [data-role=slave]')
  await page.fill('#new-localPort', '5020')
  await page.fill('#new-slaveUnitId', '5')
  await page.fill('#new-slaveCoils', '8')
  await page.fill('#new-slaveHoldingRegisters', '8')
  await page.click('#confirm')

  // 3. Verify SlavePanel renders with unit id and 4 areas, no RequestPanel
  await page.waitForSelector('#slavePanel')
  assert.equal(await page.locator('#request').count(), 0)
  assert.match(await page.innerText('#slaveUnitBadge'), /站号\s*#5/)
  const areaTexts = await page.locator('#slavePanel [role=tablist] button').allInnerTexts()
  assert.equal(areaTexts.length, 4)
  assert.ok(areaTexts[0].includes('线圈'))
  assert.ok(areaTexts[1].includes('离散输入'))
  assert.ok(areaTexts[2].includes('保持寄存器'))
  assert.ok(areaTexts[3].includes('输入寄存器'))

  // 4. Edit holding register #0 to 4321
  const reg0 = page.locator('#slavePanel [data-slave-input="0"]')
  await reg0.fill('4321')
  await reg0.press('Enter')
  await page.waitForTimeout(50)
  assert.equal(await reg0.inputValue(), '4321')

  // 5. Switch to coils and toggle coil #1 to 1 (ON)
  await page.click('#slavePanel [data-area=coils]')
  const coil1 = page.locator('#slavePanel [data-slave-toggle="1"]')
  assert.equal((await coil1.innerText()).trim(), '0 (OFF)')
  await coil1.click()
  await page.waitForTimeout(50)
  assert.equal((await coil1.innerText()).trim(), '1 (ON)')

  // 6. Simulate master write push from Bridge and verify table updates + changed highlight
  await page.evaluate(() => {
    window.__pushNotice({
      type: 'slave',
      session: 's1',
      data: {
        unitId: 5,
        coilsCount: 8,
        discreteInputsCount: 100,
        holdingRegistersCount: 8,
        inputRegistersCount: 100,
        coils: [true, true, false, false, false, false, false, false],
        discreteInputs: Array(100).fill(false),
        holdingRegisters: [4321, 777, 0, 0, 0, 0, 0, 0],
        inputRegisters: Array(100).fill(0),
      },
    })
  })
  await page.waitForTimeout(50)
  assert.equal((await page.locator('#slavePanel [data-slave-toggle="0"]').innerText()).trim(), '1 (ON)')
  assert.ok(await page.locator('#slavePanel [data-slave-addr="0"]').evaluate(el => el.classList.contains('masterUpdated')))

  // 6b. Configure data and response policies; the mock bridge applies write protect
  await page.click('#slavePolicyToggle')
  await page.waitForSelector('#slavePolicy')
  await page.click('#addDataRule')
  await page.waitForSelector('[data-rule="0"]')
  assert.match(await page.innerText('#slavePolicy'), /递增加回绕|周期翻转/)
  await page.selectOption('#responseMode', 'Delay')
  await page.waitForSelector('#responseDelay')
  await page.fill('#responseDelay', '250')
  await page.check('#writeProtect')
  await page.waitForTimeout(80)
  const sentConfig = await page.evaluate(() => window.__lastSlaveConfig)
  assert.equal(sentConfig.response.mode, 'Delay')
  assert.equal(sentConfig.response.delayMilliseconds, 250)
  assert.equal(sentConfig.response.writeProtect, true)
  assert.equal(sentConfig.dataRules.length, 1)
  assert.equal(await page.evaluate(() => window.__slaveWrite('s1', 'holdingRegisters', 2, 99)), false)

  // 7. Verify RTU new session dialog shows RTU 主站 / RTU 从站
  await page.click('button[aria-label="新建会话"]')
  await page.waitForSelector('#setup[open]')
  await page.click('#setup button:has-text("RTU")')
  const rtuRoleTexts = await page.locator('#setup .tcpRole button').allInnerTexts()
  assert.deepEqual(rtuRoleTexts, ['RTU 主站', 'RTU 从站'])

  console.log('slave-ui.mjs: ALL CHECKS PASSED')
} finally {
  await browser.close()
  server.close()
}
