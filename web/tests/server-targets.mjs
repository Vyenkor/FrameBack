import assert from 'node:assert/strict'
import { once } from 'node:events'
import net from 'node:net'
import fs from 'node:fs/promises'
import path from 'node:path'
import { capture, create, desktop, evidence, listen, settle } from './support.mjs'

const app = await desktop()
const p = app.page
p.setDefaultTimeout(6500)
const probe = await listen()
const port = probe.port
probe.close()
const clients = []
const frame = '00 01 00 00 00 06 01 06 00 10 00 02'
const hex = frame.replaceAll(' ', '')
const options = '#peerTarget option'
const dialog = p.locator('#libraryDialog')
const received = {}
async function join(name) {
  const socket = net.connect({ host: '127.0.0.1', port })
  clients.push(socket)
  received[name] = ''
  socket.on('data', data => { received[name] += data.toString('hex') })
  await once(socket, 'connect')
  const address = '127.0.0.1:' + socket.localPort
  await p.waitForFunction(text => [...document.querySelectorAll('#peerTarget option')].some(o => o.text === text), address)
  const id = await p.locator(options).filter({hasText:address}).getAttribute('value')
  return { name, socket, address, id }
}
async function closePeer(peer) {
  peer.socket.end()
  await p.locator(options).filter({hasText:peer.address}).waitFor({state:'detached'})
}
async function transmit(button, peer) {
  const before = received[peer.name]
  const done = once(peer.socket, 'data', {signal:AbortSignal.timeout(6000)})
  await p.click(button)
  await done
  await settle(p)
  assert.equal(received[peer.name], before + hex)
}
try {
  await p.click('#add')
  await p.click('[data-protocol=TCP]')
  await p.fill('#new-port','3000000000')
  await p.click('[data-role=server]')
  await p.selectOption('#new-localIp','127.0.0.1')
  await p.fill('#new-localPort', String(port))
  await p.click('#confirm')
  await p.waitForSelector('#peerTarget')
  const a = await join('A'), b = await join('B')
  await p.selectOption('#peerTarget', a.id)
  await p.fill('#raw',frame)
  await p.waitForSelector('#send:not([aria-disabled])')
  for (const cancel of ['button','Escape']) {
    await p.click('#editLink')
    await p.selectOption('#linkPeerTarget', b.id)
    if (cancel === 'Escape') await p.keyboard.press('Escape')
    else await p.click('#linkCard .lite[type=button]')
    assert.equal(await p.inputValue('#peerTarget'), a.id)
  }
  await transmit('#send',a)
  await p.click('#editLink')
  await p.selectOption('#linkPeerTarget', b.id)
  await p.click('#applyLink')
  assert.equal(await p.inputValue('#peerTarget'), b.id)
  await transmit('#send',b)
  await p.click('#frames')
  const folder = await fs.mkdtemp(path.join(evidence,'peer-csv-'))
  const cd = await app.context.newCDPSession(p)
  await cd.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:folder})
  await p.click('#exportLog')
  let file
  for (let i=0; !file && i<60; i++) {
    await p.waitForTimeout(100)
    file = (await fs.readdir(folder)).find(f => f.endsWith('.csv'))
  }
  assert.ok(file)
  const csv = await fs.readFile(path.join(folder,file),'utf8')
  assert.deepEqual(csv.trim().split(/\r?\n/).map(row => row.split(',').at(-1)), ['对端地址',a.address,b.address])

  await p.selectOption('#peerTarget',a.id)
  await p.click('#timer')
  await p.fill('#interval','1500')
  await p.fill('#times','3')
  await transmit('#start',a)
  await p.click('#editLink')
  assert.ok(await p.isDisabled('#linkPeerTarget'))
  await p.keyboard.press('Escape')
  await closePeer(a)
  await p.getByText('已停止，已发送 1 次',{exact:true}).waitFor()
  assert.equal(await p.inputValue('#peerTarget'),'')
  assert.equal(await p.getAttribute('#send','aria-disabled'),'true')
  await p.waitForTimeout(1600)
  assert.deepEqual(received,{ A:hex.repeat(2), B:hex })
  await capture(p,'server-stopped')

  const c = await join('C')
  await p.selectOption('#peerTarget', b.id)
  await p.click('#toggleLibrary')
  await p.click('#newPacket')
  await p.fill('#packetName','目标回归')
  await p.fill('#packetText',frame)
  await p.click('#packetSave')
  await p.locator('.libraryItem').filter({hasText:'目标回归'}).click()
  await p.click('#packetSend')
  assert.ok((await dialog.innerText()).includes(b.address))
  await closePeer(b)
  await p.waitForSelector('#packetConfirm:disabled')
  await capture(p,'server-confirm-invalid')
  await dialog.getByRole('button',{name:'取消'}).click()
  assert.equal(received.C,'')
  await p.selectOption('#peerTarget', c.id)
  await p.click('#packetSend')
  await transmit('#packetConfirm',c)

  const d = await join('D')
  await p.selectOption('#peerTarget','all')
  await p.click('#packetSend')
  for (const peer of [c,d]) assert.ok((await dialog.innerText()).includes(peer.address))
  await closePeer(d)
  await p.waitForSelector('#packetConfirm:disabled')
  await dialog.getByRole('button',{name:'取消'}).click()
  assert.equal(await p.inputValue('#peerTarget'),'all')
  assert.equal(await p.innerText('#peerTarget option:checked'),'全部客户端（1）')
  await transmit('#send',c)
  const e = await join('E')
  await transmit('#send',e)
  assert.deepEqual(received,{ A:hex.repeat(2), B:hex, C:hex.repeat(3), D:'', E:hex })
  await fs.writeFile(path.join(evidence,'server-targets.json'),JSON.stringify({received,csv},null,2))

  const peer = await listen()
  try {
    const opened = once(peer.server,'connection')
    await create(p,'TCP',peer.port)
    const [socket] = await opened
    for (const [request,wrong,correct] of [
      ['000100000008010F001000020103','000100000006010F00200002','000100000006010F00100002'],
      ['00020000000B0110001000020400010002','000200000006011000100003','000200000006011000100002']
    ]) {
      await p.fill('#raw', request)
      await p.waitForSelector('#send:not([aria-disabled])')
      const sent = once(socket,'data',{signal:AbortSignal.timeout(6000)})
      await p.click('#send')
      assert.equal((await sent)[0].toString('hex'),request.toLowerCase())
      socket.write(Buffer.from(wrong,'hex'))
      await p.waitForFunction(text => document.querySelector('#records')?.textContent.includes(text),wrong.match(/../g).join(' '))
      assert.equal(await p.getAttribute('.lastState','title'),'等待')
      socket.write(Buffer.from(correct,'hex'))
      await p.waitForSelector('.lastState[title=正常]')
    }
  } finally { peer.close() }
  assert.deepEqual(app.errors,[])
  console.log('TCP server destinations, confirmed sends, CSV, hidden port and FC15/16 replies passed')
} catch (error) {
  await capture(p,'server-targets-failure').catch(()=>{})
  throw error
} finally {
  for (const socket of clients) socket.destroy()
  await app.close()
}
