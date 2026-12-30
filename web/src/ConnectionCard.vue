<script setup lang="ts">
import { computed, nextTick, ref, onBeforeUnmount, watch } from 'vue'
import { type Controller, type Session, linkIndicator, endpoint, validate, linkStatus } from './model'
import { focusId, useSpinner } from './ui'
import ConnectionFields from './ConnectionFields.vue'
import Icon from './Icon.vue'

const props = defineProps<{ s: Session, controller: Controller, ports: string[] }>()
const emit = defineEmits<{ refresh: [], connecting: [session: Session], tabKey: [event: KeyboardEvent] }>()
const action = computed(() => {
  const tcp = props.s.protocol === 'TCP'
  if (props.s.opening) return tcp ? '连接中' : '正在打开'
  return props.s.generation ? (tcp ? '断开' : '关闭串口') : (tcp ? '连接' : '打开串口')
})
const spinning = useSpinner(() => props.s.opening)
const locked = computed(() => props.s.opening || props.s.disconnecting)
const card = ref<HTMLFormElement>()
const expanded = ref(false)
const draft = ref({ ...props.s.params })
const changed = ref(false)
const error = computed(() => props.s.issue?.message || (!changed.value && props.s.linkError))
const applyLabel = computed(() => !props.s.generation ? action.value
  : props.s.protocol === 'TCP' ? '重新连接' : '重新打开串口')
const now = ref(Date.now())
const elapsed = computed(() => {
  const t = Math.max(0, Math.floor((now.value - props.s.connectedAt) / 1000))
  const pad = (v: number) => String(Math.floor(v)).padStart(2, '0')
  return (t >= 3600 ? pad(t / 3600) + ':' : '') + pad(t / 60 % 60) + ':' + pad(t % 60)
})
let timer: ReturnType<typeof setInterval>
watch(() => props.s.generation, value => {
  clearInterval(timer)
  card.value?.hidePopover()
  now.value = Date.now()
  if (value) timer = setInterval(() => now.value = Date.now(), 1000)
}, { immediate: true })
onBeforeUnmount(() => clearInterval(timer))
const hint = computed(() => ['Modbus ' + props.s.protocol, endpoint(props.s), linkStatus(props.s),
  props.s.generation ? elapsed.value : '', '编辑连接'].filter(Boolean).join('　'))

function toggle(event: ToggleEvent) {
  expanded.value = event.newState === 'open'
  if (expanded.value) {
    draft.value = { ...props.s.params }
    changed.value = false
  } else props.s.issue = null
}
async function apply() {
  const s = props.s, next = { ...draft.value }
  if (!expanded.value || s.busy || locked.value) return
  s.issue = validate(s.protocol, next)
  if (s.issue) { focusId(s.issue.key); return }
  changed.value = false
  if (s.generation) {
    await props.controller.connect(s)
    if (s.closed) return
    if (s.generation || s.linkError) {
      if (s.linkError && card.value) {
        if (!card.value.matches(':popover-open')) card.value.showPopover()
        draft.value = next
        changed.value = false
      }
      return
    }
  }
  card.value?.hidePopover()
  Object.assign(s.params, next)
  await connect()
}
async function connect() {
  const s = props.s
  if (!s.generation) emit('connecting', s)
  await props.controller.connect(s)
  await nextTick()
  if (s.closed || !card.value) return
  if (s.issue || s.linkError) {
    card.value.showPopover()
    if (s.issue) focusId(s.issue.key)
  } else if (document.activeElement === document.body || ['connect', 'editLink'].includes(document.activeElement?.id || ''))
    focusId(s.generation ? (s.assisted ? 'fn' : 'raw') : 'connect')
}
</script>

<template>
  <button id="editLink" role="tab" aria-selected="true" :data-link="linkIndicator(s)" :title="hint"
    popovertarget="linkCard" aria-haspopup="dialog" :aria-expanded="expanded" aria-controls="linkCard"
    @keydown="emit('tabKey', $event)">
    <Icon :name="s.protocol === 'TCP' ? 'tcp' : 'rtu'" /><span>{{ endpoint(s) }}</span><Icon name="down" />
  </button>
  <button id="connect" :aria-label="action" :class="s.generation ? 'lite' : 'primary'"
    :disabled="s.busy || locked" :aria-busy="s.opening" @click="connect">
    <Icon :name="s.opening ? (spinning ? 'spin' : 'clock') : s.generation ? 'off' : 'plug'" />{{ action }}
  </button>
  <span class="connectionStatus" role="status">{{ linkStatus(s) }}</span>
  <Teleport to="body">
    <form id="linkCard" ref="card" popover="auto" role="dialog" aria-label="编辑连接"
      @beforetoggle="toggle" @submit.prevent="apply" @keydown.ctrl.enter.prevent>
      <div class="bar">
        <strong>Modbus {{ s.protocol }}</strong><span :class="{ linked: s.generation }">{{ linkStatus(s) }}</span>
        <time v-if="s.generation" id="elapsed" class="mono">{{ elapsed }}</time>
      </div>
      <ConnectionFields :protocol="s.protocol" :model="draft" :ports="ports" :locked="locked"
        :invalid="s.issue?.key" @refresh="emit('refresh')" @change="s.issue = null; changed = true" />
      <div class="bad" id="linkError" role="alert" :hidden="!error">{{ error }}</div>
      <div class="linkActions">
        <button type="button" class="lite" @click="card?.hidePopover()">取消</button>
        <button id="applyLink" class="primary" :disabled="s.busy || locked">{{ applyLabel }}</button>
      </div>
    </form>
  </Teleport>
</template>
