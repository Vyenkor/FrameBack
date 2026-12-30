import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'

export const root = path.resolve(import.meta.dirname, '../..')
export const evidence = path.join(root, 'artifacts',
  process.env.FRAMEBACK_WINDOW_CHECK === '1' ? 'window-check' : 'verification')
export const prototype = path.join(root, 'Agent/Codex/FrameBack-Graphite.html')
// Original design captures use two odd-sized viewports at 100%.
// The desktop acceptance sizes also cover Windows 125% and 150%.
export const layouts = [
  ...[1,1.25,1.5].flatMap(scale=>[[1280,800,scale],[1024,720,scale]]),
  [906,905,1],[1333,905,1],
]
const executable = path.join(root, 'FrameBack.UiHarness', 'bin', 'Release', 'net10.0-windows', 'FrameBack.UiHarness.exe')

export async function listen() {
  const server = net.createServer()
  const sockets = []
  server.on('connection', socket => {
    sockets.push(socket)
    socket.on('error', e => { if (e.code !== 'ECONNRESET') console.error(e) })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { server, port: server.address().port, sockets,
    close: () => { sockets.forEach(s => s.destroy()); server.close() } }
}

export async function desktop(width = 1280, height = 800, scale = 1, {reference, compare} = {}) {
  await fs.mkdir(evidence, { recursive: true })
  const profile = await fs.mkdtemp(path.join(evidence, 'temp-profile-'))
  return launchWindow(width,height,scale,reference,compare,profile)
}

async function launchWindow(width,height,scale,reference,compare,profile) {
  const temp = await listen()
  const port = temp.port
  temp.close()
  const extra = ['--remote-debugging-port=' + port, '--remote-debugging-address=127.0.0.1',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling', '--disable-features=CalculateNativeWinOcclusion']
  if (scale) extra.push('--force-device-scale-factor=' + scale)
  // Paint each full tile for pixel comparisons. Partial repaints can round
  // antialiased edges differently after unrelated controls change state.
  if (compare) extra.push('--disable-partial-raster', '--disable-gpu')
  const args = [String(width * scale), String(height * scale), profile, extra.join(' ')]
  if (reference) args.push(prototype)
  const app = spawn(executable, args, {
    windowsHide: true, stdio: [reference ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  })
  const log = []
  app.stdout.on('data', d => { log.push(d.toString()); if (process.env.TRACE_UI) console.log(d.toString()) })
  app.stderr.on('data', d => log.push(d.toString()))
  const exit = once(app, 'exit')
  const address = 'http://127.0.0.1:' + port
  const errors = []
  let browser
  let page
  async function close(check = true, preserve = false) {
    if (reference && app.stdin.writable) app.stdin.end('close\n')
    else if (page && !page.isClosed()) {
      await page.locator('.exit').evaluate(el => el.click(), undefined, { timeout: 1500 }).catch(() => {})
    }
    // WebView2 may take several seconds to release its profile after a long
    // screenshot run. A forced termination must still fail the verification.
    const code = await Promise.race([exit, delay(10000, null, { ref: false })])
    if (!code) app.kill()
    await browser?.close().catch(() => {})
    // Only the empty profile created for this individual verification run is disposable.
    if (!preserve && path.dirname(profile) === evidence && path.basename(profile).startsWith('temp-profile-'))
      await fs.rm(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 }).catch(e => console.warn(e.message))
    if (check) {
      assert.ok(code, 'FrameBack did not exit within 10 seconds\n' + log.join('\n'))
      assert.equal(code[0], 0, log.join('\n'))
      assert.deepEqual(errors, [])
    }
  }
  try {
    const end = Date.now() + 30000
    while (Date.now() < end && app.exitCode === null) {
      const online = await fetch(address + '/json/version', { signal: AbortSignal.timeout(500) }).catch(() => null)
      if (online?.ok) break
      await delay(100)
    }
    if (app.exitCode !== null) throw Error('Desktop exited during startup')
    browser = await chromium.connectOverCDP(address, { timeout: 8000, noDefaults: true })
    const context = browser.contexts()[0]
    page = context.pages()[0] ?? await context.waitForEvent('page', { timeout: 6000 })
    const cdp = await context.newCDPSession(page)
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    page.setDefaultTimeout(5000)
    page.on('pageerror', e => errors.push(String(e)))
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
    await page.waitForURL(reference ? /^file:.*\/FrameBack-Graphite\.html$/ : 'https://frameback.local/index.html', { timeout: 8000 })
    await page.waitForSelector('#startPage [data-launch=TCP]', { timeout: 6000, state:'attached' })
    const restart = async () => {
      await close(true,true)
      return launchWindow(width,height,scale,reference,compare,profile)
    }
    return { app, page, context, close, restart, errors, log }
  } catch (error) {
    console.error('Startup', log, errors, await page?.locator('body').innerText({ timeout: 500 }).catch(() => ''))
    await close(false)
    throw error
  }
}

export async function settle(page) {
  await page.evaluate(async () => {
    await document.fonts.ready
    await Promise.all([...document.images].map(i => i.decode()))
    await new Promise(requestAnimationFrame)
    await Promise.allSettled(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished))
    await new Promise(requestAnimationFrame)
  })
}

export async function create(page, protocol = 'TCP', port = 502, ip = '127.0.0.1') {
  const previous = await page.locator('.session').count()
  await page.click('#add')
  await page.click('[data-protocol=' + protocol + ']')
  if (protocol === 'TCP') {
    await page.fill('#new-ip', ip)
    await page.fill('#new-port', String(port))
  }
  await page.click('#confirm')
  await page.waitForFunction(n => document.querySelectorAll('.session').length === n, previous + 1)
  await page.waitForSelector('#connect')
}

export async function capture(page, name) {
  await page.mouse.move(4, 4)
  await settle(page)
  return page.screenshot({ path: path.join(evidence, name + '.png') })
}

// Apply approved layout changes to the historical Graphite preview only.
export async function compactReference(page) {
  await page.addStyleTag({content:`
    @media(min-width:641px){
      body{grid-template-rows:44px minmax(0,1fr)}
      aside{margin-top:-36px}
      aside,.compact aside{padding-top:44px}
    }
    #resetCols,#streamTools #resultFilter,#streamTools #direction{display:none!important}
    #head .functionFilter select{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer}
    #sim{width:80px}
    #toggleLibrary{margin-left:auto;flex:none}
    #toggleLibrary svg{scale:-1 1}
    body:has(#logPanel[hidden]) #toggleLibrary{display:none}
    body:has(#logPanel:not([hidden])) #sim{margin-left:0}
  `})
  await page.addStyleTag({ path: path.join(root, 'web/src/session-actions.css') })
  await page.addStyleTag({ path: path.join(root, 'web/src/connection.css') })
  await page.evaluate(() => {
    // Graphite redraws its navigation and its connection fields independently.
    const card = document.querySelector('#linkCard')
    card.popover = 'auto'
    let action
    function placeConnection() {
      const button = card.querySelector('#connect')
      if (button) {
        action?.remove()
        action = button
        button.remove()
        card.querySelector('#editLink')?.remove()
        if (s.editLink) {
          const bar = card.querySelector('.bar')
          bar.innerHTML = '<strong>Modbus ' + s.mode + '</strong><span class="linked">已连接</span><time id="elapsed" class="mono"></time>'
          duration()
          const actions = document.createElement('div')
          actions.className = 'linkActions'
          actions.innerHTML = '<button class="lite">取消</button>'
          actions.append(card.querySelector('#applyLink'))
          card.append(actions)
        }
      }
      Array.from(topTabs.children).forEach((group, i) => {
        const tab = group.firstElementChild, item = openTabs[i]
        if (isStart(item) || isShell(item)) return
        tab.dataset.link = item.online ? 'online' : 'offline'
        if (item !== s) return
        if (!tab.id) {
          tab.id = 'editLink'
          tab.insertAdjacentHTML('beforeend',icon('down'))
          tab.onclick = null
          tab.setAttribute('popovertarget','linkCard')
        }
        tab.setAttribute('aria-expanded',String(!!s.editLink))
        if (action) group.querySelector('.tabClose').before(action)
      })
      revealTab()
    }
    card.onbeforetoggle = event => {
      s.editLink = event.newState === 'open' ? {...s} : null
      link()
    }
    const observer = new MutationObserver(placeConnection)
    observer.observe(topTabs,{childList:true})
    observer.observe(card,{childList:true})
    placeConnection()
  })
  await page.addStyleTag({ path: path.join(root, 'web/src/message-tools.css') })
  await page.evaluate(() => {
    // Feed the original Graphite column calculation the whole pixels that fit
    // inside its scrollport. The production WebView keeps native measurements.
    const records = document.querySelector('#records')
    Object.defineProperty(document.querySelector('#grid'), 'clientWidth', {
      get: () => Math.floor(records.getBoundingClientRect().width)
    })

    // The reference rebuilds the mode buttons whenever the editor changes.
    const request = document.querySelector('#request')
    const rawFirst = () => {
      const raw = request.querySelector('[data-mode="2"]')
      if (raw?.previousElementSibling) raw.parentElement.prepend(raw)
    }
    new MutationObserver(rawFirst).observe(request, { childList:true })
    rawFirst()

    const totals = document.querySelector('#metrics')
    const tools = document.querySelector('#streamTools')
    const drawer = document.createElement('div')
    drawer.id = 'metricsDrawer'
    drawer.innerHTML = '<button id="toggleMetrics" aria-expanded="false">' + icon('down') +
      '</button><div class="metricsClip" inert></div>'
    document.querySelector('#grid').after(drawer)
    drawer.lastElementChild.append(totals)
    drawer.append(document.querySelector('#jump'))
    const toggle = drawer.querySelector('button')
    toggle.onclick = () => {
      const open = drawer.classList.toggle('open')
      drawer.querySelector('.metricsClip').inert = !open
      toggle.setAttribute('aria-expanded',String(open))
    }
    // Graphite redraws the title and last result together with the counters.
    const moveTitle = () => {
      const title = totals.querySelector('h2')
      if (!title) return
      tools.querySelector('h2')?.remove()
      tools.prepend(title)
    }
    new MutationObserver(moveTitle).observe(totals, {childList:true})
    moveTitle()

    // The historical preview rebuilds the header every time it filters.
    const head = document.querySelector('#head')
    const original = document.querySelector('#resultFilter')
    const result = document.createElement('label')
    result.className = 'functionFilter'
    result.innerHTML = '<b></b>' + icon('filter')
    const select = original.cloneNode(true)
    select.removeAttribute('id')
    select.add(new Option('接收','接收'))
    result.append(select)
    select.onchange = () => {
      original.value = select.value
      original.dispatchEvent(new Event('change'))
    }
    original.add(new Option('接收','接收'))
    const placeResult = () => {
      const cell = head.querySelector('.th:nth-child(5)')
      if (!cell) return
      select.value = original.value
      result.querySelector('b').textContent = original.value || '结果'
      cell.firstChild.replaceWith(result)
    }
    new MutationObserver(placeResult).observe(head,{childList:true})
    placeResult()

    const library = document.createElement('button')
    library.id = 'toggleLibrary'
    library.className = 'icon'
    library.innerHTML = icon('unfold')
    document.querySelector('#sim').before(library)
    const side = document.querySelector('#rail .side')
    const heading = side.querySelector('span')
    const label = document.createElement('button')
    label.id = 'toggleSessions'
    label.className = 'sideGroupToggle'
    label.setAttribute('aria-label', '会话')
    label.setAttribute('aria-controls', 'tabs')
    label.setAttribute('aria-expanded', 'true')
    label.append(heading)
    label.insertAdjacentHTML('beforeend', icon('next'))
    side.prepend(label)

    const tabs = document.querySelector('#tabs')
    const body = document.createElement('div')
    body.className = 'sideGroupBody'
    const clip = document.createElement('div')
    clip.className = 'sideGroupClip'
    tabs.before(body)
    body.append(clip)
    clip.append(tabs)
    label.addEventListener('click', () => {
      body.inert = !body.inert
      label.setAttribute('aria-expanded', String(!body.inert))
    })
  })
}
