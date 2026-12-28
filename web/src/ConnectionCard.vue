<script setup lang="ts">
import { computed, nextTick } from 'vue'
import { type Controller, type Session, linkStatus } from './model'
import { focusId, useSpinner } from './ui'
import ConnectionFields from './ConnectionFields.vue'
import FoldButton from './FoldButton.vue'
import PanelGrip from './PanelGrip.vue'
import Icon from './Icon.vue'

const props = defineProps<{ s: Session, controller: Controller, ports: string[] }>()
const emit = defineEmits<{ refresh: [], connecting: [] }>()
const action = computed(() => {
  const tcp = props.s.protocol === 'TCP'
  if (props.s.opening) return tcp ? '连接中' : '正在打开'
  return props.s.generation ? (tcp ? '断开' : '关闭串口') : (tcp ? '连接' : '打开串口')
})
const spinning = useSpinner(() => props.s.opening)
const locked = computed(() => !!props.s.generation || props.s.opening || props.s.disconnecting)
async function connect() {
  const s = props.s
  if (!s.generation) emit('connecting')
  await props.controller.connect(s)
  await nextTick()
  if (s.closed || document.querySelector('main')?.dataset.session !== s.id) return
  if (s.issue) focusId(s.issue.key)
  else if (document.activeElement === document.body || document.activeElement?.id === 'connect')
    focusId(s.generation ? (s.assisted ? 'frame' : 'raw') : 'connect')
}
function clear() { props.s.issue = null; props.s.linkError = ''; props.s.openFailed = false }
</script>

<template>
  <section :class="{ folded: s.folded.linkCard }" id="linkCard" :style="{ '--link-space': s.linkSpace + 'px' }">
    <div class="bar">
      <FoldButton v-model="s.folded.linkCard" name="连接区" />
      <h2><Icon name="plug" />连接</h2>
      <span class="connectionStatus" role="status">{{ linkStatus(s) }}</span>
      <button id="connect" :aria-label="action" :class="{ primary: !s.generation }"
        :disabled="s.busy || s.opening || s.disconnecting" :aria-busy="s.opening" @click="connect">
        <Icon :name="s.opening ? (spinning ? 'spin' : 'clock') : s.generation ? 'off' : 'plug'" />{{ action }}
      </button>
    </div>
    <ConnectionFields :protocol="s.protocol" :model="s.params" :ports="ports" :locked="locked"
      :invalid="s.issue?.key" @refresh="emit('refresh')" @change="clear" />
    <div class="bad" id="linkError" role="alert" :hidden="!s.issue && !s.linkError">{{ s.issue?.message || s.linkError }}</div>
    <PanelGrip id="linkGrip" v-model="s.linkSpace" aria-label="调整连接区高度" aria-controls="linkCard" :min="8" :max="220" :initial="16" />
  </section>
</template>
