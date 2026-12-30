<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref } from 'vue'
import lockup from '../../assets/FrameBack-lockup.svg'
import { sameProfile, historyDetail, historyName, historyTime, type SavedSession } from './history'
import { connectBridge } from './bridge'
import { Controller, compactName, describe, endpoint, newSession, type Session } from './model'
import { glyph, home, isDevice, modes, tabName, tabStatus, Workspace, type Tab, type WorkSession } from './workspace'
import { stopSeries, seriesText, running } from './series'
import { monitorText, newVariable, stopMonitor } from './monitor'
import { newTerminal, receiveTerminal } from './terminal'
import { exportConfig, importConfig, isDevicePreset, library, removePreset, saveSessionPreset, type SessionPreset } from './library'
import { flash, focusId, hideHint, motion, moves, preference, remember } from './ui'
import Icon from './Icon.vue'
import ConnectionCard from './ConnectionCard.vue'
import MessageLog from './MessageLog.vue'
import NewSession from './NewSession.vue'
import RequestPanel from './RequestPanel.vue'
import TerminalPanel from './TerminalPanel.vue'
import NameDialog from './NameDialog.vue'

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
const nameDialog = ref<{ title: string, label: string, value: string, confirm?: string, save: (value: string) => void | Promise<void> }>()
const configInput = ref<HTMLInputElement>()
const toast = ref('')
let toastTimer: ReturnType<typeof setTimeout> | undefined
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
  menu.value = { target, x: Math.max(4, Math.min(e.clientX || r.left, innerWidth - 184)),
    y: Math.max(4, Math.min(e.clientY || r.bottom, innerHeight - 172)) }
  nextTick(() => focusId('renameSession'))
}
function activityText(s: Session) {
  if (running(s)) return seriesText(s)
  if (s.monitor.running) return monitorText(s)
  return seriesText(s) || monitorText(s)
}
function toastMessage(message: string) {
  clearTimeout(toastTimer)
  toast.value = message
  toastTimer = setTimeout(() => toast.value = '', 2800)
}
function newId() {
  return crypto.randomUUID?.() ?? 's' + Date.now().toString(36) + Math.random().toString(36).slice(2)
}
function askName(title: string, label: string, value: string, save: (value: string) => void | Promise<void>, confirm = '保存') {
  menu.value = undefined
  nameDialog.value = { title, label, value, save, confirm }
}
async function saveName(value: string) {
  const action = nameDialog.value?.save
  nameDialog.value = undefined
  if (action) await action(value)
}
function sessionLabel(target: WorkSession) {
  return isDevice(target) ? target.name || endpoint(target) : target.title
}
function renameSession(target: WorkSession) {
  askName('重命名会话', '会话名称', sessionLabel(target), name => {
    if (isDevice(target)) target.name = name
    else target.title = name
    toastMessage('已重命名会话')
  })
}
function saveCommonSession(target: WorkSession) {
  askName('保存常用会话', '会话名称', sessionLabel(target), name => {
    if (isDevice(target)) saveSessionPreset({ name, mode: target.protocol, params: { ...target.params } })
    else saveSessionPreset({ name, mode: target.protocol, cwd: target.cwd })
    toastMessage('已保存常用会话')
  })
}
async function duplicateSession(target: WorkSession) {
  menu.value = undefined
  if (!controller || target.closed) return
  try {
    const id = newId()
    if (isDevice(target)) {
      await controller.call('create', id, { protocol: target.protocol })
      const copy = newSession(id, target.protocol, { ...target.params })
      copy.name = sessionLabel(target) + ' 副本'
      copy.raw = target.raw
      copy.assisted = target.assisted
      copy.frame = target.frame
      copy.touched = target.touched
      copy.autoCRC = target.autoCRC
      copy.write = target.write
      copy.reading = { ...target.reading }
      copy.writing = { ...target.writing }
      copy.monitor.interval = target.monitor.interval
      copy.monitor.rows = target.monitor.rows.map(row => Object.assign(newVariable(), {
        enabled: row.enabled, name: row.name, target: row.target, fn: row.fn, addr: row.addr,
        type: row.type, order: row.order, scale: row.scale, unit: row.unit
      }))
      open(copy, 'created')
      void controller.validateDraft(copy)
    } else {
      const path = await controller.call<string>('create', id, { protocol: target.protocol, text: target.cwd })
      const copy = newTerminal(id, target.protocol, path, 1)
      copy.title = target.title + ' 副本'
      open(copy, 'created')
    }
    toastMessage('已复制会话')
  } catch (e) { toastMessage(describe(e)) }
}
function presetDetail(preset: SessionPreset) {
  if (!isDevicePreset(preset)) return preset.cwd
  return preset.mode === 'TCP' ? preset.params.ip + ':' + preset.params.port : preset.params.serial
}
function sameConnection(s: WorkSession, preset: SessionPreset) {
  if (!isDevicePreset(preset)) return !isDevice(s) && s.protocol === preset.mode && s.cwd === preset.cwd
  return isDevice(s) && s.protocol === preset.mode &&
    (Object.keys(s.params) as (keyof typeof s.params)[]).every(key => s.params[key] === preset.params[key])
}
async function openPreset(preset: SessionPreset) {
  if (!controller) return
  const match = workspace.sessions.find(s => !s.closed && !('exited' in s && s.exited) && sameConnection(s, preset))
  if (match) { open(match); return }
  try {
    const id = newId()
    if (isDevicePreset(preset)) {
      await controller.call('create', id, { protocol: preset.mode })
      const session = newSession(id, preset.mode, { ...preset.params })
      session.name = preset.name
      open(session, 'created')
    } else {
      const path = await controller.call<string>('create', id, { protocol: preset.mode, text: preset.cwd })
      const session = newTerminal(id, preset.mode, path, 1)
      session.title = preset.name
      open(session, 'created')
    }
  } catch (e) { toastMessage(describe(e)) }
}
function exportConfiguration() {
  const blob = new Blob([exportConfig()], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 'FrameBack配置-' + Date.now() + '.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  toastMessage('已导出配置')
}
async function importConfiguration(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  try {
    const counts = importConfig(await file.text())
    toastMessage(`已导入配置：会话 ${counts.sessions}，报文 ${counts.messages}，变量表 ${counts.monitors}`)
  } catch (e) { toastMessage(e instanceof Error ? e.message : String(e)) }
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
      <div class="configActions">
        <button type="button" class="lite" id="exportConfig" @click="exportConfiguration"><Icon name="download" />导出配置</button>
        <button type="button" class="lite" id="importConfig" @click="configInput?.click()"><Icon name="upload" />导入配置</button>
        <input ref="configInput" type="file" accept=".json,application/json" hidden @change="importConfiguration">
      </div>
    </div>
  </aside>
  <div v-if="menu" id="context" role="menu" :style="{ left: menu.x + 'px', top: menu.y + 'px' }">
    <button id="renameSession" role="menuitem" @click="renameSession(menu.target)"><Icon name="write" />重命名</button>
    <button id="duplicateSession" role="menuitem" @click="duplicateSession(menu.target)"><Icon name="copy" />复制会话</button>
    <button id="saveCommonSession" role="menuitem" @click="saveCommonSession(menu.target)"><Icon name="save" />保存常用会话</button>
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
      <template v-if="library.sessions.length">
        <h2>常用会话</h2>
        <div class="recent savedSessions">
          <div v-for="preset in library.sessions" :key="preset.id" class="recentRow">
            <button type="button" class="recentOpen" :title="preset.name + '　' + presetDetail(preset)" @click="openPreset(preset)">
              <Icon :name="glyph[preset.mode]" /><span>{{ preset.name }}</span><small>{{ presetDetail(preset) }}</small><Icon name="next" />
            </button>
            <button type="button" class="icon removePreset" :aria-label="'删除 ' + preset.name" :data-tip="'删除 ' + preset.name" @click="removePreset('sessions', preset.id)"><Icon name="trash" /></button>
          </div>
        </div>
      </template>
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
  <NameDialog v-if="nameDialog" :title="nameDialog.title" :label="nameDialog.label" :value="nameDialog.value"
    :confirm="nameDialog.confirm" @save="saveName" @close="nameDialog = undefined" />
  <div id="appNotice" role="status" :hidden="!toast">{{ toast }}</div>
</template>
