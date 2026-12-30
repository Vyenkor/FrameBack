<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref } from 'vue'
import lockup from '../../assets/FrameBack-lockup.svg'
import { sameProfile, historyDetail, historyName, historyTime, type SavedSession } from './history'
import { connectBridge } from './bridge'
import { Controller, compactName, describe, type Session } from './model'
import { glyph, home, isDevice, modes, tabName, tabStatus, Workspace, type Tab, type WorkSession } from './workspace'
import { stopSeries, seriesText, running } from './series'
import { monitorText, stopMonitor } from './monitor'
import { receiveTerminal } from './terminal'
import { flash, focusId, hideHint, motion, moves, preference, remember } from './ui'
import Icon from './Icon.vue'
import ConnectionCard from './ConnectionCard.vue'
import MessageLog from './MessageLog.vue'
import NewSession from './NewSession.vue'
import RequestPanel from './RequestPanel.vue'
import TerminalPanel from './TerminalPanel.vue'

const workspace = reactive(new Workspace())
const current = computed(() => workspace.active)
const device = computed(() => isDevice(current.value) ? current.value : undefined)
const shell = computed(() => current.value.protocol !== 'home' && !isDevice(current.value) ? current.value : undefined)
const panel = ref<HTMLElement>()
const request = ref<InstanceType<typeof RequestPanel>>()
const topTabs = ref<HTMLElement>()
const setup = ref<InstanceType<typeof NewSession>>()
const maximized = ref(false)
const compact = ref(preference('sidebar') === 'compact')
const toggleName = computed(() => compact.value ? '展开侧边栏' : '折叠侧边栏')
const sizeName = computed(() => maximized.value ? '还原' : '最大化')
const options = ref(false)
const ports = ref<string[]>([])
const menu = ref<{ target: WorkSession, x: number, y: number }>()
const error = ref('')
const native = window.chrome?.webview
const controller = native ? new Controller(connectBridge(native, notice => {
  if (notice.type === 'window') { maximized.value = notice.maximized; return }
  const s = workspace.sessions.find(item => item.id === notice.session)
  if (!s) return
  if (notice.type === 'terminal') {
    if (!isDevice(s)) receiveTerminal(s, notice.data)
  } else if (isDevice(s)) controller?.receive(s, notice.generation, notice.data)
})) : null
if (!controller) error.value = '请从 FrameBack 桌面应用打开'
document.body.classList.toggle('compact', compact.value)

function toggle() {
  hideHint()
  options.value = false
  compact.value = !compact.value
  document.body.classList.toggle('expanding', moves.value && !compact.value && innerWidth > 640)
  document.body.classList.toggle('compact', compact.value)
  remember('sidebar', compact.value ? 'compact' : 'full')
  void nextTick(reveal)
}
async function refresh() {
  if (controller) ports.value = await controller.call<string[]>('ports')
  return ports.value
}
async function refreshCurrent() {
  const s = device.value
  try { await refresh() }
  catch (e) { if (s && !s.closed && !s.generation) s.linkError = describe(e) }
}
function reveal() {
  const tab = topTabs.value?.querySelector<HTMLElement>('[aria-selected="true"]')
  if (!tab || !topTabs.value) return
  const el = tab.parentElement!.getBoundingClientRect()
  const box = topTabs.value.getBoundingClientRect()
  if (el.left < box.left) topTabs.value.scrollLeft += el.left - box.left
  else if (el.right > box.right) topTabs.value.scrollLeft += el.right - box.right
  return tab
}
function saveView() {
  if (device.value) stopSeries(device.value)
  if (panel.value) current.value.panelScroll = panel.value.scrollTop
  hideHint()
  menu.value = undefined
}
async function display(focus: 'rail' | 'header' | 'created') {
  const tab = current.value
  await flash('.session.active')
  if (current.value.id !== tab.id) return
  if (panel.value) panel.value.scrollTop = tab.panelScroll
  const active = document.querySelector<HTMLButtonElement>('.session.active')
  active?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  const top = reveal()
  if (focus === 'created') focusId(isDevice(tab) ? 'connect' : 'command')
  else (focus === 'rail' ? active : top)?.focus({ preventScroll: true })
}
function open(tab: Tab, focus: 'rail' | 'header' | 'created' = 'header') {
  if (current.value.id === tab.id) {
    if (focus === 'header') reveal()?.focus({ preventScroll: true })
    return
  }
  saveView()
  workspace.open(tab)
  void display(focus)
}
async function reopen(saved: SavedSession) {
  const match = workspace.sessions.find(s => !s.closed && !('exited' in s && s.exited) && sameProfile(s,saved))
  if (match) open(match)
  else await setup.value?.restore(saved)
}
function closeTab(tab: Tab) {
  hideHint()
  const switched = tab.id === current.value.id
  if (switched) saveView()
  workspace.closeTab(tab.id)
  if (switched) void display('header')
  else void nextTick(() => reveal()?.focus({ preventScroll: true }))
}
function scrollTabs(e: WheelEvent) {
  const bar = topTabs.value!
  if (!e.deltaX && bar.scrollWidth > bar.clientWidth) {
    e.preventDefault()
    bar.scrollLeft += e.deltaY
  }
}
function headerKey(e: KeyboardEvent, tab: Tab) {
  const next = workspace.adjacent(e.key)
  if (next) { e.preventDefault(); open(next) }
  if (e.key === 'Delete') { e.preventDefault(); if (!e.repeat) closeTab(tab) }
}
function showMenu(e: MouseEvent, target: WorkSession) {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
  menu.value = { target, x: Math.max(4, Math.min(e.clientX || r.left, innerWidth - 144)),
    y: Math.max(4, Math.min(e.clientY || r.bottom, innerHeight - 60)) }
  nextTick(() => focusId('closeSession'))
}
function activityText(s: Session) {
  if (running(s)) return seriesText(s)
  if (s.monitor.running) return monitorText(s)
  return seriesText(s) || monitorText(s)
}

async function closeSession(target: WorkSession) {
  menu.value = undefined
  if (!controller || target.closed) return
  if (isDevice(target)) { stopSeries(target); stopMonitor(target) }
  target.closed = true
  try {
    await controller.call('closeSession', target.id)
    const switched = current.value.id === target.id
    if (switched) saveView()
    workspace.remove(target.id)
    if (switched) await display('header')
    else await nextTick(reveal)
  } catch (e) { target.linkError = describe(e); target.closed = false }
}
function tabKeys(event: KeyboardEvent, index: number) {
  const keys: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, ArrowLeft: -1, ArrowRight: 1 }
  const offset = keys[event.key]
  const list = workspace.sessions
  if (offset) {
    event.preventDefault()
    open(list[(index + offset + list.length) % list.length], 'rail')
  }
  if (event.key === 'Delete' && !event.repeat) void closeSession(list[index])
}
function closePopovers(event: Event) {
  const el = event.target as HTMLElement
  if (!el.closest('#settings,#options')) options.value = false
  if (!el.closest('#context')) menu.value = undefined
}
onMounted(() => {
  document.body.addEventListener('transitionend', e => {
    if (e.target === document.body && e.propertyName === 'grid-template-columns')
      document.body.classList.remove('expanding')
  })
  if (topTabs.value) new ResizeObserver(reveal).observe(topTabs.value)
  document.addEventListener('pointerdown', closePopovers)
  document.addEventListener('focusin', closePopovers)
  document.addEventListener('keydown', e => {
    if (e.ctrlKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'a') {
      const target = e.target
      if (!(target instanceof HTMLElement) || target.matches('input,textarea') || target.isContentEditable) return
      e.preventDefault()
      const selection = window.getSelection()
      const selector = '#console,#preview,#matrix,.wire code,.regCard,.bad,#monitorTable .value,#grid:not(.byRound) #records'
      const area = target.closest(selector) || selection?.anchorNode?.parentElement?.closest(selector)
      if (selection && area && !target.closest('button,select')) selection.selectAllChildren(area)
      return
    }
    if (document.querySelector('dialog[open]')) return
    if (e.key === 'Escape') {
      if (options.value) { options.value = false; focusId('options') }
      if (menu.value) {
        menu.value = undefined
        document.querySelector<HTMLButtonElement>('.session.active')?.focus()
      }
    }
    if (e.ctrlKey && !e.altKey && !e.shiftKey && ['w','t'].includes(e.key.toLowerCase())) {
      e.preventDefault()
      if (e.repeat) return
      if (e.key.toLowerCase() === 'w') closeTab(current.value)
      else open(home())
    }
  })
})
</script>

<template>
  <div class="brand">
    <span class="lockup"><img alt="FrameBack" width="119" height="28" :src="lockup"></span>
  </div>
  <div id="tip" role="tooltip" hidden />
  <header>
    <button class="icon" id="toggleRail" aria-controls="rail" :aria-expanded="!compact"
      :aria-label="toggleName" :data-tip="toggleName" @click="toggle">
      <Icon :name="compact ? 'unfold' : 'fold'" />
    </button>
    <div id="sessionTabs" ref="topTabs" role="tablist" aria-label="会话标签" @wheel="scrollTabs">
      <div class="tabGroup" v-for="tab in workspace.tabs" :key="tab.id" role="presentation">
        <button role="tab" :aria-selected="tab.id === current.id" :tabindex="tab.id === current.id ? 0 : -1"
          :title="tab.protocol === 'home' ? tabName(tab) : tab.protocol + '　' + tabName(tab)"
          @click="open(tab)" @keydown="headerKey($event, tab)">
          <Icon :name="glyph[tab.protocol]" /><span>{{ tabName(tab) }}</span>
        </button>
        <button class="tabClose" :aria-label="'关闭标签页 ' + tabName(tab)" :data-tip="'关闭标签页 ' + tabName(tab)"
          @click="closeTab(tab)"><Icon name="close" /></button>
      </div>
    </div>
    <button id="newTab" class="icon" aria-label="新建标签页" data-tip="新建标签页" @click="open(home())"><Icon name="plus" /></button>
    <div v-if="controller" class="windowButtons">
      <button aria-label="最小化" data-tip="最小化" @click="controller.call('minimize')">&#xE921;</button>
      <button :aria-label="sizeName" :data-tip="sizeName" @click="controller.call('maximize')">{{ maximized ? '\uE923' : '\uE922' }}</button>
      <button class="exit" aria-label="关闭窗口" data-tip="关闭窗口" @click="controller.call('close')">&#xE8BB;</button>
    </div>
  </header>
  <aside id="rail">
    <div class="bar side"><span>会话</span><button class="icon" id="add" aria-label="新建会话" data-tip="新建会话"
      :disabled="!controller" @click="setup?.show()"><Icon name="plus" /></button></div>
    <div id="tabs" role="tablist" aria-label="设备会话" aria-orientation="vertical">
      <button v-for="(s, i) in workspace.sessions" :key="s.id" role="tab" :aria-selected="current.id === s.id"
        :tabindex="current.id === s.id || (current.protocol === 'home' && !i) ? 0 : -1"
        class="session" :class="{ active: current.id === s.id }" :data-tab="i"
        :aria-label="[s.protocol, tabName(s), tabStatus(s)].join('，')" :data-tip="[s.protocol, tabName(s), tabStatus(s)].join('，')"
        aria-haspopup="menu" @click="open(s, 'rail')" @keydown="tabKeys($event, i)" @contextmenu.prevent="showMenu($event, s)">
        <Icon :name="glyph[s.protocol]" /><span>{{ compactName(tabName(s)) }}</span>
        <i class="dot" :class="{ online: isDevice(s) && s.generation }" :aria-label="tabStatus(s)" />
      </button>
    </div>
    <button class="icon" id="options" :aria-expanded="options" aria-controls="settings"
      aria-label="设置" data-tip="设置" @click="hideHint(); options = !options"><Icon name="options" /></button>
    <div class="settings" id="settings" :class="{ open: options }">
      <label>界面动效<select id="motion" v-model="motion">
        <option value="auto">跟随系统</option><option value="reduce">减少动效</option><option value="off">关闭动效</option>
      </select></label>
    </div>
  </aside>
  <div v-if="menu" id="context" role="menu" :style="{ left: menu.x + 'px', top: menu.y + 'px' }">
    <button id="closeSession" role="menuitem" @click="closeSession(menu.target)"><Icon name="close" />关闭会话</button>
  </div>
  <NewSession v-if="controller" ref="setup" :controller="controller" :sessions="workspace.sessions"
    :ports="ports" :refresh="refresh" @created="open($event, 'created')" />
  <main ref="panel" :key="current.id" :data-session="current.id">
    <div v-if="error" role="alert" class="bad">{{ error }}</div>
    <template v-else-if="device && controller">
      <ConnectionCard :s="device" :ports="ports" :controller="controller" @refresh="refreshCurrent" @connecting="workspace.history.record(device)" />
      <MessageLog :s="device" :timer-text="activityText(device)" :running="running(device) || device.monitor.running" :controller="controller"
        @reuse="request?.reuse($event)" @notice="(message, undo) => request?.notify(message, undo)" />
      <RequestPanel ref="request" :s="device" :controller="controller" />
    </template>
    <TerminalPanel v-else-if="shell && controller" :s="shell" :call="controller.call" />
    <div v-else id="startPage">
      <h1>新建会话</h1>
      <div class="launch">
        <button v-for="mode in modes" :key="mode" :data-launch="mode" @click="setup?.show(mode)">
          <Icon :name="glyph[mode]" />{{ mode }}
        </button>
      </div>
      <template v-if="workspace.history.rows.length">
        <h2>历史会话</h2>
        <div class="recent">
          <button v-for="(s, i) in workspace.history.rows" :key="i" :data-recent="i" @click="reopen(s)"
            :title="'cwd' in s ? s.cwd : historyName(s)">
            <Icon :name="glyph[s.mode]" /><span>{{ historyName(s) }}</span><small>{{ historyDetail(s) }}</small><time>{{ historyTime(s.opened) }}</time><Icon name="next" />
          </button>
        </div>
      </template>
    </div>
  </main>
</template>
