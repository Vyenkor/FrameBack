<script setup lang="ts">
import { ref } from 'vue'
import { byteOrders, dataTypes } from './dataTypes'
import { monitorTypes, newVariable, startMonitor, stopMonitor, variableIssue, type MonitorVariable } from './monitor'
import type { Controller, Session } from './model'
import type { MonitorRowConfig } from './library'
import Icon from './Icon.vue'
import MonitorTemplateDialog from './MonitorTemplateDialog.vue'

const props = defineProps<{ s: Session, controller: Controller }>()
const s = props.s
const monitor = s.monitor
const templateDialog = ref(false)

function add() {
  monitor.rows.push(newVariable())
}
function remove(index: number) {
  if (!monitor.running) monitor.rows.splice(index, 1)
}
function toggle() {
  if (monitor.running) stopMonitor(s)
  else startMonitor(s, props.controller)
}
function changeFunction(row: MonitorVariable) {
  const types = monitorTypes(row.fn)
  if (!types.includes(row.type)) row.type = types[0]
}
function issue(row: MonitorVariable) {
  return variableIssue(s, row)
}
function currentRows(): MonitorRowConfig[] {
  return monitor.rows.map(row => ({
    enabled: row.enabled, name: row.name, target: row.target, fn: row.fn, addr: row.addr,
    type: row.type, order: row.order, scale: row.scale, unit: row.unit
  }))
}
function applyTemplate(rows: MonitorRowConfig[], interval: string) {
  if (monitor.running) stopMonitor(s)
  monitor.interval = interval
  monitor.rows = rows.map(config => Object.assign(newVariable(), config, {
    value: '', state: '' as const, changed: false, updated: ''
  }))
}
</script>

<template>
  <div class="monitorPanel">
    <div class="monitorControls">
      <button class="lite" id="addVariable" @click="add"><Icon name="plus" />添加变量</button>
      <button class="lite" id="monitorTemplates" @click="templateDialog = true"><Icon name="folder" />变量表</button>
      <label class="interval">轮询间隔<input id="pollInterval" v-model="monitor.interval" inputmode="numeric" :disabled="monitor.running" aria-label="轮询间隔">毫秒</label>
      <button id="toggleMonitor" class="primary" :class="{ dangerBtn: monitor.running }" :aria-label="monitor.running ? '停止变量监控' : '开始变量监控'" @click="toggle">
        <Icon :name="monitor.running ? 'stop' : 'timer'" />{{ monitor.running ? '停止' : '开始' }}
      </button>
      <span v-if="monitor.error" class="bad" role="alert">{{ monitor.error }}</span>
      <span v-else-if="!s.generation" class="hint">{{ s.protocol === 'TCP' ? '请先连接' : '请先打开串口' }}</span>
    </div>
    <table id="monitorTable">
      <thead><tr>
        <th aria-label="启用"></th><th>名称</th><th>{{ s.protocol === 'TCP' ? '单元' : '站号' }}</th><th>功能</th><th>地址</th><th>类型</th><th>字节序</th><th>比例</th><th>单位</th><th>值</th><th>状态</th><th aria-label="操作"></th>
      </tr></thead>
      <tbody>
        <tr v-for="(row, index) in monitor.rows" :key="row.id" :class="{ changed: row.changed, invalid: issue(row) }">
          <td><input v-model="row.enabled" type="checkbox" :aria-label="'启用 ' + (row.name || '地址 ' + row.addr)"></td>
          <td><input v-model="row.name" class="name" placeholder="变量" :aria-label="'名称 ' + (index + 1)"></td>
          <td><input v-model="row.target" class="num" inputmode="numeric" aria-label="站号或单元标识"></td>
          <td><select v-model="row.fn" aria-label="功能码" @change="changeFunction(row)">
            <option value="1">01 读线圈</option><option value="2">02 读离散输入</option>
            <option value="3">03 读保持寄存器</option><option value="4">04 读输入寄存器</option>
          </select></td>
          <td><input v-model="row.addr" class="num" inputmode="numeric" aria-label="地址"></td>
          <td><select v-model="row.type" aria-label="数据类型"><option v-for="type in monitorTypes(row.fn)" :key="type" :value="type">{{ dataTypes[type] }}</option></select></td>
          <td><select v-model="row.order" aria-label="字节序" :disabled="row.fn === '1' || row.fn === '2'"><option v-for="(label, key) in byteOrders" :key="key" :value="key">{{ label }}</option></select></td>
          <td><input v-model="row.scale" class="num" inputmode="decimal" aria-label="比例"></td>
          <td><input v-model="row.unit" class="unit" aria-label="单位"></td>
          <td class="value mono" :title="row.updated ? '更新时间 ' + row.updated : ''">{{ row.value || '—' }}</td>
          <td><span v-if="row.state" class="tag" :class="row.state === '正常' ? 'ok' : row.state === '等待' ? 'info' : row.state === '超时' ? 'warn' : 'error'">{{ row.state }}</span><span v-else>—</span></td>
          <td><button class="icon" :disabled="monitor.running" :aria-label="'删除 ' + (row.name || '地址 ' + row.addr)" data-tip="删除" @click="remove(index)"><Icon name="trash" /></button></td>
        </tr>
      </tbody>
    </table>
    <MonitorTemplateDialog v-if="templateDialog" :rows="currentRows()" :interval="monitor.interval" @apply="applyTemplate" @close="templateDialog = false" />
  </div>
</template>
