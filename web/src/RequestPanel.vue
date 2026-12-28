<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { activeForm, canSend, functions, sendTip, type Session, type Controller, type FrameFields } from './model'
import { flash, focusId, hideHint } from './ui'
import FoldButton from './FoldButton.vue'
import PanelGrip from './PanelGrip.vue'
import Icon from './Icon.vue'
import TimerDialog from './TimerDialog.vue'
import ConversionDialog from './ConversionDialog.vue'
import { locked, running, stopSeries } from './series'

const props = defineProps<{ s: Session, controller: Controller }>()
const s = props.s // parent keys each panel by session id
const text = ref<HTMLTextAreaElement>()
const tool = ref<'convert' | 'timer'>()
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
function tools(name: 'timer' | 'convert') {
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
const action = computed(() => write.value ? '写入' : '发送')
const count = computed(() => s.preview ? s.preview.length + ' 字节' +
  (!s.assisted && s.autoCRC ? '　CRC ' + s.preview.hex.slice(-5) : '') :
  !s.assisted && !s.raw.trim() ? '0 字节' : '')
const target = computed(() => {
  const f = s.preview?.fields
  if (!write.value || !f) return ''
  const value = f.fn === '5' ? (f.coil === '1' ? '开' : '关') : f.value
  return (s.protocol === 'TCP' ? '单元标识 ' + f.unit : '站号 ' + f.station) +
    '，地址 ' + f.addr + '，写入 ' + value
})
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
    ['addr', (s.write ? '地址' : '起始地址') + '（从 0 开始）', 152],
    !s.write ? ['qty', '数量', 104] : form.value.fn === '5'
      ? ['coil', '线圈状态', 104, [['', '请选择'], ['1', '开'], ['0', '关']]]
      : ['value', '寄存器值', 104],
  ]
})
function saveSelection() {
  const el = text.value
  if (!el) return
  const pos = s.assisted ? s.frameSelection : s.rawSelection
  pos.start = el.selectionStart
  pos.end = el.selectionEnd
  pos.scroll = el.scrollTop
}
function restoreSelection() {
  const el = text.value
  if (!el) return
  const pos = s.assisted ? s.frameSelection : s.rawSelection
  el.setSelectionRange(pos.start, pos.end)
  el.scrollTop = pos.scroll
}
onMounted(restoreSelection)
onBeforeUnmount(saveSelection)
async function editor(assisted: boolean, keyboard = false) {
  s.folded.request = false
  if (pending.value || s.assisted === assisted) return
  hideNotice()
  saveSelection()
  s.assisted = assisted
  void props.controller.validateDraft(s)
  await flash('[data-editor].chosen')
  restoreSelection()
  if (keyboard) document.querySelector<HTMLButtonElement>('[data-editor].chosen')?.focus()
  else focusId(assisted ? (s.protocol === 'TCP' ? 'unit' : 'station') : 'raw')
}
async function operation(writing: boolean, keyboard = false) {
  s.folded.request = false
  if (pending.value || s.write === writing) return
  hideNotice()
  s.write = writing
  s.editingHex = false
  void props.controller.validateDraft(s)
  await flash('[data-op].chosen')
  if (keyboard) document.querySelector<HTMLButtonElement>('[data-op].chosen')?.focus()
  else focusId('fn')
}
function editField(key: Key, event: Event) {
  if (pending.value) return
  hideNotice()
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
      :min="40" :max="360" :initial="56" :reverse="!s.folded.logPanel" />
    <div class="bar">
      <FoldButton :disabled="scheduled" v-model="s.folded.request" name="发送区" />
      <div class="segment" @keydown.left.right.prevent="editor(!s.assisted, true)">
        <button v-for="(name, i) of ['原始报文', '辅助组帧']" :key="name" :data-editor="i"
          :data-tip="i ? undefined : '编辑十六进制报文'"
          :aria-pressed="s.assisted === !!i" :class="{ chosen: s.assisted === !!i }"
          :disabled="pending" @click="editor(!!i)">{{ name }}</button>
      </div>
      <div id="operations">
        <div v-if="s.assisted" class="segment" @keydown.left.right.prevent="operation(!s.write, true)">
          <button v-for="(name, i) of ['读取', '写入']" :key="name" :data-op="i"
            :aria-pressed="s.write === !!i" :class="{ chosen: s.write === !!i }"
            :disabled="pending" @click="operation(!!i)">{{ name }}</button>
        </div>
      </div>
      <div class="tools">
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
      <div v-if="s.assisted" id="parameters" class="fields">
        <label v-for="[key, title, width, list] in fields" :key="key" :style="{ '--w': width + 'px' }">{{ title }}
          <select v-if="list" :id="key" :disabled="pending" :value="form[key]"
            :aria-invalid="s.invalid === key || undefined" @change="editField(key, $event)">
            <option v-for="[v, label] in list" :key="v" :value="v">{{ label }}</option>
          </select>
          <input v-else :id="key" autocomplete="off" :disabled="pending" :value="form[key]"
            :aria-invalid="s.invalid === key || undefined" @input="editField(key, $event)">
        </label>
      </div>
      <div class="composer" :class="{ reused: reuseFlash }" @animationend.self="reuseFlash = false">
        <textarea ref="text" class="mono" spellcheck="false" :aria-label="s.assisted ? '辅助组帧报文' : '原始报文'"
          aria-describedby="reqError" :id="id" :aria-invalid="s.invalid === id || undefined"
          rows="2" placeholder="01 03 00 00 00 02 C4 0B" :disabled="pending" :value="s.assisted ? s.frame : s.raw"
          @input="editText" @blur="saveSelection" />
        <div class="format">
          <label :for="id">HEX</label><span id="summary">{{ count }}</span>
          <span id="writeNote"><span v-if="target" class="tag warn"><Icon name="write" />{{ target }}</span></span>
          <span class="bad" id="reqError" role="alert" :hidden="!s.error">{{ s.error }}</span>
          <button id="send" :aria-label="action" :data-tip="sendTip(s)" class="primary action" :class="{ write }"
            :disabled="scheduled" :aria-disabled="!canSend(s) || undefined" @click="send">
            <Icon v-if="s.busy" name="clock" /><template v-else-if="write">写入</template><Icon v-else name="send" />
          </button>
        </div>
      </div>
    </div>
  </section>
  <Teleport to="body">
    <div id="notice" role="status" :hidden="!notice">{{ notice }}<button v-if="undo" @click="undo()">撤销</button></div>
    <ConversionDialog v-if="tool === 'convert'" :text="s.assisted ? s.frame : s.raw" :locked="pending"
      @apply="reuse" @close="tool = undefined" />
    <TimerDialog v-if="tool === 'timer'" :s="s" :controller="controller" @close="tool = undefined" />
  </Teleport>
</template>
