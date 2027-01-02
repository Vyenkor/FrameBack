<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { type Connection, type Issue, type Controller, describe, isSlave, newSession, parameters, validate } from './model'
import type { SavedSession } from './history'
import { newTerminal } from './terminal'
import { glyph, isProtocol, modes, type Mode, type WorkSession } from './workspace'
import { focusId, hideHint } from './ui'
import Icon from './Icon.vue'
import ConnectionFields from './ConnectionFields.vue'

const props = defineProps<{ sessions: WorkSession[], ports: string[], localIps: string[], controller: Controller, refresh: () => Promise<string[]>, refreshLocalIps: () => Promise<string[]> }>()
const emit = defineEmits<{ created: [session: WorkSession, autoConnect: boolean] }>()
const dialog = ref<HTMLDialogElement>()
const selected = ref<Mode>()
const draft = ref(parameters())
const error = ref('')
const issue = ref<Issue | null>(null)
const creating = ref(false)
const browsing = ref(false)
const enumerating = ref(0)
const cwd = ref('')
const invalidDirectory = ref(false)
let sequence = 0
const direct = ref<Mode>()
let defaultDirectory = ''
let changedDirectory = false
let opening = 0

function clear() { error.value = ''; issue.value = null; invalidDirectory.value = false }
async function show(mode?: Mode) {
  if (dialog.value?.open || creating.value) return
  hideHint()
  const id = ++opening
  direct.value = mode
  draft.value = parameters(props.sessions.length)
  selected.value = undefined
  changedDirectory = false
  cwd.value = defaultDirectory
  clear()
  await nextTick()
  dialog.value?.showModal()
  if (mode) {
    await select(mode)
    await nextTick()
    if (id === opening && dialog.value?.open && mode === selected.value)
      document.querySelector<HTMLElement>('#setupFields input, #setupFields select')?.focus({ preventScroll: true })
  }
}
async function select(mode: Mode) {
  const id = opening
  selected.value = mode
  clear()
  if (mode === 'RTU') await refresh()
  else if (mode === 'TCP') void props.refreshLocalIps().catch(() => {})
  if (!isProtocol(mode) && !defaultDirectory) {
    try {
      defaultDirectory = await props.controller.call<string>('defaultDir')
      if (id === opening && !changedDirectory) cwd.value = defaultDirectory
    } catch (e) { if (id === opening && selected.value === mode) error.value = describe(e) }
  }
}
function directoryInput() { clear(); changedDirectory = true }
async function setDirectory(value: string) {
  cwd.value = value
  directoryInput()
  await nextTick()
  focusId('new-cwd')
  const input = document.getElementById('new-cwd')
  if (input) input.scrollLeft = 0
}
async function browse() {
  if (browsing.value || creating.value) return
  const id = opening
  browsing.value = true
  try {
    const path = await props.controller.call<string | null>('browseDir', '', { text: cwd.value.trim() })
    if (path && id === opening && dialog.value?.open) await setDirectory(path)
  } catch (e) { if (id === opening) error.value = describe(e) }
  finally { browsing.value = false }
}
async function refresh() {
  if (selected.value === 'TCP') {
    await props.refreshLocalIps().catch(() => {})
    return
  }
  const model: Connection = draft.value
  enumerating.value++
  try {
    const ports = await props.refresh()
    if (!model.serial && ports.length) model.serial = ports[0]
  } catch (e) {
    if (draft.value === model && selected.value === 'RTU') error.value = describe(e)
  } finally { enumerating.value-- }
}
async function create() {
  if (!dialog.value?.open || !selected.value || creating.value || browsing.value) return
  const protocol = selected.value
  clear()
  if (isProtocol(protocol)) {
    issue.value = validate(protocol, draft.value)
    if (issue.value) {
      await nextTick()
      if (issue.value) focusId('new-' + issue.value.key)
      return
    }
  } else if (!cwd.value.trim()) {
    invalidDirectory.value = true
    error.value = '请选择工作目录'
    focusId('new-cwd')
    return
  }
  creating.value = true
  const id = 's' + ++sequence
  try {
    let session: WorkSession
    if (isProtocol(protocol)) {
      await props.controller.call('create', id, { protocol })
      const device = newSession(id, protocol, draft.value)
      if (isSlave(device)) await props.controller.syncSlaveConfig(device)
      session = device
    } else {
      const path = await props.controller.call<string>('create', id, { protocol, text: cwd.value.trim() })
      session = newTerminal(id, protocol, path, nextNumber(protocol))
    }
    dialog.value?.close()
    emit('created', session, isProtocol(protocol))
  } catch (e) {
    error.value = describe(e)
    if (!isProtocol(protocol)) { invalidDirectory.value = true; focusId('new-cwd') }
  } finally { creating.value = false }
}
function nextNumber(mode: Mode) {
  let n = 1
  while (props.sessions.some(s => 'title' in s && s.title === mode + ' ' + n)) n++
  return n
}
async function restore(saved: SavedSession) {
  if (creating.value || dialog.value?.open) return
  creating.value = true
  const id = 's' + ++sequence
  const protocol = saved.mode
  try {
    if ('cwd' in saved) {
      const path = await props.controller.call<string>('create', id, { protocol, text: saved.cwd })
      const session = newTerminal(id, saved.mode, path, nextNumber(protocol))
      if (!props.sessions.some(s => 'title' in s && s.title === saved.title)) session.title = saved.title
      emit('created', session, false)
    } else {
      if (saved.mode === 'RTU') await props.refresh()
      const {mode, opened, ...fields} = saved
      await props.controller.call('create', id, { protocol })
      const device = newSession(id, mode, { ...parameters(), ...fields })
      if (isSlave(device)) await props.controller.syncSlaveConfig(device)
      emit('created', device, true)
    }
  } catch (e) {
    creating.value = false
    await show(protocol)
    if ('cwd' in saved) await setDirectory(saved.cwd)
    else {
      const {mode, opened, ...fields} = saved
      Object.assign(draft.value, fields)
    }
    error.value = describe(e)
  } finally { creating.value = false }
}
defineExpose({ show, restore })
</script>

<template>
  <dialog id="setup" ref="dialog" aria-labelledby="setupTitle" :aria-busy="creating || (selected === 'RTU' && enumerating > 0)"
    @cancel="(creating || browsing) && $event.preventDefault()">
    <form id="newSession" @submit.prevent="create">
      <h2 id="setupTitle">{{ direct ? `新建 ${direct} 会话` : '新建会话' }}</h2>
      <div class="protocols" :hidden="!!direct">
        <button v-for="mode in modes" :key="mode" type="button" :data-protocol="mode"
          :aria-pressed="selected === mode" :disabled="creating || browsing" @click="select(mode)">
          <Icon :name="glyph[mode]" />{{ mode }}
        </button>
      </div>
      <ConnectionFields v-if="selected && isProtocol(selected)" id="setupFields" prefix="new-" :protocol="selected" :model="draft"
        :ports="ports" :local-ips="localIps" :locked="creating" :invalid="issue?.key" @change="clear" @refresh="refresh" />
      <div v-else-if="selected" class="fields" id="setupFields">
        <div id="workPath">
          <label for="new-cwd">工作目录</label>
          <div class="flex">
            <input id="new-cwd" v-model="cwd" :title="cwd" autocomplete="off" spellcheck="false"
              :disabled="creating || browsing" :aria-invalid="invalidDirectory || undefined" @input="directoryInput">
            <button type="button" id="browseDir" aria-label="选择文件夹" data-tip="选择文件夹"
              :disabled="creating || browsing" @click="browse"><Icon name="folder" /></button>
            <button type="button" id="resetDir" aria-label="恢复软件目录" data-tip="恢复软件目录"
              :disabled="creating || browsing" @click="setDirectory(defaultDirectory)"><Icon name="reset" /></button>
          </div>
        </div>
      </div>
      <div class="bad" role="alert" id="setupError">{{ issue?.message || error }}</div>
      <div class="actions">
        <button type="button" id="cancel" :disabled="creating || browsing" @click="dialog?.close()">取消</button>
        <button class="primary" id="confirm" :disabled="!selected || creating || browsing || (selected === 'RTU' && !draft.serial)">创建</button>
      </div>
    </form>
  </dialog>
</template>
