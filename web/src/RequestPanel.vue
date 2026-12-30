<script setup lang="ts">
import { computed, h, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { activeForm, canSend, functions, sendTip, type Session, type Controller, type FrameFields } from './model'
import { focusId, hideHint } from './ui'
import FoldButton from './FoldButton.vue'
import PanelGrip from './PanelGrip.vue'
import Icon from './Icon.vue'
import TimerDialog from './TimerDialog.vue'
import ConversionDialog from './ConversionDialog.vue'
import MessageLibraryDialog from './MessageLibraryDialog.vue'
import { locked, running, stopSeries } from './series'

const props = defineProps<{ s: Session, controller: Controller }>()
const s = props.s // parent keys each panel by session id
const text = ref<HTMLTextAreaElement>()
const tool = ref<'convert' | 'timer' | 'library'>()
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
  const previous = { raw: s.raw, assisted: s.assisted, touched: s.touched, selection: { ...s.rawSelection } }
  s.folded.request = false
  s.raw = hex
  s.touched = true
  s.assisted = false
  reuseFlash.value = false
  void props.controller.validateDraft(s)
  notify('已填入原始报文', () => {
    hideNotice()
    if (pending.value || s.raw !== hex || s.assisted) return
    s.raw = previous.raw
    s.touched = previous.touched
    s.assisted = previous.assisted
    s.rawSelection = previous.selection
    reuseFlash.value = false
    void props.controller.validateDraft(s)
    void nextTick(restoreSelection)
  })
  await nextTick()
  if (!text.value || s.raw !== hex || s.assisted) return
  text.value.focus({ preventScroll: true })
  text.value.setSelectionRange(hex.length, hex.length)
  // Restart the brief highlight even on two quick successive double clicks.
  void text.value.offsetWidth
  reuseFlash.value = true
}
function tools(name: 'timer' | 'convert' | 'library') {
  hideNotice()
  hideHint()
  if (name === 'timer' && scheduled.value) { stopSeries(s); return }
  if (scheduled.value) return
  tool.value = name
}
function toggleCrc() {
  if (pending.value || s.assisted) return
  hideHint()
  s.autoCRC = !s.autoCRC
  void props.controller.validateDraft(s)
}
defineExpose({ reuse, notify })
onBeforeUnmount(hideNotice)

const form = computed(() => activeForm(s))
const id = computed(() => s.assisted ? 'frame' : 'raw')
const write = computed(() => s.assisted && s.write)
const count = computed(() => s.preview ? s.preview.length + ' 字节' +
  (!s.assisted && s.autoCRC ? '　CRC ' + s.preview.hex.slice(-5) : '') :
  !s.assisted && !s.raw.trim() ? '0 字节' : '')
const currentHex = computed(() => (s.assisted ? s.frame : s.raw).trim().replace(/\s+/g, ' ').toUpperCase())
type Key = Exclude<keyof FrameFields, 'tid'>
type Field = [Key, string, number, [string, string][]?]
const fields = computed<Field[]>(() => {
  const codes: [string, string][] = []
  Object.entries(functions).forEach(([value, title]) => {
    const n = Number(value)
    if ((n >= 5) === s.write) codes.push([value, n.toString(16).padStart(2, '0').toUpperCase() + ' ' + title])
  })
  const multiple = form.value.fn === '15' || form.value.fn === '16'
  return [
    s.protocol === 'TCP' ? ['unit', '单元标识', 80] : ['station', '站号', 70],
    ['fn', '功能码', 166, codes],
    ['addr', s.write ? '地址' : '起始地址', 152],
    !s.write ? ['qty', '数量', 104] : form.value.fn === '5'
      ? ['coil', '线圈状态', 104, [['', '请选择'], ['1', '开'], ['0', '关']]]
      : multiple ? ['value', form.value.fn === '15' ? '线圈值' : '寄存器值', 190]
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
async function editor(index: number) {
  if (pending.value) return
  hideNotice()
  saveSelection()
  s.folded.request = false
  previous = []
  field = undefined
  changed.value = []
  s.assisted = index !== 2
  if (s.assisted) s.write = index === 1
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
  if (e.key.toLowerCase() === 'f') {
    e.preventDefault()
    const input = document.querySelector<HTMLInputElement>('#findPacket')
    input?.focus(); input?.select()
  } else if (e.key === 'Enter') {
    e.preventDefault()
    if (!e.repeat && !s.folded.request && !(e.target as Element).closest('#linkCard,#settings,#streamTools,#filterBox')) send()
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
  if (!s.assisted && !s.raw.trim() && s.generation) {
    s.touched = true
    void props.controller.validateDraft(s)
    focusId('raw')
    return
  }
  if (canSend(s)) void props.controller.send(s)
}

</script>

<template>
  <section :class="{ folded: s.folded.request }" id="request" :style="{ '--raw-height': s.height + 'px' }">
    <PanelGrip id="grip" v-model="s.height" aria-label="调整输入区高度" :aria-controls="id"
      :min="56" :max="360" :initial="64" reverse />
    <div class="bar">
      <FoldButton :disabled="scheduled" v-model="s.folded.request" name="发送区" />
      <div class="segment" @keydown.left.prevent="editor((mode+2)%3)" @keydown.right.prevent="editor((mode+1)%3)">
        <button v-for="(name,i) in ['读取','写入','原始十六进制']" :key="name" :data-mode="i"
          :aria-pressed="mode === i" :class="{chosen: mode === i}" :disabled="pending" @click="editor(i)">{{ name }}</button>
      </div>
      <div class="tools">
        <button id="messageLibrary" class="lite" aria-label="常用报文" data-tip="常用报文" :disabled="scheduled" @click="tools('library')">
          <Icon name="request" /><span class="toolLabel">报文</span>
        </button>
        <button id="convert" class="lite" aria-label="转换" data-tip="转换" :disabled="scheduled" @click="tools('convert')">
          <Icon name="swap" /><span class="toolLabel">转换</span>
        </button>
        <button v-if="!s.assisted" id="crc" class="lite" :aria-pressed="s.autoCRC" :disabled="pending"
          aria-label="发送时追加 CRC-16/MODBUS" data-tip="发送时追加 CRC-16/MODBUS" @click="toggleCrc">
          <Icon name="check" /><span class="toolLabel">CRC</span>
        </button>
        <button id="timer" class="lite" :class="{ dangerBtn: scheduled }" :aria-label="timerTip" :data-tip="timerTip"
          @click="tools('timer')">
          <Icon :name="scheduled ? 'stop' : 'timer'" /><template v-if="scheduled">停止</template><span v-else class="toolLabel">定时发送</span>
        </button>
      </div>
    </div>
    <div class="editorBody">
      <div class="sendLine" :class="{ reused: reuseFlash }" @animationend.self="reuseFlash = false">
      <label v-if="!s.assisted" class="rawField">报文<textarea ref="text" id="raw" class="mono" spellcheck="false" aria-label="原始十六进制"
        aria-describedby="reqError" :aria-invalid="s.invalid === id || undefined" placeholder="输入十六进制报文"
        :disabled="pending" :value="s.raw" @input="editText" @blur="saveSelection" /></label>
      <div v-else id="parameters" class="fields">
        <label v-for="[key, title, width, list] in fields" :key="key" :style="{ '--w': width + 'px' }">{{ title }}
          <select v-if="list" :id="key" :disabled="pending" :value="form[key]"
            :aria-invalid="s.invalid === key || undefined" @change="editField(key, $event)">
            <option v-for="[v, label] in list" :key="v" :value="v">{{ label }}</option>
          </select>
          <input v-else :id="key" autocomplete="off" :disabled="pending" :value="form[key]"
            :placeholder="key === 'value' && (form.fn === '15' || form.fn === '16') ? '用逗号分隔' : undefined"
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
        <span id="summary">{{ count }}</span>
        <span class="bad" id="reqError" role="alert" :hidden="!s.error || s.invalid==='coil' || (!s.assisted && !s.raw.trim())">{{ s.error }}</span>
      </div>
    </div>
  </section>
  <Teleport to="body">
    <div id="notice" role="status" :hidden="!notice">{{ notice }}<button v-if="undo" @click="undo()">撤销</button></div>
    <ConversionDialog v-if="tool === 'convert'" :text="s.assisted ? s.frame : s.raw" :locked="pending"
      @apply="reuse" @close="tool = undefined" />
    <TimerDialog v-if="tool === 'timer'" :s="s" :controller="controller" @close="tool = undefined" />
    <MessageLibraryDialog v-if="tool === 'library'" :current-hex="currentHex" @use="reuse" @close="tool = undefined" />
  </Teleport>
</template>
