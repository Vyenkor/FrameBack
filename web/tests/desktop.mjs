import assert from 'node:assert/strict'
import { once } from 'node:events'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { desktop, capture, create, listen, settle, evidence } from './support.mjs'

const app = await desktop()
const { page: p } = app
const network = await listen()
const peers = []
const evidenceLog = { windows: app.log, peer: [], sessions: [], checks: [] }
const checks = evidenceLog.checks
const fmt = buf => buf.toString('hex').toUpperCase().match(/../g)?.join(' ') || ''
const bytes = hex => Buffer.from(hex.replaceAll(/\s/g, ''), 'hex')
const value = id => p.inputValue('#' + id)
const text = id => p.locator(id).innerText()
const waitForText = (id, value) => p.waitForFunction(([sel, expected]) => document.querySelector(sel)?.innerText === expected, [id, value])
const ready = () => p.waitForSelector('#send:not([aria-disabled])')
const clickSend = async () => { await ready(); await p.click('#send') }
const inspect = async (label) => {
  const rows = await p.locator('#records .row').evaluateAll(rows => rows.map(r => ({
    time: r.querySelector('time').innerText,
    direction: r.querySelector('.direction').dataset.code ?? r.querySelector('.direction').innerText,
    hex: [...r.querySelector('.bytes').childNodes].filter(n=>!n.classList?.contains('bad')).map(n=>n.textContent).join(''),
    note: r.querySelector('.bad')?.innerText ?? '',
  })))
  const counts = await p.locator('#metrics .volume').allTextContents()
  assert.deepEqual(counts, ['TX','RX'].map(d => String(rows.filter(r => r.direction === d).reduce((n,r)=>n+r.hex.split(' ').length,0))))
  rows.forEach(r => assert.match(r.time, /^\d\d:\d\d:\d\d\.\d{3}$/))
  evidenceLog.sessions.push({ label, rows, counts })
  return rows
}
const status = async () => p.locator('.lastState').getAttribute('aria-label')
const tab = index => p.locator('.session').nth(index).click()
const logged = (id, direction, buf) => evidenceLog.peer.push({
  id, time: new Date().toISOString(), direction, hex: fmt(buf), bytes: buf.length
})
function verifyPeer(peer, rows) {
  for (const [direction, other] of [['TX', 'RX'], ['RX', 'TX']]) {
    const observed = rows.filter(r => r.direction === direction).map(r => r.hex).join(' ')
    const actual = evidenceLog.peer.filter(r => r.id === peer.id && r.direction === other).map(r => r.hex).join(' ')
    assert.equal(observed, actual, 'Peer ' + peer.id + ' disagrees with application ' + direction)
  }
  assert.equal(peer.buffer.length, 0, 'Unexpected extra data at peer ' + peer.id)
}

class Peer {
  constructor(socket) {
    this.id = peers.length + 1
    peers.push(this)
    this.socket = socket
    this.buffer = Buffer.alloc(0)
    socket.on('data', data => {
      this.buffer = Buffer.concat([this.buffer, data])
      logged(this.id, 'RX', data)
    })
  }
  async expect(hex) {
    const expected = bytes(hex)
    for (let i = 0; i < 200 && this.buffer.length < expected.length; i++) await delay(10)
    assert.equal(fmt(this.buffer), fmt(expected), 'Peer should receive the exact request once')
    this.buffer = Buffer.alloc(0)
  }
  send(hex) {
    const data = bytes(hex)
    logged(this.id, 'TX', data)
    this.socket.write(data)
  }
}

async function connect(keyboard = false) {
  const peer = once(network.server, 'connection').then(([socket]) => new Peer(socket))
  if (keyboard) await p.keyboard.press('Enter')
  else await p.click('#connect')
  await waitForText('.connectionStatus:not(#resultNote)', '已连接')
  if(await p.getAttribute('#frames','aria-pressed')==='false') await p.click('#frames')
  await p.focus('#raw')
  return peer
}

async function command(peer, request, response) {
  await clickSend()
  await peer.expect(request)
  peer.send(response)
  await ready()
  assert.equal(await text('#records .recordBlock:last-child .row:last-child .bytes'), fmt(bytes(response)))
}

async function run() {
  assert.equal(await p.title(), 'FrameBack')
  assert.equal(await p.locator('#scene,.session').count(), 0)
  assert.doesNotMatch(await text('body'), /模拟|预设回复|回显|原型/)
  await p.click('#add')
  assert.ok(await p.isDisabled('#confirm'))
  await p.click('[data-protocol=TCP]')
  await p.fill('#new-ip', '999.99.0.9')
  await p.click('#confirm')
  assert.match(await text('#setupError'), /IPv4/)
  // A 15-character maxlength used to silently turn this into a valid, different IP.
  await p.fill('#new-ip', '192.168.123.1234')
  assert.equal(await value('new-ip'), '192.168.123.1234')
  await p.click('#confirm')
  assert.match(await text('#setupError'), /IPv4/)
  await p.fill('#new-ip', '127.0.0.1')
  await p.fill('#new-port', '65536')
  await p.click('#confirm')
  assert.match(await text('#setupError'), /端口/)
  await p.keyboard.press('Escape')
  assert.equal(await p.locator('.session').count(), 0)
  await p.locator('#add').press('Enter')
  await p.keyboard.press('Enter')
  await p.locator('#new-ip').press('Control+a')
  await p.keyboard.insertText('127.0.0.1')
  await p.keyboard.press('Tab')
  await p.keyboard.press('Control+a')
  await p.keyboard.insertText(String(network.port))
  await p.keyboard.press('Enter')
  await p.waitForSelector('#connect:focus')
  assert.equal(await text('.connectionStatus:not(#resultNote)'), '未连接')
  assert.equal(await p.locator('#records .row').count(), 0)
  assert.equal(await value('raw'), '')
  const a = await connect(true)
  await p.waitForSelector('#raw:focus')
  assert.ok(await p.isHidden('#ip'))
  assert.ok(await p.isHidden('#port'))
  await p.keyboard.insertText('0000a5 7E\n00ff')
  await ready()
  await p.keyboard.press('Tab')
  assert.equal(await p.evaluate(() => document.activeElement.id), 'send')
  await p.keyboard.down('Enter')
  await a.expect('00 00 A5 7E 00 FF')
  await p.waitForSelector('.lastState[title=等待]')
  assert.equal(await text('#records .row .bytes'), '00 00 A5 7E 00 FF')
  assert.equal(await p.locator('#records .row').count(), 1)
  assert.ok(await p.isDisabled('#raw'))
  assert.ok(await p.isDisabled('#send'))
  a.send('00 A4 FF 5A')
  await ready()
  for (let i = 0; i < 6; i++) await p.keyboard.down('Enter')
  await p.keyboard.up('Enter')
  await delay(120)
  assert.equal(a.buffer.length, 0)
  assert.equal(await status(), '正常')
  assert.equal(await text('#records .recordBlock:last-child .row:last-child .bytes'), '00 A4 FF 5A')
  assert.equal(await p.locator('#records .row').count(), 2)
  checks.push('keyboard creation, connection, one TX on held Enter, reply from independent peer')
  for (const [bad, message] of [['0', /每个字节/], ['0 1', /每个字节/], ['ZT', /十六进制/]]) {
    await p.fill('#raw', bad)
    await p.waitForSelector('#reqError:visible')
    assert.match(await text('#reqError'), message)
    assert.ok(await p.isDisabled('#send'))
  }
  await p.fill('#raw', '00 00 A5 7E 00 FF')
  await command(a, '0000A57E00FF', '00 56 32 01')
  checks.push('invalid raw drafts blocked, leading zeroes and custom function preserved, changed reply')
  await inspect('TCP 原始报文与可变回复')
  await capture(p, 'tcp-actual')
  await create(p, 'TCP', network.port)
  const b = await connect()
  await p.fill('#raw', '001100')
  await clickSend()
  await b.expect('001100')
  await tab(0)
  b.send('00 12 13')
  await delay(160)
  assert.equal(await p.locator('#records .row').count(), 4)
  assert.equal(await value('raw'), '00 00 A5 7E 00 FF')
  await p.locator('.session.active').press('ArrowDown')
  await ready()
  assert.equal(await text('#records .recordBlock:last-child .row:last-child .bytes'), '00 12 13')
  assert.equal(await value('raw'), '001100')
  assert.equal(await p.locator('#records .row').count(), 2)
  await inspect('会话 B 后台接收')
  checks.push('two live connections, reply routed while another tab is active')
  await p.click('#add')
  await p.click('[data-protocol=RTU]')
  await p.waitForSelector('#setup[aria-busy="false"]')
  const ports = JSON.parse(execFileSync('pwsh.exe', ['-NoProfile', '-Command',
    'ConvertTo-Json -InputObject @([System.IO.Ports.SerialPort]::GetPortNames() | Sort-Object) -Compress'],
    { windowsHide: true, encoding: 'utf8' }))
  await p.waitForFunction(n => document.querySelectorAll('#new-serial option:not(:disabled)').length === n, ports.length)
  assert.deepEqual((await p.locator('#new-serial option:not(:disabled)').allTextContents()).sort(), ports)
  evidenceLog.ports = ports
  if (ports.length) {
    await capture(p, 'new-rtu')
    await p.click('#confirm')
    await waitForText('.connectionStatus:not(#resultNote)', '串口未打开')
    assert.equal(await p.locator('#records .row').count(), 0)
    assert.equal(await text('#connect'), '打开串口')
    assert.deepEqual(await Promise.all(['speed','bits','parity','stop'].map(value)), ['9600','8','无','1'])
    await p.selectOption('#speed', '115200')
    await p.selectOption('#parity', '偶')
    await p.click('[data-mode="0"]')
    await p.waitForFunction(() => document.querySelector('#frame').value === '01 03 00 00 00 02 C4 0B')
    assert.ok(await p.locator('#frame').evaluate(el=>el.readOnly))
    assert.equal(await text('#preview'),'01 03 00 00 00 02 C4 0B')
    assert.ok(await p.isDisabled('#send'))
    await p.fill('#station', '2')
    await p.waitForFunction(() => document.querySelector('#frame').value.startsWith('02 03'))
    await capture(p, 'rtu-offline')
    await p.locator('.session.active').click({ button: 'right' })
    await p.click('#closeSession')
    await p.waitForFunction(() => document.querySelectorAll('.session').length === 2)
  } else {
    assert.ok(await p.isDisabled('#confirm'))
    await p.keyboard.press('Escape')
  }
  checks.push('Windows COM names and RTU offline settings/CRC, no serial device opened')
  await tab(0)
  await p.click('[data-mode="0"]')
  await ready()
  await p.click('[data-mode="1"]')
  await p.selectOption('#fn','6')
  await p.fill('#unit','7')
  await p.fill('#addr','34')
  assert.equal(await p.getAttribute('#send','aria-label'),'发送')
  await p.fill('#value', '0000000000065536')
  await p.waitForSelector('#reqError:visible')
  assert.equal(await value('value'), '0000000000065536')
  assert.ok(await p.isDisabled('#send'))
  assert.equal(a.buffer.length, 0)
  await p.fill('#value', '259')
  await ready()
  assert.equal(await value('frame'), '00 01 00 00 00 06 07 06 00 22 01 03')
  await capture(p, 'tcp-write')
  await commandWithWrite(a, '00 01 00 00 00 06 07 06 00 22 01 03')
  await p.waitForFunction(() => document.querySelector('#frame').value.startsWith('00 02'))
  await p.fill('#value','65536')
  await p.waitForSelector('#reqError:visible')
  await p.click('[data-mode="2"]')
  await p.click('[data-mode="1"]')
  assert.equal(await value('value'),'65536')
  assert.ok(await p.isDisabled('#send'))
  await p.click('[data-mode="0"]')
  await ready()
  const assisted = [1, 2, 3, 4, 5, 6, 15, 16]
  for (const fn of assisted) {
    if (fn === 5) await p.click('[data-mode="1"]')
    await p.selectOption('#fn', String(fn))
    await p.fill('#unit', '1')
    await p.fill('#addr', '0')
    if (fn === 5) await p.selectOption('#coil', '1')
    if (fn === 6) await p.fill('#value', '99')
    if (fn === 15) await p.fill('#value', '1,0,1')
    if (fn === 16) await p.fill('#value', '1,2')
    if (fn < 5) await p.fill('#qty', '2')
    await ready()
    const request = await value('frame')
    const tid = '00 0' + (assisted.indexOf(fn) + 2)
    const expected = {
      1: '00 02 00 00 00 06 01 01 00 00 00 02',
      2: '00 03 00 00 00 06 01 02 00 00 00 02',
      3: '00 04 00 00 00 06 01 03 00 00 00 02',
      4: '00 05 00 00 00 06 01 04 00 00 00 02',
      5: '00 06 00 00 00 06 01 05 00 00 FF 00',
      6: '00 07 00 00 00 06 01 06 00 00 00 63',
      15: '00 08 00 00 00 08 01 0F 00 00 00 03 01 05',
      16: '00 09 00 00 00 0B 01 10 00 00 00 02 04 00 01 00 02'
    }
    assert.equal(request, expected[fn])
    if (fn >= 5) {
      const response = fn === 15 ? '00 08 00 00 00 06 01 0F 00 00 00 03' :
        fn === 16 ? '00 09 00 00 00 06 01 10 00 00 00 02' : request
      await clickSend()
      await a.expect(request)
      a.send(response)
      await ready()
      assert.equal(await status(), '正常')
    } else {
      const response = tid + ' 00 00 00 ' + (fn < 3 ? '04 01 0' + fn + ' 01 03' : '07 01 0' + fn + ' 04 00 0C 00 01')
      await command(a, request, response)
    }
  }
  checks.push('eight assisted requests, HEX/field synchronization, manual transaction and independent write draft')
  await p.click('[data-mode="0"]')
  await p.selectOption('#fn', '3')
  await ready()
  await clickSend()
  await a.expect('00 08 00 00 00 06 01 03 00 00 00 02')
  const before = await p.locator('#records .row').count()
  a.send('00 08 00 00 00')
  await p.waitForFunction(n => document.querySelectorAll('#records .row').length === n + 1, before)
  assert.equal(await status(), '等待')
  a.send('03 01 83 02')
  await ready()
  assert.equal(await status(), '异常')
  assert.match(await text('#records .recordBlock:last-child .row:last-child .bytes'), /异常码 02/)
  await capture(p, 'tcp-exception')
  await p.click('[data-mode="1"]')
  await ready()
  const timeoutRequest = await value('frame')
  await clickSend()
  await a.expect(timeoutRequest)
  const rxCount = await text('#metrics .volume.RX')
  await p.waitForSelector('.lastState[title=超时]')
  assert.equal(await text('#metrics .volume.RX'), rxCount)
  assert.equal(await text('#records .recordBlock:last-child .row:last-child .direction'), '超时')
  assert.match(await text('#records .recordBlock:last-child .row:last-child .bytes'), /未收到回复，请先读取核对/)
  assert.equal(a.buffer.length, 0)
  await capture(p, 'tcp-timeout')
  await ready()
  const afterTimeout = await value('frame')
  await clickSend()
  await a.expect(afterTimeout)
  a.send(timeoutRequest)
  await p.waitForFunction(() => document.querySelector('#records .recordBlock:last-child .row:last-child .bytes').innerText.includes('迟到'))
  assert.equal(await status(), '等待')
  a.send(afterTimeout)
  await ready()
  assert.equal(await status(), '正常')
  checks.push('fragmented exception 02, real 3 s timeout, no synthetic RX, late reply isolation')
  await p.click('[data-mode="2"]')
  const longFrame = Array.from({ length: 259 }, (_, i) => (i % 256).toString(16).padStart(2, '0')).join(' ').toUpperCase()
  await p.fill('#raw', longFrame)
  await clickSend()
  await a.expect(longFrame)
  a.send('00 EE')
  await ready()
  const copy = await p.evaluate(() => {
    const records = document.querySelector('#records')
    getSelection().selectAllChildren(records)
    const clipboardData = new DataTransfer()
    document.dispatchEvent(new ClipboardEvent('copy', { clipboardData, cancelable: true, bubbles: true }))
    getSelection().removeAllRanges()
    return clipboardData.getData('text/plain')
  })
  assert.ok(copy.includes('TX  ' + longFrame))
  assert.match(copy, /RX  00 EE/)
  await p.evaluate(() => {
    const el = document.querySelector('#grid')
    el.scrollTop = 15
    getSelection().selectAllChildren(el.querySelector('.bytes'))
  })
  await delay(100)
  a.send('FA CE')
  await p.waitForSelector('#jump:visible')
  assert.equal(await p.evaluate(() => document.querySelector('#grid').scrollTop), 15)
  assert.equal(await p.evaluate(() => getSelection().toString()), '00 00 A5 7E 00 FF')
  await p.click('#jump')
  assert.equal(await p.evaluate(() => { const e = document.querySelector('#grid'); return e.scrollHeight - e.scrollTop - e.clientHeight }), 0)
  checks.push('259-byte unmodified payload, copy directions, scroll and text selection retained')
  const history = await inspect('会话 A 收发、分段、超时和迟到数据')
  verifyPeer(a, history)
  a.socket.end()
  await p.waitForSelector('#linkError:visible')
  assert.match(await text('#linkError'), /断开/)
  assert.equal(await text('.connectionStatus'), '未连接')
  assert.ok(await p.isDisabled('#send'))
  const other = await listen()
  other.close()
  await p.fill('#port', String(other.port))
  await p.click('#connect')
  await waitForText('.connectionStatus:not(#resultNote)', '连接失败')
  assert.match(await text('#linkError'), /端口/)
  await p.fill('#port', String(network.port))
  const c = await connect()
  await p.fill('#raw', '00 00')
  await command(c, '0000', '00 0F')
  await clickSend()
  await c.expect('0000')
  c.socket.end()
  await p.waitForSelector('#linkError:visible')
  assert.equal(await text('.connectionStatus'), '未连接')
  assert.equal(await status(), '失败')
  assert.equal(await text('#records .recordBlock:last-child .row:last-child .direction'), '发送')
  assert.ok(await p.isDisabled('#send'))
  const disconnected = await inspect('会话 A 重连后，已写出请求且对端在回复前断开')
  verifyPeer(c, disconnected.slice(history.length))
  const d = await connect()
  await command(d, '0000', '00 41')
  const reconnected = await inspect('会话 A 再次重连并收到新回复')
  verifyPeer(d, reconnected.slice(disconnected.length))
  await p.click('#connect')
  await waitForText('.connectionStatus:not(#resultNote)', '未连接')
  await tab(1)
  await clickSend()
  await b.expect('00 11 00')
  await p.waitForFunction(() => document.querySelectorAll('#records .row').length === 3)
  verifyPeer(b, await inspect('会话 B 等待回复时关闭'))
  const closed = once(b.socket, 'close')
  await p.keyboard.press('Control+w')
  await p.waitForFunction(() => document.querySelectorAll('.tabGroup').length === 1)
  assert.equal(await p.locator('.session').count(),2)
  assert.equal(b.socket.destroyed,false)
  await p.locator('.session').last().press('Delete')
  await p.waitForFunction(() => document.querySelectorAll('.session').length === 1)
  await closed
  assert.equal(await text('.connectionStatus'), '未连接')
  checks.push('every TX and RX byte on all four connections agrees with the independent endpoint')
  checks.push('remote FIN, connection refused, reconnect, disconnect, close during pending request')
  assert.deepEqual(app.errors, [])
  console.log('Desktop checks passed:', checks.length, 'peer transfers:', evidenceLog.peer.length)
}

async function commandWithWrite(peer, request) {
  await clickSend()
  await peer.expect(request)
  peer.send(request)
  await ready()
  assert.equal(await status(), '正常')
  assert.equal(await text('#records .recordBlock:last-child .row:last-child .bytes'), fmt(bytes(request)))
  assert.equal(await p.locator('#records .recordBlock:last-child .row:last-child .bad').count(), 0)
}

try {
  await run()
  await fs.writeFile(path.join(evidence, 'tcp-peer-and-app.json'), JSON.stringify(evidenceLog, null, 2))
} catch (err) {
  console.error('Completed:', checks, '\nPage:', (await text('body')).slice(-1100), app.errors)
  await capture(p, 'desktop-failure').catch(() => {})
  throw err
} finally {
  network.close()
  await app.close()
}
