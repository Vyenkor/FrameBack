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
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.addInitScript(() => {
    localStorage.clear()
    localStorage.setItem('FrameBack.autoConnect', 'no')
    localStorage.setItem('FrameBack.sessionHistory.v1', JSON.stringify([{
      mode: 'TCP', role: 'slave', ip: '127.0.0.1', port: '502', localIp: '127.0.0.1', localPort: '5099',
      slaveUnitId: '9', slaveCoils: '16', slaveDiscreteInputs: '16', slaveHoldingRegisters: '32', slaveInputRegisters: '32',
      slaveDataRules: [{ area: 'HoldingRegisters', startAddress: 0, endAddress: 2, kind: 'Increment', intervalMs: 1000 }],
      slaveResponse: { mode: 'Exception', delayMilliseconds: 0, exceptionCode: 4, writeProtect: true },
      opened: 1,
    }]))
    const listeners = []
    const slaves = new Map()
    const configs = new Map()
    const clone = value => JSON.parse(JSON.stringify(value))
    const makeSnapshot = cfg => {
      const snap = {
        unitId: cfg.unitId,
        areas: clone(cfg.areas),
        coils: Array(cfg.areas.coils.quantity).fill(false),
        discreteInputs: Array(cfg.areas.discreteInputs.quantity).fill(false),
        holdingRegisters: Array(cfg.areas.holdingRegisters.quantity).fill(0),
        inputRegisters: Array(cfg.areas.inputRegisters.quantity).fill(0),
      }
      for (const cell of cfg.initialValues || []) {
        const start = cfg.areas[cell.area].start
        const index = cell.address - start
        if (index < 0) continue
        if (cell.area === 'coils') snap.coils[index] = cell.value !== 0
        if (cell.area === 'discreteInputs') snap.discreteInputs[index] = cell.value !== 0
        if (cell.area === 'holdingRegisters') snap.holdingRegisters[index] = cell.value
        if (cell.area === 'inputRegisters') snap.inputRegisters[index] = cell.value
      }
      return snap
    }
    const applyEdit = (snap, cfg, cell) => {
      const index = cell.address - cfg.areas[cell.area].start
      if (index < 0 || index >= snap[cell.area].length) return
      if (cell.area === 'coils' || cell.area === 'discreteInputs') snap[cell.area][index] = cell.value !== 0
      else snap[cell.area][index] = cell.value
    }
    window.__snapshot = session => clone(slaves.get(session))
    window.__pushNotice = notice => {
      for (const fn of listeners) fn({ data: notice })
    }
    window.chrome = {
      webview: {
        addEventListener: (_type, fn) => listeners.push(fn),
        postMessage: msg => {
          let result = null
          if (msg.action === 'ports') result = ['COM3', 'COM4']
          else if (msg.action === 'localIps') result = ['127.0.0.1', '192.168.1.10']
          else if (msg.action === 'windowState') result = { maximized: false }
          else if (msg.action === 'create') result = true
          else if (msg.action === 'slaveConfig') {
            const snap = makeSnapshot(msg.slave)
            slaves.set(msg.session, snap)
            configs.set(msg.session, clone(msg.slave))
            window.__lastSlaveConfig = clone(msg.slave)
            result = clone(snap)
          } else if (msg.action === 'slaveResponse') {
            configs.set(msg.session, clone(msg.slave))
            window.__lastSlaveConfig = clone(msg.slave)
            result = clone(slaves.get(msg.session) || makeSnapshot(msg.slave))
          } else if (msg.action === 'slaveEdit') {
            ;(window.__slaveEditCalls ??= []).push({ edits: clone(msg.edits || []), persistInitial: msg.persistInitial })
            const snap = slaves.get(msg.session)
            const cfg = configs.get(msg.session)
            for (const cell of msg.edits || []) applyEdit(snap, cfg, cell)
            result = clone(snap)
            slaves.set(msg.session, clone(snap))
          } else if (msg.action === 'slaveReset') {
            result = makeSnapshot(configs.get(msg.session))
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

  await page.click('[data-launch=TCP]')
  await page.waitForSelector('#setup[open]')
  const tcpRoleTexts = await page.locator('#setup .tcpRole button').allInnerTexts()
  assert.deepEqual(tcpRoleTexts, ['TCP 主站', 'TCP 从站'])

  assert.equal(await page.locator('#new-localPort').inputValue(), '')
  await page.click('#setup [data-role=slave]')
  assert.equal(await page.locator('#new-localPort').inputValue(), '502')
  await page.fill('#new-localPort', '5020')
  await page.click('#setup [data-role=client]')
  assert.equal(await page.locator('#new-localPort').inputValue(), '')
  await page.click('#setup [data-role=slave]')
  assert.equal(await page.locator('#new-localPort').inputValue(), '5020')
  await page.fill('#new-slaveUnitId', '5')
  await page.fill('#new-slaveCoilsStart', '20')
  await page.fill('#new-slaveCoilsQuantity', '8')
  await page.fill('#new-slaveHoldingRegistersStart', '10')
  await page.fill('#new-slaveHoldingRegistersQuantity', '12')
  await page.click('#confirm')

  await page.waitForSelector('#slavePanel')
  assert.equal(await page.locator('#request').count(), 0)
  await page.click('#slaveReset')
  await page.waitForSelector('#notice:not([hidden])')
  assert.match(await page.locator('#notice').innerText(), /已恢复从站初始值/)

  const layout = await page.evaluate(() => {
    const slave = document.getElementById('slavePanel')
    const log = document.getElementById('logPanel')
    const grip = document.getElementById('slaveGrip')
    const slaveBox = slave.getBoundingClientRect()
    const logBox = log.getBoundingClientRect()
    const gripBox = grip.getBoundingClientRect()
    return {
      slaveBeforeLog: !!(slave.compareDocumentPosition(log) & Node.DOCUMENT_POSITION_FOLLOWING),
      slaveBottom: slaveBox.bottom,
      slaveHeight: slaveBox.height,
      logTop: logBox.top,
      logHeight: logBox.height,
      gripTop: gripBox.top,
      gripBottom: gripBox.bottom,
    }
  })
  assert.ok(layout.slaveBeforeLog)
  assert.ok(layout.slaveBottom <= layout.logTop + 1)
  assert.ok(layout.slaveHeight > layout.logHeight)
  assert.ok(layout.gripTop < layout.slaveBottom && layout.gripBottom > layout.slaveBottom)

  const gripBox = await page.locator('#slaveGrip').boundingBox()
  const startHeight = (await page.locator('#slavePanel').boundingBox()).height
  await page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + 2)
  await page.mouse.down()
  await page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + 42, { steps: 3 })
  await page.mouse.up()
  await page.waitForTimeout(80)
  assert.equal((await page.locator('#slavePanel').boundingBox()).height, startHeight + 40)
  await page.dblclick('#slaveGrip')
  await page.waitForTimeout(80)
  assert.equal((await page.locator('#slavePanel').boundingBox()).height, startHeight)

  assert.match(await page.innerText('#slaveUnitBadge'), /站号\s*5/)
  const areaTexts = await page.locator('#slavePanel [role=tablist] button').allInnerTexts()
  assert.equal(areaTexts.length, 4)
  assert.ok(areaTexts[0].includes('线圈'))
  assert.ok(areaTexts[1].includes('离散输入'))
  assert.ok(areaTexts[2].includes('保持寄存器'))
  assert.ok(areaTexts[3].includes('输入寄存器'))

  // New workspaces default to 20 rows per column group and show the address in every cell.
  assert.equal(await page.locator('#slaveRows').inputValue(), '20')
  assert.equal(await page.evaluate(() => document.querySelector('#addressInCell').checked), true)
  assert.equal((await page.locator('.sheetRow').first().locator('.valueAddress').innerText()).trim(), '10 =')
  assert.equal(await page.locator('.sheetGroup').count(), 1)
  assert.equal(await page.locator('.sheetGroup').first().locator('.valueHead').innerText(), '00010')
  assert.equal(await page.locator('.sheetRow').first().locator('.rowIndex').innerText(), '0')
  assert.equal(await page.locator('#slavePanel [data-slave-input="10"]').count(), 1)
  assert.equal(await page.locator('#slavePanel [data-slave-input="19"]').count(), 1)
  assert.equal(await page.locator('#slavePanel [data-slave-input="9"]').count(), 0)
  assert.equal(await page.locator('#slavePanel [data-slave-input="20"]').count(), 1)
  assert.equal(await page.locator('#slavePanel [data-slave-input="22"]').count(), 0)

  const reg10 = page.locator('#slavePanel [data-slave-input="10"]')
  await reg10.fill('4321')
  await reg10.press('Enter')
  await page.waitForTimeout(80)
  assert.equal(await reg10.inputValue(), '4321')

  const editCallsBeforeSameValue = await page.evaluate(() => window.__slaveEditCalls?.length ?? 0)
  await page.evaluate(() => {
    const snap = window.__snapshot('s1')
    snap.holdingRegisters[0] = 555
    window.__pushNotice({ type: 'slave', session: 's1', data: snap })
  })
  await page.waitForTimeout(60)
  assert.equal(await reg10.inputValue(), '555')
  await reg10.fill('555')
  await reg10.press('Enter')
  await page.waitForTimeout(80)
  const sameValueEdit = await page.evaluate(() => window.__slaveEditCalls?.at(-1))
  assert.equal(await page.evaluate(() => window.__slaveEditCalls?.length ?? 0), editCallsBeforeSameValue + 1)
  assert.deepEqual(sameValueEdit, { edits: [{ area: 'holdingRegisters', address: 10, value: 555 }], persistInitial: true })

  const alias10 = page.locator('#slavePanel [data-slave-alias="10"]')
  assert.equal(await page.locator('.aliasHead').first().innerText(), '名称')
  assert.equal(await alias10.getAttribute('placeholder'), '名称')
  await alias10.fill('Temp. 1')
  await alias10.press('Enter')
  await page.waitForTimeout(80)
  assert.equal(await alias10.inputValue(), 'Temp. 1')
  const stored = await page.evaluate(() => localStorage.getItem('FrameBack.sessionHistory.v1') || '')
  assert.match(stored, /Temp\. 1/)
  assert.match(stored, /slaveHoldingRegistersQuantity/)
  assert.doesNotMatch(stored, /slaveDataRules|writeProtect|exceptionCode/)

  await reg10.press('ArrowDown')
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.slaveInput), '11')
  const reg11 = page.locator('#slavePanel [data-slave-input="11"]')
  await reg11.fill('999')
  await reg11.press('Escape')
  await page.waitForTimeout(30)
  assert.equal(await reg11.inputValue(), '0')

  await alias10.click()
  await page.keyboard.press('ArrowLeft')
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.slaveAlias), '10')

  await page.fill('#slaveAddrSearch', 'Temp. 1')
  await page.waitForTimeout(30)
  assert.equal(await page.locator('#slavePanel [data-slave-input]').count(), 1)
  assert.equal(await page.locator('#slavePanel [data-slave-input="10"]').count(), 1)

  await page.fill('#slaveAddrSearch', '没有这项')
  await page.waitForSelector('#clearSlaveSearch')
  assert.match(await page.innerText('#slaveTable'), /没有找到匹配的地址或名称/)
  await page.click('#clearSlaveSearch')
  assert.equal(await page.inputValue('#slaveAddrSearch'), '')
  await page.waitForSelector('#slavePanel [data-slave-input="10"]')

  await page.selectOption('#slaveRows', '10')
  await page.waitForTimeout(30)
  assert.equal(await page.locator('.sheetGroup').count(), 2)
  const reg20 = page.locator('#slavePanel [data-slave-input="20"]')
  await reg20.fill('234')
  await reg20.evaluate(el => { el.focus(); el.setSelectionRange(2, 2) })
  await reg20.press('ArrowLeft')
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.slaveInput), '20')
  assert.equal(await page.evaluate(() => document.activeElement?.selectionStart), 1)
  assert.equal(await reg20.inputValue(), '234')
  await reg20.press('Escape')
  await reg10.evaluate(el => { el.focus(); el.select() })
  await reg10.press('ArrowRight')
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.slaveInput), '20')

  await page.click('#slaveDisplayButton')
  await page.waitForSelector('#slaveDisplayMenu:popover-open')
  const displayText = await page.innerText('#slaveDisplayMenu')
  assert.match(displayText, /隐藏名称列/)
  assert.match(displayText, /PLC 地址（从 1 开始）/)
  assert.match(displayText, /单元格显示地址/)
  assert.doesNotMatch(displayText, /Hide Name|Address in Cell|Base 1/)
  await page.check('#plcAddresses')
  assert.equal(await page.locator('.sheetGroup').first().locator('.valueHead').innerText(), '4x0010')
  assert.equal(await page.locator('.sheetGroup').first().locator('.sheetRow').first().locator('.rowIndex').innerText(), '1')
  assert.equal(await page.locator('.sheetGroup').nth(1).locator('.sheetRow').first().locator('.rowIndex').innerText(), '1')
  await page.uncheck('#addressInCell')
  assert.equal(await page.locator('.sheetRow').first().locator('.valueAddress').count(), 0)
  await page.check('#addressInCell')
  assert.equal((await page.locator('.sheetRow').first().locator('.valueAddress').innerText()).trim(), '40011 =')
  await page.check('#hideAliasColumns')
  assert.equal(await page.locator('#slavePanel .aliasInput').count(), 0)
  await page.uncheck('#hideAliasColumns')
  assert.equal(await page.locator('#slavePanel [data-slave-alias="10"]').count(), 1)
  await page.click('#slaveDisplayButton')
  await page.waitForTimeout(30)

  const registerBarHeight = await page.locator('#slavePanel .slaveBar').evaluate(el => el.getBoundingClientRect().height)
  assert.ok(registerBarHeight < 60, `register toolbar height ${registerBarHeight}`)
  await page.click('#slavePanel [data-area=coils]')
  assert.equal(await page.locator('#slavePanel .slaveBar').evaluate(el => el.getBoundingClientRect().height), registerBarHeight)
  assert.equal(await page.locator('#slavePanel [data-slave-toggle="20"]').count(), 1)
  assert.equal(await page.locator('#slavePanel [data-slave-toggle="27"]').count(), 1)
  assert.equal(await page.locator('#slavePanel [data-slave-toggle="19"]').count(), 0)
  const coil21 = page.locator('#slavePanel [data-slave-toggle="21"]')
  assert.equal((await coil21.innerText()).trim(), '0 关')
  await page.locator('#slavePanel [data-slave-toggle="20"]').focus()
  await page.keyboard.press('ArrowDown')
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.slaveToggle), '21')
  await coil21.click()
  await page.waitForTimeout(60)
  assert.equal((await coil21.innerText()).trim(), '1 开')

  await page.evaluate(() => {
    const snap = window.__snapshot('s1')
    snap.coils[0] = true
    snap.coils[1] = true
    window.__pushNotice({ type: 'slave', session: 's1', data: snap })
  })
  await page.waitForTimeout(60)
  assert.equal((await page.locator('#slavePanel [data-slave-toggle="20"]').innerText()).trim(), '1 开')
  assert.ok(await page.locator('#slavePanel [data-slave-addr="20"]').evaluate(el => el.classList.contains('masterUpdated')))

  await page.click('#connect')
  await page.waitForSelector('#connect:has-text("停止监听")')
  await page.evaluate(() => {
    const event = (type, time, hex, status, peer) => window.__pushNotice({ type: 'event', session: 's1', generation: 1, data: {
      type, time, hex, note: '', status, peer
    } })
    event('rx', '12:00:00.000', '00 01 00 00 00 06 05 03 00 0A 00 01', '', '127.0.0.1:51000')
    event('rx', '12:00:00.010', '00 02 00 00 00 06 05 03 00 0A 00 01', '', '127.0.0.1:51001')
    event('tx', '12:00:00.020', '00 01 00 00 00 05 05 03 02 12 34', 'sent', '127.0.0.1:51000')
    event('tx', '12:00:00.030', '00 02 00 00 00 05 05 03 02 12 34', 'sent', '127.0.0.1:51001')
  })
  await page.waitForSelector('[data-row="3"]')
  assert.deepEqual(await page.locator('#records .row').evaluateAll(rows => rows.map(row => row.dataset.row)), ['0', '1', '2', '3'])
  assert.deepEqual(await page.locator('#records .row .direction').allInnerTexts(), ['接收', '接收', '发送', '发送'])
  await page.click('#transactions')
  await page.waitForSelector('.transaction')
  await page.click('.transaction')
  assert.deepEqual((await page.locator('.wire .kind').allInnerTexts()).map(text => text.trim()), ['请求', '响应'])
  await page.locator('.wire').first().click({ button: 'right' })
  await page.waitForTimeout(60)
  assert.equal(await page.locator('#savePacket:popover-open').count(), 0)

  await page.click('#frames')
  await page.evaluate(() => {
    window.__pushNotice({ type: 'event', session: 's1', generation: 1, data: {
      type: 'rx', time: '12:00:00.040', hex: '02 03 00 00 00 01 84 38', note: '无法解析的报文，已重新同步', status: 'invalid', peer: '127.0.0.1:51000'
    } })
  })
  await page.waitForSelector('[data-row="4"]')
  assert.match(await page.locator('[data-row="4"]').innerText(), /无法解析的报文/)
  assert.match(await page.locator('.volume.RX').innerText(), /32/)

  await page.selectOption('#responseMode', 'Delay')
  await page.waitForSelector('#responseDelay')
  await page.fill('#responseDelay', '250')
  await page.locator('#responseDelay').press('Enter')
  await page.waitForTimeout(80)
  let sentConfig = await page.evaluate(() => window.__lastSlaveConfig)
  assert.equal(sentConfig.response.mode, 'Delay')
  assert.equal(sentConfig.response.delayMilliseconds, 250)
  assert.equal(sentConfig.areas.holdingRegisters.start, 10)
  assert.equal(sentConfig.areas.holdingRegisters.quantity, 12)
  assert.equal(Object.hasOwn(sentConfig.response, 'writeProtect'), false)
  assert.equal(Object.hasOwn(sentConfig.response, 'exceptionCode'), false)
  assert.equal(Object.hasOwn(sentConfig, 'dataRules'), false)

  await page.fill('#responseDelay', '')
  await page.locator('#responseDelay').press('Enter')
  await page.waitForTimeout(80)
  assert.equal((await page.locator('#slaveError').innerText()).trim(), '延迟回复范围为 0 至 10000 毫秒')
  sentConfig = await page.evaluate(() => window.__lastSlaveConfig)
  assert.equal(sentConfig.response.delayMilliseconds, 250)
  await page.click('#slavePanel [data-area=holdingRegisters]')
  await page.waitForSelector('#slavePanel [data-slave-alias="10"]')
  await alias10.fill('Temp. 2')
  await alias10.press('Enter')
  await page.waitForTimeout(80)
  const savedAfterInvalidDelay = await page.evaluate(() => JSON.parse(localStorage.getItem('FrameBack.sessionHistory.v1') || '[]')[0])
  assert.equal(savedAfterInvalidDelay.slaveResponse.delayMilliseconds, 250)
  await page.fill('#responseDelay', '12.5')
  await page.locator('#responseDelay').press('Enter')
  await page.waitForTimeout(80)
  sentConfig = await page.evaluate(() => window.__lastSlaveConfig)
  assert.equal(sentConfig.response.delayMilliseconds, 250)

  await page.selectOption('#responseMode', 'Busy')
  await page.waitForTimeout(80)
  sentConfig = await page.evaluate(() => window.__lastSlaveConfig)
  assert.equal(sentConfig.response.mode, 'Busy')
  assert.equal(sentConfig.response.delayMilliseconds, 250)
  await page.selectOption('#responseMode', 'Delay')
  await page.waitForSelector('#responseDelay')
  await page.fill('#responseDelay', '250')
  await page.locator('#responseDelay').press('Enter')
  await page.waitForTimeout(80)
  sentConfig = await page.evaluate(() => window.__lastSlaveConfig)
  assert.equal(sentConfig.response.mode, 'Delay')
  assert.equal(sentConfig.response.delayMilliseconds, 250)

  await page.selectOption('#responseMode', 'Busy')
  await page.waitForTimeout(80)
  sentConfig = await page.evaluate(() => window.__lastSlaveConfig)
  assert.equal(sentConfig.response.mode, 'Busy')
  assert.equal(await page.locator('#writeProtect').count(), 0)
  assert.equal(await page.locator('#addDataRule').count(), 0)
  const slaveText = await page.innerText('#slavePanel')
  assert.doesNotMatch(slaveText, /策略|写保护|递增加回绕|随机变化/)

  await page.click('button[aria-label="新建会话"]')
  await page.waitForSelector('#setup[open]')
  await page.click('#setup button:has-text("RTU")')
  const rtuRoleTexts = await page.locator('#setup .tcpRole button').allInnerTexts()
  assert.deepEqual(rtuRoleTexts, ['RTU 主站', 'RTU 从站'])
  await page.click('#setup button:has-text("RTU 从站")')
  assert.equal(await page.locator('#setup .slaveConfigGrid input').count(), 9)
  assert.equal(await page.locator('#new-slaveHoldingRegistersStart').count(), 1)
  assert.equal(await page.locator('#new-slaveInputRegistersQuantity').count(), 1)
  await page.fill('#new-slaveInputRegistersStart', '65535')
  await page.fill('#new-slaveInputRegistersQuantity', '2')
  await page.click('#confirm')
  assert.match(await page.innerText('#setupError'), /起始地址加数量不能超过 65536/)
  assert.equal(await page.locator('#setup[open]').count(), 1)

  await page.fill('#new-slaveInputRegistersStart', '0')
  await page.fill('#new-slaveInputRegistersQuantity', '100')
  await page.fill('#new-slaveHoldingRegistersStart', '10')
  await page.fill('#new-slaveHoldingRegistersQuantity', '65526')
  await page.click('#confirm')
  await page.waitForSelector('#slavePanel [data-slave-input="10"]')
  const largeWindowInputs = await page.locator('#slavePanel [data-slave-input]').count()
  assert.ok(largeWindowInputs > 0 && largeWindowInputs < 200, `virtualized large window rendered ${largeWindowInputs} inputs`)
  assert.equal((await page.locator('.sheetGroup').first().locator('.valueHead').innerText()), '00010')
  await page.click('#slaveDisplayButton')
  await page.waitForSelector('#slaveDisplayMenu:popover-open')
  await page.check('#plcAddresses')
  await page.check('#addressInCell')
  await page.click('#slaveDisplayButton')
  await page.selectOption('#slaveRows', '20')
  await page.waitForTimeout(60)
  await page.locator('#slavePanel [data-slave-input="10"]').focus()
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press('ArrowDown')
    await page.waitForTimeout(5)
  }
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.slaveInput), '40')

  await page.selectOption('#slaveRows', 'fit')
  await page.waitForTimeout(80)
  const fitInputs = await page.locator('#slavePanel [data-slave-input]').count()
  assert.ok(fitInputs > 0 && fitInputs < 100, `virtualized fit view rendered ${fitInputs} inputs`)
  await page.evaluate(() => {
    const table = document.getElementById('slaveTable')
    table.scrollTop = table.scrollHeight
  })
  await page.waitForSelector('#slavePanel [data-slave-input="65535"]', { timeout: 1000 })
  assert.equal((await page.locator('#slavePanel [data-slave-addr="65535"]').first().locator('.valueAddress').innerText()).trim(), '465536 =')

  console.log('slave-ui.mjs: ALL CHECKS PASSED')
} finally {
  await browser.close()
  server.close()
}
