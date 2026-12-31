<script setup lang="ts">
import { computed, h, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { activeChecksum, activeForm, canSend, checksumOptions, functions, isServer, sendTip, type ChecksumMode, type Session, type Controller, type FrameFields } from './model'
import { decodeFormat, encodeFormat, formatHexAs, isFormatEmpty, nextFormat, type ConversionFormat } from './conversion'
import { focusId, hideHint } from './ui'
import PanelGrip from './PanelGrip.vue'
import Icon from './Icon.vue'
import TimerDialog from './TimerDialog.vue'
import { locked, running, stopSeries } from './series'

const props = defineProps<{ s: Session, controller: Controller }>()
const s = props.s // parent keys each panel by session id
const text = ref<HTMLTextAreaElement>()
const crcPicker = ref<HTMLElement>()
const tool = ref<'timer'>()
const notice = ref('')
const undo = ref<() => void>()
const reuseFlash = ref(false)
const pending = computed(() => locked(s))
const scheduled = computed(() => running(s))
const timerTip = computed(() => scheduled.value ? '停止定时发送' : '定时发送')
let feedback: ReturnType<typeof setTimeout> | undefined

function hideNotice() {
  clearTimeout(feedback)
  notice.value = ''
  undo.value = undefined
}
function notify(message: string, restore?: () => void) {
  hideNotice()
  notice.value = message
  undo.value = restore
  feedback = setTimeout(hideNotice, restore ? 5000 : 2400)
}
async function reuse(hex: string) {
  if (pending.value) { notify('发送中'); return }
  saveSelection()
  const previous = { raw: s.raw, sendFormat: s.sendFormat, assisted: s.assisted, touched: s.touched, selection: { ...s.rawSelection } }
  const filled = formatHexAs(hex, s.sendFormat)
  s.raw = filled
  s.touched = true
  s.assisted = false
  reuseFlash.value = false
  void props.controller.validateDraft(s)
  notify('已填入原始报文', () => {
    hideNotice()
    if (pending.value || s.raw !== filled || s.assisted) return
    s.raw = previous.raw
    s.sendFormat = previous.sendFormat
    s.touched = previous.touched
    s.assisted = previous.assisted
    s.rawSelection = previous.selection
    reuseFlash.value = false
    void props.controller.validateDraft(s)
    void nextTick(restoreSelection)
  })
  await nextTick()
  if (!text.value || s.raw !== filled || s.assisted) return
  text.value.focus({ preventScroll: true })
  text.value.setSelectionRange(filled.length, filled.length)
  // Restart the brief highlight even on two quick successive double clicks.
  void text.value.offsetWidth
  reuseFlash.value = true
}
function openTimer() {
  hideNotice()
  hideHint()
  if (scheduled.value) { stopSeries(s); return }
  tool.value = 'timer'
}
function cycleSendFormat() {
  if (pending.value || s.assisted) return
  hideNotice()
  hideHint()
  const current = s.sendFormat
  const next = nextFormat(current)
  if (!isFormatEmpty(current, s.raw)) {
    try { s.raw = encodeFormat(decodeFormat(current, s.raw), next) }
    catch { /* Keep unparsed text as-is when switching format. */ }
  }
  s.sendFormat = next
  void props.controller.validateDraft(s)
  void nextTick(() => focusId('raw'))
}
const checksum = computed(() => activeChecksum(s))
const checksumOption = computed(() => checksumOptions.find(o => o.id === checksum.value) ?? checksumOptions[0])
const lastChecksumOption = computed(() => checksumOptions.find(o => o.id === s.lastChecksum) ?? checksumOptions[1])
const checksumLabel = computed(() => checksum.value === 'none' ? lastChecksumOption.value.short : checksumOption.value.short)
const checksumTip = computed(() => {
  const opt = checksum.value === 'none' ? lastChecksumOption.value : checksumOption.value
  return opt.id === 'crc' ? '发送时追加 CRC-16/MODBUS' : `发送时追加 ${opt.label}`
})
function selectChecksum(mode: ChecksumMode) {
  crcPicker.value?.hidePopover()
  if (pending.value || s.assisted) return
  hideHint()
  s.checksum = mode
  s.autoCRC = mode !== 'none'
  if (mode !== 'none') s.lastChecksum = mode
  void props.controller.validateDraft(s)
}
function toggleCrc() {
  if (pending.value || s.assisted) return
  hideHint()
  selectChecksum(checksum.value === 'none' ? s.lastChecksum : 'none')
}
defineExpose({ reuse, notify, hideNotice })
onBeforeUnmount(hideNotice)

const form = computed(() => activeForm(s))
const id = computed(() => s.assisted ? 'frame' : 'raw')
const write = computed(() => s.assisted && s.write)
const count = computed(() => {
  if (!s.preview) return !s.assisted && isFormatEmpty(s.sendFormat, s.raw) ? '0 字节' : ''
  const opt = checksumOption.value
  if (s.assisted || opt.id === 'none') return s.preview.length + ' 字节'
  const chars = opt.bytes * 3 - 1
  const tag = opt.id === 'crc' ? 'CRC' : opt.label
  return `${s.preview.length} 字节　${tag} ${s.preview.hex.slice(-chars)}`
})
const rawPlaceholder: Record<ConversionFormat, string> = {
  HEX: '输入十六进制报文',
  ASCII: '输入 ASCII 报文',
  '二进制': '输入二进制报文',
  '十进制': '输入十进制报文',
}
type Key = Exclude<keyof FrameFields, 'tid'>
type Field = [Key, string, number, [string, string][]?]
const fields = computed<Field[]>(() => {
  const codes: [string, string][] = []
  functions.forEach((title, index) => {
    if ((index >= 4) === s.write) codes.push([String(index + 1), '0' + (index + 1) + ' ' + title])
  })
  return [
    s.protocol === 'TCP' ? ['unit', '单元标识', 80] : ['station', '站号', 70],
    ['fn', '功能码', 166, codes],
    ['addr', s.write ? '地址' : '起始地址', 152],
    !s.write ? ['qty', '数量', 104] : form.value.fn === '5'
      ? ['coil', '线圈状态', 104, [['', '请选择'], ['1', '开'], ['0', '关']]]
      : ['value', '寄存器值', 104],
  ]
})
function saveSelection() {
  const el = text.value
  if (!el) return
  const pos = s.rawSelection
  pos.start = el.selectionStart
  pos.end = el.selectionEnd
  pos.scroll = el.scrollTop
}
function restoreSelection() {
  const el = text.value
  if (!el) return
  const pos = s.rawSelection
  el.setSelectionRange(pos.start, pos.end)
  el.scrollTop = pos.scroll
}
onMounted(restoreSelection)
onBeforeUnmount(saveSelection)
const modes = [
  { id: 2, name: '原始十六进制' },
  { id: 0, name: '读取' },
  { id: 1, name: '写入' },
]
const mode = computed(() => !s.assisted ? 2 : s.write ? 1 : 0)
const changed = ref<number[]>([])
// Keep unchanged byte runs in one text node so the font shapes them as in the reference.
const Preview = () => {
  const nodes: (string | ReturnType<typeof h>)[] = []
  let text = ''
  s.frame.split(' ').forEach((byte,i)=>{
    if (i) text += ' '
    if (changed.value.includes(i)) {
      if (text) nodes.push(text)
      nodes.push(h('mark',byte))
      text = ''
    } else text += byte
  })
  if (text) nodes.push(text)
  return h('code', { id:'preview' },nodes)
}
let previous: string[] = []
let field: Key | undefined
watch(() => s.frame, hex => {
  if (!hex) return
  const offsets = {unit:[0],station:[0],fn:[1],qty:[4,5],value:[4,5],coil:[4,5],addr:[2,3]}
  const bytes = hex.split(' '), tcp = s.protocol === 'TCP'
  changed.value = bytes.flatMap((byte, i) =>
    (field && offsets[field].includes(i - (tcp ? 6 : 0))) ||
      ((!tcp || i >= 2) && previous[i] && previous[i] !== byte) ? [i] : [])
  previous = bytes
  field = undefined
})
function stepMode(index: number, direction: number) {
  const next = (index + direction + modes.length) % modes.length
  return editor(modes[next].id)
}
async function editor(id: number) {
  if (pending.value) return
  hideNotice()
  saveSelection()
  previous = []
  field = undefined
  changed.value = []
  s.assisted = id !== 2
  if (s.assisted) s.write = id === 1
  s.editingHex = false
  void props.controller.validateDraft(s)
  await nextTick()
  restoreSelection()
  focusId(s.assisted ? (s.protocol === 'TCP' ? 'unit' : 'station') : 'raw')
}
async function copyFrame() {
  try { await navigator.clipboard.writeText(s.frame); notify('已复制') }
  catch {
    const el = document.getElementById('preview')
    if (el) { getSelection()?.selectAllChildren(el); notify('请按 Ctrl+C 复制') }
  }
}
function shortcuts(e: KeyboardEvent) {
  if (!e.ctrlKey || document.querySelector('dialog[open]')) return
  const target = e.target as Element
  if (e.key.toLowerCase() === 'f') {
    e.preventDefault()
    const input = document.querySelector<HTMLInputElement>(target.closest('#library') ? '#libraryQuery' : '#findPacket')
    input?.focus(); input?.select()
  } else if (e.key === 'Enter' && !target.closest('#library,#toggleLibrary,#savePacket')) {
    e.preventDefault()
    if (!e.repeat && !target.closest('#sessionTabs,#linkCard,#settings,#streamTools,#metricsDrawer,#filterBox,#crcPicker')) send()
  }
}
onMounted(() => document.addEventListener('keydown', shortcuts))
onBeforeUnmount(() => document.removeEventListener('keydown', shortcuts))
function editField(key: Key, event: Event) {
  if (pending.value) return
  hideNotice()
  field = key
  form.value[key] = (event.target as HTMLInputElement).value
  s.editingHex = false
  void props.controller.validateDraft(s)
}
function editText(event: Event) {
  if (pending.value) return
  hideNotice()
  const value = (event.target as HTMLTextAreaElement).value
  if (s.assisted) { s.frame = value; s.editingHex = true }
  else { s.raw = value; s.touched = true }
  void props.controller.validateDraft(s)
}
function send() {
  hideHint()
  if (pending.value) return
  hideNotice()
  if (!s.assisted && isFormatEmpty(s.sendFormat, s.raw) && s.generation) {
    s.touched = true
    void props.controller.validateDraft(s)
    focusId('raw')
    return
  }
  if (canSend(s)) void props.controller.send(s)
}

</script>

<template>
  <section id="request" :style="{ '--raw-height': s.height + 'px' }">
    <PanelGrip id="grip" v-model="s.height" aria-label="调整输入区高度" :aria-controls="id"
      :min="56" :max="360" :initial="64" reverse />
    <div class="bar">
      <div class="segment">
        <button v-for="({ id, name }, i) in modes" :key="id" :data-mode="id"
          :aria-pressed="mode === id" :class="{chosen: mode === id}" :disabled="pending" @click="editor(id)"
          @keydown.left.prevent="stepMode(i,-1)" @keydown.right.prevent="stepMode(i,1)">{{ name }}</button>
      </div>
      <div class="tools">
        <select v-if="isServer(s) && s.generation" id="peerTarget" v-model="s.targetPeer"
          :disabled="pending || !s.peers.length" aria-label="发送目标客户端" data-tip="选择发送目标客户端">
          <option v-if="!s.peers.length" value="">等待客户端连接</option>
          <option v-else-if="!s.targetPeer" value="" disabled>请选择客户端</option>
          <option v-for="peer in s.peers" :key="peer.id" :value="peer.id">{{ peer.address }}</option>
          <option v-if="s.peers.length > 1 || s.targetPeer === 'all'" value="all">全部客户端（{{ s.peers.length }}）</option>
        </select>
        <button v-if="!s.assisted" id="convert" class="lite" :disabled="pending"
          :aria-label="'发送格式：' + s.sendFormat + '，切换为 ' + nextFormat(s.sendFormat)"
          :data-tip="'切换为 ' + nextFormat(s.sendFormat)" @click="cycleSendFormat">
          <Icon name="swap" />{{ s.sendFormat }}
        </button>
        <div v-if="!s.assisted" class="crcGroup" :class="{ active: checksum !== 'none' }">
          <button id="crc" class="lite" :aria-pressed="checksum !== 'none'" :disabled="pending"
            :aria-label="checksumTip" :data-tip="checksumTip" @click="toggleCrc">
            <Icon name="check" /><span class="toolLabel">{{ checksumLabel }}</span>
          </button>
          <button id="crcMenu" class="lite crcDrop" type="button" :disabled="pending"
            popovertarget="crcPicker" aria-haspopup="menu" aria-label="选择校验算法" data-tip="选择校验算法">
            <Icon name="down" />
          </button>
        </div>
        <button id="timer" class="lite" :class="{ dangerBtn: scheduled }" :aria-label="timerTip" :data-tip="timerTip"
          @click="openTimer">
          <Icon :name="scheduled ? 'stop' : 'timer'" /><template v-if="scheduled">停止</template><span v-else class="toolLabel">定时发送</span>
        </button>
      </div>
    </div>
    <div class="editorBody">
      <div class="sendLine" :class="{ reused: reuseFlash }" @animationend.self="reuseFlash = false">
      <label v-if="!s.assisted" class="rawField">报文<textarea ref="text" id="raw" class="mono" spellcheck="false"
        :aria-label="s.sendFormat === 'HEX' ? '原始十六进制' : s.sendFormat + ' 报文'"
        aria-describedby="reqError" :aria-invalid="s.invalid === id || undefined" :placeholder="rawPlaceholder[s.sendFormat]"
        :disabled="pending" :value="s.raw" @input="editText" @blur="saveSelection" /></label>
      <div v-else id="parameters" class="fields">
        <label v-for="[key, title, width, list] in fields" :key="key" :style="{ '--w': width + 'px' }">{{ title }}
          <select v-if="list" :id="key" :disabled="pending" :value="form[key]"
            :aria-invalid="s.invalid === key || undefined" @change="editField(key, $event)">
            <option v-for="[v, label] in list" :key="v" :value="v">{{ label }}</option>
          </select>
          <input v-else :id="key" autocomplete="off" :disabled="pending" :value="form[key]"
            :aria-invalid="s.invalid === key || undefined" @input="editField(key, $event)">
        </label>
      </div>
      <button id="send" aria-label="发送" aria-keyshortcuts="Control+Enter" :data-tip="sendTip(s)" class="primary action" :class="{ write }"
          :disabled="scheduled" :aria-disabled="!canSend(s) || undefined" @click="send">
          <template v-if="s.busy"><Icon name="clock" />等待回复</template>
          <template v-else><Icon name="send" />发送<kbd>Ctrl+Enter</kbd></template>
        </button>
      </div>
      <div class="previewLine"><span>HEX</span>
        <template v-if="s.assisted">
          <input hidden readonly id="frame" :value="s.frame">
          <Preview />
          <button class="lite" id="copyFrame" :disabled="!s.frame" @click="copyFrame">复制</button>
        </template>
        <code v-else-if="s.sendFormat !== 'HEX' && s.preview?.hex" id="rawHexPreview">{{ s.preview.hex }}</code>
        <span id="summary">{{ count }}</span>
        <span class="bad" id="reqError" role="alert" :hidden="!s.error || s.invalid==='coil' || (!s.assisted && isFormatEmpty(s.sendFormat, s.raw))">{{ s.error }}</span>
      </div>
    </div>
  </section>
  <Teleport to="body">
    <div id="notice" role="status" :hidden="!notice">{{ notice }}<button v-if="undo" @click="undo()">撤销</button></div>
    <div ref="crcPicker" id="crcPicker" popover="auto" role="menu" aria-label="校验算法">
      <button v-for="item in checksumOptions" :key="item.id" type="button" role="menuitemradio"
        :aria-checked="checksum === item.id" :class="{ chosen: checksum === item.id }"
        :data-checksum="item.id" @click="selectChecksum(item.id)">
        <span>{{ item.label }}</span><small>{{ item.desc }}</small>
      </button>
    </div>
    <TimerDialog v-if="tool === 'timer'" :s="s" :controller="controller" @close="tool = undefined" />
  </Teleport>
</template>
