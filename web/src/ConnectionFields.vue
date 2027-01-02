<script setup lang="ts">
import { computed } from 'vue'
import type { Protocol, Connection, SessionRole } from './model'

const props = withDefaults(defineProps<{
  protocol: Protocol, model: Connection, ports: string[], localIps?: string[], prefix?: string, locked?: boolean, invalid?: string
}>(), { localIps: () => ['127.0.0.1'], prefix: '', locked: false })
const emit = defineEmits<{ change: [], refresh: [] }>()
type TextKey = Exclude<{ [K in keyof Connection]: Connection[K] extends string ? K : never }[keyof Connection], 'role'>
type Field = { key: TextKey, title: string, width: number, list?: { value: string, label: string }[], placeholder?: string }
const slaveMode = computed(() => props.model.role === 'slave' || props.model.role === 'server')
const fields = computed<Field[]>(() => {
  if (props.protocol === 'TCP') {
    const ips = [...props.localIps]
    const selectedIp = props.model.localIp
    if (selectedIp && !ips.includes(selectedIp)) ips.unshift(selectedIp)
    if (slaveMode.value) {
      return [
        { key: 'localIp', title: '本地 IP', width: 140, list: [{ value: '', label: '0.0.0.0（全部网卡）' }, ...ips.map(v => ({ value: v, label: v }))] },
        { key: 'localPort', title: '本地端口', width: 84, placeholder: '502' },
      ]
    }
    return [
      { key: 'ip', title: '远端 IP', width: 140 },
      { key: 'port', title: '远端端口', width: 78 },
      { key: 'localIp', title: '本地 IP', width: 140, list: [{ value: '', label: '自动' }, ...ips.map(v => ({ value: v, label: v }))] },
      { key: 'localPort', title: '本地端口', width: 78, placeholder: '自动' },
    ]
  }
  const ports = [...props.ports]
  const selected = props.model.serial
  if (selected && !ports.includes(selected)) ports.unshift(selected)
  return [
    { key: 'serial', title: '串口', width: 86, list: ports.map(v => ({ value: v, label: v })) },
    { key: 'speed', title: '波特率', width: 98, list: [4800, 9600, 19200, 38400, 57600, 115200].map(v => ({ value: String(v), label: String(v) })) },
    { key: 'bits', title: '数据位', width: 66, list: [7, 8].map(v => ({ value: String(v), label: String(v) })) },
    { key: 'parity', title: '校验位', width: 76, list: ['无', '奇', '偶'].map(v => ({ value: v, label: v })) },
    { key: 'stop', title: '停止位', width: 68, list: [1, 2].map(v => ({ value: String(v), label: String(v) })) },
  ]
})
const slaveFields: { key: TextKey, title: string, placeholder: string }[] = [
  { key: 'slaveUnitId', title: '站号', placeholder: '1' },
  { key: 'slaveCoilsStart', title: '线圈协议起始', placeholder: '0' },
  { key: 'slaveCoilsQuantity', title: '线圈数量', placeholder: '100' },
  { key: 'slaveDiscreteInputsStart', title: '离散输入协议起始', placeholder: '0' },
  { key: 'slaveDiscreteInputsQuantity', title: '离散输入数量', placeholder: '100' },
  { key: 'slaveHoldingRegistersStart', title: '保持寄存器协议起始', placeholder: '0' },
  { key: 'slaveHoldingRegistersQuantity', title: '保持寄存器数量', placeholder: '100' },
  { key: 'slaveInputRegistersStart', title: '输入寄存器协议起始', placeholder: '0' },
  { key: 'slaveInputRegistersQuantity', title: '输入寄存器数量', placeholder: '100' },
]
const localPortMemory = new WeakMap<Connection, Partial<Record<SessionRole, string>>>()
function setRole(role: SessionRole) {
  if (props.locked || props.model.role === role) return
  if (props.protocol === 'TCP') {
    const currentRole = slaveMode.value ? 'slave' : 'client'
    const memory = localPortMemory.get(props.model) ?? {}
    memory[currentRole] = props.model.localPort
    memory[role] ??= role === 'slave' ? props.model.port || '502' : ''
    props.model.localPort = memory[role]!
    localPortMemory.set(props.model, memory)
  }
  props.model.role = role
  emit('change')
}
function update(name: TextKey, event: Event) {
  props.model[name] = (event.target as HTMLInputElement).value
  emit('change')
}
function toggle(name: 'dtr' | 'rts', event: Event) {
  props.model[name] = (event.target as HTMLInputElement).checked
  emit('change')
}
</script>

<template>
  <div class="fields" :class="{ tcpFields: protocol === 'TCP' }">
    <div class="tcpRole segment" role="group" :aria-label="protocol + ' 模式'">
      <button type="button" data-role="client" :aria-pressed="!slaveMode"
        :class="{ chosen: !slaveMode }" :disabled="locked" @click="setRole('client')">{{ protocol }} 主站</button>
      <button type="button" data-role="slave" :aria-pressed="slaveMode"
        :class="{ chosen: slaveMode }" :disabled="locked" @click="setRole('slave')">{{ protocol }} 从站</button>
    </div>
    <label v-for="field in fields" :key="field.key" :style="{ '--w': field.width + 'px' }">{{ field.title }}
      <select v-if="field.list" :id="prefix + field.key" :value="model[field.key]" :disabled="locked"
        :aria-invalid="invalid === field.key || undefined"
        @focus="(field.key === 'serial' || field.key === 'localIp') && emit('refresh')" @change="update(field.key, $event)">
        <option v-if="field.key === 'serial' && !model.serial" value="" disabled>{{ ports.length ? '请选择' : '未检测到串口' }}</option>
        <option v-for="v of field.list" :key="v.value" :value="v.value">{{ v.label }}</option>
      </select>
      <input v-else :id="prefix + field.key" :value="model[field.key]" :placeholder="field.placeholder" autocomplete="off"
        :disabled="locked" :aria-invalid="invalid === field.key || undefined" @input="update(field.key, $event)">
    </label>
    <div v-if="protocol === 'RTU'" class="serialSignals">
      <label class="signalFlag"><input type="checkbox" :id="prefix + 'dtr'" :checked="model.dtr" :disabled="locked"
        @change="toggle('dtr', $event)">DTR</label>
      <label class="signalFlag"><input type="checkbox" :id="prefix + 'rts'" :checked="model.rts" :disabled="locked"
        @change="toggle('rts', $event)">RTS</label>
    </div>
    <div v-if="slaveMode" class="slaveConfigGrid">
      <label v-for="field in slaveFields" :key="field.key">{{ field.title }}
        <input :id="prefix + field.key" :value="model[field.key]" :placeholder="field.placeholder" autocomplete="off"
          :disabled="locked" :aria-invalid="invalid === field.key || undefined" @input="update(field.key, $event)">
      </label>
    </div>
    <slot />
  </div>
</template>
