<script setup lang="ts">
import { computed, ref } from 'vue'
import type { SlaveArea } from './bridge'
import type { Session } from './model'
import { clearMonitor, type MonitorFormat } from './monitor'
import Icon from './Icon.vue'

const props = defineProps<{ s: Session }>()
const s = props.s
const open = ref(true)
const labels: Record<SlaveArea, string> = {
  coils: '线圈',
  discreteInputs: '离散输入',
  holdingRegisters: '保持寄存器',
  inputRegisters: '输入寄存器',
}
const rows = computed(() => Object.values(s.monitor.values).sort((a, b) =>
  a.unit - b.unit || a.area.localeCompare(b.area) || a.address - b.address))
const count = computed(() => rows.value.length)
function formatted(value: number, bit: boolean) {
  if (bit) return value ? '1 开' : '0 关'
  if (s.monitor.format === 'I16') return String(value > 32767 ? value - 65536 : value)
  if (s.monitor.format === 'HEX') return '0x' + value.toString(16).toUpperCase().padStart(4, '0')
  if (s.monitor.format === 'BIN') return value.toString(2).padStart(16, '0')
  return String(value)
}
function fresh(changedAt: number) {
  return changedAt && Date.now() - changedAt < 1800
}
function selectFormat(event: Event) {
  s.monitor.format = (event.target as HTMLSelectElement).value as MonitorFormat
}
</script>

<template>
  <section id="monitorPanel" :class="{ closed: !open }">
    <div class="monitorBar">
      <button id="monitorToggle" type="button" class="monitorTitle" :aria-expanded="open" @click="open = !open">
        <Icon name="next" />变量监控<small>{{ count }} 项</small>
      </button>
      <div class="tools">
        <select id="monitorFormat" :value="s.monitor.format" aria-label="监控显示格式" @change="selectFormat">
          <option value="U16">无符号 (U16)</option><option value="I16">有符号 (I16)</option>
          <option value="HEX">十六进制 (HEX)</option><option value="BIN">二进制 (BIN)</option>
        </select>
        <button id="monitorPause" type="button" class="lite" @click="s.monitor.paused = !s.monitor.paused">
          <Icon :name="s.monitor.paused ? 'send' : 'stop'" />{{ s.monitor.paused ? '继续' : '暂停' }}
        </button>
        <button id="monitorClear" type="button" class="lite" :disabled="!count" @click="clearMonitor(s.monitor)">
          <Icon name="trash" />清空
        </button>
      </div>
    </div>
    <div v-if="open" id="monitorTable" class="monitorTable">
      <div v-if="!rows.length" class="empty">成功读取 01–04 后自动记录变量</div>
      <div v-else class="monitorHead mono"><span>站号</span><span>数据区</span><span>地址</span><span>当前值</span><span>更新</span><span>变化</span></div>
      <div v-for="row in rows" :key="row.key" class="monitorRow mono" :class="{ fresh: fresh(row.changedAt) }" :data-monitor-key="row.key">
        <span>{{ row.unit }}</span><span>{{ labels[row.area] }}</span><span>{{ row.address }}</span>
        <strong>{{ formatted(row.value, row.area === 'coils' || row.area === 'discreteInputs') }}</strong>
        <time>{{ row.updated }}</time><span>{{ row.changes || '—' }}</span>
      </div>
    </div>
  </section>
</template>
