<script setup lang="ts">
import { computed } from 'vue'
import type { Protocol, Connection, ConnectionKey } from './model'

const props = withDefaults(defineProps<{
  protocol: Protocol, model: Connection, ports: string[], prefix?: string, locked?: boolean, invalid?: string
}>(), { prefix: '', locked: false })
const emit = defineEmits<{ change: [], refresh: [] }>()
type Field = [ConnectionKey, string, number, (number | string)[]?]
const fields = computed<Field[]>(() => {
  const ports = [...props.ports]
  const selected = props.model.serial
  if (selected && !ports.includes(selected)) ports.unshift(selected)
  return props.protocol === 'TCP'
    ? [['ip', '设备 IP', 140], ['port', '端口', 78]]
    : [['serial', '串口', 86, ports], ['speed', '波特率', 98, [4800, 9600, 19200, 38400, 57600, 115200]],
       ['bits', '数据位', 66, [7, 8]], ['parity', '校验位', 76, ['无', '奇', '偶']], ['stop', '停止位', 68, [1, 2]]]
})
function update(name: ConnectionKey, event: Event) {
  props.model[name] = (event.target as HTMLInputElement).value
  emit('change')
}
</script>

<template>
  <div class="fields">
    <label v-for="[key, title, width, list] in fields" :key="key" :style="{ '--w': width + 'px' }">{{ title }}
      <select v-if="list" :id="prefix + key" :value="model[key]" :disabled="locked"
        :aria-invalid="invalid === key || undefined" @focus="key === 'serial' && emit('refresh')" @change="update(key, $event)">
        <option v-if="key === 'serial' && !model.serial" value="" disabled>{{ ports.length ? '请选择' : '未检测到串口' }}</option>
        <option v-for="v of list" :key="v" :value="String(v)">{{ v }}</option>
      </select>
      <input v-else :id="prefix + key" :value="model[key]" autocomplete="off"
        :disabled="locked" :aria-invalid="invalid === key || undefined" @input="update(key, $event)">
    </label>
    <slot />
  </div>
</template>
