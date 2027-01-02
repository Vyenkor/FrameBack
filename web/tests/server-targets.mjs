import assert from 'node:assert/strict'
import { once } from 'node:events'
import net from 'node:net'
import fs from 'node:fs/promises'
import path from 'node:path'
import { capture, create, desktop, evidence, listen } from './support.mjs'

const app = await desktop()
const p = app.page
p.setDefaultTimeout(6500)
const probe = await listen()
const port = probe.port
probe.close()
const clients = []

function connectMaster(name) {
  const socket = net.connect({ host: '127.0.0.1', port })
  clients.push(socket)
  return once(socket, 'connect').then(() => ({
    name,
    socket,
    address: '127.0.0.1:' + socket.localPort,
  }))
}

function readBytes(socket, length, timeout = 6000) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    const timer = setTimeout(() => cleanup(reject, new Error('timed out waiting for slave response')), timeout)
    function cleanup(done, value) {
      clearTimeout(timer)
      socket.off('data', onData)
      socket.off('error', onError)
      done(value)
    }
    function onError(error) { cleanup(reject, error) }
    function onData(data) {
      chunks.push(data)
      size += data.length
      if (size >= length) cleanup(resolve, Buffer.concat(chunks).subarray(0, length))
    }
    socket.on('data', onData)
    socket.on('error', onError)
  })
}

try {
  await p.click('#add')
  await p.click('[data-protocol=TCP]')
  await p.click('[data-role=slave]')
  await p.selectOption('#new-localIp', '127.0.0.1')
  await p.fill('#new-localPort', String(port))
  await p.click('#confirm')
  await p.waitForSelector('#slavePanel')
  await p.getByRole('button', { name: '停止监听', exact: true }).waitFor()
  assert.equal(await p.locator('#peerTarget').count(), 0)
  assert.equal(await p.locator('#raw').count(), 0)

  await p.selectOption('#responseMode', 'Delay')
  await p.fill('#responseDelay', '300')
  await p.locator('#responseDelay').evaluate(el => el.dispatchEvent(new Event('change')))
  await p.waitForTimeout(150)

  const a = await connectMaster('A')
  const b = await connectMaster('B')
  const requestA = '000100000006010600100002'
  const requestB = '000200000006010600110003'
  const responseA = readBytes(a.socket, 12)
  const responseB = readBytes(b.socket, 12)
  a.socket.write(Buffer.from(requestA, 'hex'))
  await new Promise(resolve => setTimeout(resolve, 50))
  b.socket.write(Buffer.from(requestB, 'hex'))
  assert.equal((await responseA).toString('hex'), requestA)
  assert.equal((await responseB).toString('hex'), requestB)
  await p.waitForFunction(() => document.querySelector('[data-slave-input="16"]')?.value === '2')
  await p.waitForFunction(() => document.querySelector('[data-slave-input="17"]')?.value === '3')

  await p.click('#frames')
  const folder = await fs.mkdtemp(path.join(evidence, 'slave-csv-'))
  const cd = await app.context.newCDPSession(p)
  await cd.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: folder })
  await p.click('#exportLog')
  let file
  for (let i = 0; !file && i < 60; i++) {
    await p.waitForTimeout(100)
    file = (await fs.readdir(folder)).find(f => f.endsWith('.csv'))
  }
  assert.ok(file)
  const csv = await fs.readFile(path.join(folder, file), 'utf8')
  const rows = csv.trim().split(/\r?\n/)
  assert.deepEqual(rows.slice(1).map(row => row.split(',')[3]), [requestA, requestB, requestA, requestB]
    .map(hex => hex.match(/../g).join(' ').toUpperCase()))
  assert.deepEqual(rows.slice(1).map(row => row.split(',').at(-1)), [a.address, b.address, a.address, b.address])
  await capture(p, 'tcp-slave-concurrent-masters')

  const peer = await listen()
  try {
    const opened = once(peer.server, 'connection')
    await create(p, 'TCP', peer.port)
    const [socket] = await opened
    for (const [request, wrong, correct] of [
      ['000100000008010F001000020103', '000100000006010F00200002', '000100000006010F00100002'],
      ['00020000000B0110001000020400010002', '000200000006011000100003', '000200000006011000100002']
    ]) {
      await p.fill('#raw', request)
      await p.waitForSelector('#send:not([aria-disabled])')
      const sent = once(socket, 'data', { signal: AbortSignal.timeout(6000) })
      await p.click('#send')
      assert.equal((await sent)[0].toString('hex'), request.toLowerCase())
      socket.write(Buffer.from(wrong, 'hex'))
      await p.waitForFunction(text => document.querySelector('#records')?.textContent.includes(text), wrong.match(/../g).join(' '))
      assert.equal(await p.getAttribute('.lastState', 'title'), '等待')
      socket.write(Buffer.from(correct, 'hex'))
      await p.waitForSelector('.lastState[title=正常]')
    }
  } finally { peer.close() }

  await fs.writeFile(path.join(evidence, 'server-targets.json'), JSON.stringify({ csv }, null, 2))
  assert.deepEqual(app.errors, [])
  console.log('TCP slave concurrent masters, automatic responses, table updates, CSV order and FC15/16 replies passed')
} catch (error) {
  await capture(p, 'server-targets-failure').catch(() => {})
  throw error
} finally {
  for (const socket of clients) socket.destroy()
  await app.close()
}
