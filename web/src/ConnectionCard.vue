<script setup lang="ts">
import { computed, nextTick, ref, onBeforeUnmount, watch } from 'vue'
import { type Controller, type Session, type Connection, endpoint, validate, linkStatus } from './model'
import { focusId, useSpinner } from './ui'
import ConnectionFields from './ConnectionFields.vue'
import Icon from './Icon.vue'

const props = defineProps<{ s: Session, controller: Controller, ports: string[] }>()
const emit = defineEmits<{ refresh: [], connecting: [] }>()
const action = computed(() => {
  const tcp = props.s.protocol === 'TCP'
  if (props.s.opening) return tcp ? '连接中' : '正在打开'
  return props.s.generation ? (tcp ? '断开' : '关闭串口') : (tcp ? '连接' : '打开串口')
})
const spinning = useSpinner(() => props.s.opening)
const locked = computed(() => props.s.opening || props.s.disconnecting)
const draft = ref<Connection>()
const now = ref(Date.now())
const elapsed = computed(() => {
  const t = Math.max(0, Math.floor((now.value - props.s.connectedAt) / 1000))
  const pad = (v: number) => String(Math.floor(v)).padStart(2, '0')
  return (t >= 3600 ? pad(t / 3600) + ':' : '') + pad(t / 60 % 60) + ':' + pad(t % 60)
})
let timer: ReturnType<typeof setInterval>
watch(() => props.s.generation, value => {
  clearInterval(timer)
  draft.value = undefined
  now.value = Date.now()
  if (value) timer = setInterval(() => now.value = Date.now(), 1000)
}, { immediate: true })
onBeforeUnmount(() => clearInterval(timer))
function edit() {
  clear()
  draft.value = draft.value ? undefined : { ...props.s.params }
}
async function reconnect() {
  const s = props.s, next = draft.value
  if (!next || s.busy || locked.value || !s.generation) return
  s.issue = validate(s.protocol, next)
  if (s.issue) { focusId(s.issue.key); return }
  await props.controller.connect(s)
  if (s.generation || s.closed || s.linkError) return
  Object.assign(s.params, next)
  await connect()
}
async function connect() {
  const s = props.s
  if (!s.generation) emit('connecting')
  await props.controller.connect(s)
  await nextTick()
  if (s.closed || document.querySelector('main')?.dataset.session !== s.id) return
  if (s.issue) focusId(s.issue.key)
  else if (document.activeElement === document.body || document.activeElement?.id === 'connect')
    focusId(s.generation ? (s.assisted ? 'fn' : 'raw') : 'connect')
}
function clear() { props.s.issue = null; props.s.linkError = ''; props.s.openFailed = false }
</script>

<template>
  <section id="linkCard">
    <div class="bar">
      <template v-if="s.generation">
        <button id="editLink" class="mono" :aria-expanded="!!draft" data-tip="编辑连接" @click="edit">{{ endpoint(s) }}</button>
        <strong class="linked">已连接</strong><time id="elapsed" class="mono">{{ elapsed }}</time><span class="protocol">Modbus {{ s.protocol }}</span>
      </template>
      <h2 v-else><Icon name="plug" />连接</h2>
      <button id="connect" :aria-label="action" :class="s.generation ? 'lite' : 'primary'"
        :disabled="s.busy || locked" :aria-busy="s.opening" @click="connect">
        <Icon :name="s.opening ? (spinning ? 'spin' : 'clock') : s.generation ? 'off' : 'plug'" />{{ action }}
      </button>
    </div>
    <ConnectionFields v-if="!s.generation || draft" :protocol="s.protocol" :model="draft || s.params" :ports="ports" :locked="locked"
      :invalid="s.issue?.key" @refresh="emit('refresh')" @change="clear">
      <button v-if="draft" id="applyLink" class="primary" :disabled="s.busy || locked" @click="reconnect">重新连接</button>
    </ConnectionFields>
    <span class="connectionStatus" role="status">{{ linkStatus(s) }}</span>
    <div class="bad" id="linkError" role="alert" :hidden="!s.issue && !s.linkError">{{ s.issue?.message || s.linkError }}</div>
  </section>
</template>
