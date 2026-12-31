import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { desktop, create, settle, evidence, listen } from './support.mjs'

const peer = await listen()
const runs = []
try {
  for (const scale of [1.25,1,1.5]) {
    const app = await desktop(1024,720,scale)
    const p = app.page
    try {
      const baseSockets = peer.sockets.length
      await create(p, 'TCP', peer.port)
      await p.waitForSelector('#connect[aria-label="断开"]')
      await p.fill('#raw','00 03 0A')
      const count = () => p.locator('.session').count()
      const totals = { scale, escape:0, cancel:0, submit:0 }
      for (let n = 0; n < 12; n++) {
        await p.click('#add')
        await p.click('[data-protocol=TCP]')
        await p.fill('#new-ip','127.0.0.1')
        await p.fill('#new-port',String(peer.port))
        await p.locator('#new-port').blur()
        await settle(p)
        assert.equal(await count(), 1)
        assert.equal(await p.locator('#setup[open]').count(), 1)
        if (n%3 === 0) {
          await p.keyboard.press('Escape')
          totals.escape++
        } else if (n%3 === 1) {
          await p.click('#cancel')
          totals.cancel++
        } else {
          await p.locator('#new-port').press('Enter')
          await p.waitForFunction(() => document.querySelectorAll('.session').length === 2)
          await p.waitForSelector('#connect[aria-label="断开"]')
          assert.equal(await p.inputValue('#raw'),'')
          await p.keyboard.press('Control+w')
          await p.waitForFunction(() => document.querySelectorAll('.tabGroup').length === 1)
          assert.equal(await count(), 2)
          await p.locator('.session').last().press('Delete')
          await p.waitForFunction(() => document.querySelectorAll('.session').length === 1)
          totals.submit++
        }
        await p.waitForSelector('#setup[open]',{ state:'detached' })
        // Stale form submissions from a closed dialog must be ignored.
        await p.evaluate(() => document.querySelector('#newSession').requestSubmit())
        await settle(p)
        assert.equal(await count(), 1)
        assert.equal(await p.inputValue('#raw'),'00 03 0A')
        assert.equal(await p.locator('#records .row').count(), 0)
        assert.equal(peer.sockets.length, baseSockets + 1 + totals.submit)
      }
      runs.push(totals)
      console.log('Dialog sessions passed',totals)
    } finally { await app.close() }
  }
  await fs.writeFile(path.join(evidence,'dialog.json'),JSON.stringify(runs,null,2))
} finally { peer.close() }
