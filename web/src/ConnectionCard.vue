<script setup lang="ts">
import { computed, nextTick, ref, onBeforeUnmount, onMounted, watch } from 'vue'
import { type Controller, type Session, isServer, linkIndicator, endpoint, localSummary, remoteSummary, validate, linkStatus } from './model'
import { focusId, useSpinner } from './ui'
import ConnectionFields from './ConnectionFields.vue'
import Icon from './Icon.vue'
import { running } from './series'

const props = defineProps<{ s: Session, controller: Controller, ports: string[], localIps: string[], autoConnect?: boolean }>()
const emit = defineEmits<{ refresh: [], connecting: [session: Session], tabKey: [event: KeyboardEvent], autoConnected: [] }>()
const server = computed(() => isServer(props.s))
const action = computed(() => {
  if (server.value) {
    if (props.s.opening) return '正在启动'
    return props.s.generation ? '停止监听' : '监听'
  }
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
const draftTarget = ref('')
const targetChanged = ref(false)
const targetLocked = computed(() => props.s.busy || props.s.validating || running(props.s))
const staleTarget = computed(() => !!draftTarget.value && (draftTarget.value === 'all'
  ? !props.s.peers.length : !props.s.peers.some(peer => peer.id === draftTarget.value)))
const targetOnly = computed(() => server.value && props.s.generation && targetChanged.value && !changed.value)
watch(() => props.s.targetPeer, value => {
  if (expanded.value && !targetChanged.value) draftTarget.value = value
})
const error = computed(() => props.s.issue?.message || (!changed.value && props.s.linkError))
const signalsOnly = computed(() => {
  const s = props.s, d = draft.value, p = s.params
  return s.protocol === 'RTU' && !!s.generation &&
    d.serial === p.serial && d.speed === p.speed && d.bits === p.bits && d.parity === p.parity && d.stop === p.stop &&
    (d.dtr !== p.dtr || d.rts !== p.rts)
})
const applyLabel = computed(() => {
  if (!props.s.generation) {
    if (props.s.protocol === 'TCP') return draft.value.role === 'server' ? '监听' : '连接'
    return action.value
  }
  if (signalsOnly.value) return '应用'
  if (props.s.protocol === 'TCP') return draft.value.role === 'server' ? '重新监听' : '重新连接'
  return '重新打开串口'
})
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
const hint = computed(() => {
  if (props.s.protocol === 'TCP') {
    const mode = server.value ? 'Modbus TCP 服务端' : 'Modbus TCP 客户端'
    const route = server.value
      ? `本地 ${localSummary(props.s)}　远端 ${remoteSummary(props.s)}`
      : `本地 ${localSummary(props.s)} → 远端 ${remoteSummary(props.s)}`
    return [mode, route, linkStatus(props.s), props.s.generation ? elapsed.value : '', '编辑连接'].filter(Boolean).join('　')
  }
  return ['Modbus ' + props.s.protocol, endpoint(props.s), linkStatus(props.s),
    props.s.generation ? elapsed.value : '', '编辑连接'].filter(Boolean).join('　')
})

function toggle(event: ToggleEvent) {
  expanded.value = event.newState === 'open'
  if (expanded.value) {
    draft.value = { ...props.s.params }
    changed.value = false
    draftTarget.value = props.s.targetPeer
    targetChanged.value = false
    if (props.s.protocol === 'TCP') emit('refresh')
  } else props.s.issue = null
}
async function apply() {
  const s = props.s, next = { ...draft.value }
  if (!expanded.value || s.busy || locked.value || staleTarget.value || (targetChanged.value && targetLocked.value)) return
  if (targetOnly.value) {
    s.targetPeer = draftTarget.value
    targetChanged.value = false
    card.value?.hidePopover()
    return
  }
  s.issue = validate(s.protocol, next)
  if (s.issue) { focusId(s.issue.key); return }
  changed.value = false
  if (signalsOnly.value) {
    const ok = await props.controller.setSignals(s, next.dtr, next.rts)
    if (s.closed) return
    if (ok) { emit('connecting', s); card.value?.hidePopover() }
    else { draft.value = next; changed.value = false }
    return
  }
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
onMounted(() => {
  if (props.autoConnect) {
    emit('autoConnected')
    void connect()
  }
})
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
      <div v-if="s.protocol === 'TCP'" class="endpointPair mono" aria-label="本地与远端地址">
        <span><small>本地</small><b>{{ localSummary(s) }}</b></span>
        <span><small>{{ server ? '远端客户端' : '远端' }}</small><b>{{ remoteSummary(s) }}</b></span>
      </div>
      <ConnectionFields :protocol="s.protocol" :model="draft" :ports="ports" :local-ips="localIps" :locked="locked"
        :invalid="s.issue?.key" @refresh="emit('refresh')" @change="s.issue = null; changed = true" />
      <div v-if="server && s.generation && s.peers.length" class="peerList">
        <label>已连入客户端（{{ s.peers.length }}）
          <select id="linkPeerTarget" v-model="draftTarget" :disabled="targetLocked" @change="targetChanged = true">
            <option v-if="!draftTarget" value="" disabled>请选择客户端</option>
            <option v-if="staleTarget" :value="draftTarget" disabled>客户端已断开，请选择客户端</option>
            <option v-for="peer in s.peers" :key="peer.id" :value="peer.id">{{ peer.address }}</option>
            <option v-if="s.peers.length > 1 || draftTarget === 'all'" value="all">全部客户端（{{ s.peers.length }}）</option>
          </select>
        </label>
      </div>
      <div class="bad" id="linkError" role="alert" :hidden="!error">{{ error }}</div>
      <div class="linkActions">
        <button type="button" class="lite" @click="card?.hidePopover()">取消</button>
        <button id="applyLink" class="primary" :disabled="s.busy || locked || staleTarget || (targetChanged && targetLocked)">{{ targetOnly ? '应用' : applyLabel }}</button>
      </div>
    </form>
  </Teleport>
</template>
