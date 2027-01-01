<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { SlaveArea, SlaveDataArea, SlaveDataRule, SlaveDataRuleKind, SlaveResponseMode } from './bridge'
import { describe, type Controller, type Session } from './model'
import PanelGrip from './PanelGrip.vue'
import Icon from './Icon.vue'

const props = defineProps<{ s: Session, controller: Controller }>()
const emit = defineEmits<{ edited: [], notice: [text: string] }>()
const s = props.s

type RegFormat = 'U16' | 'I16' | 'HEX'
const areas: { id: SlaveArea, label: string, codes: string, bit: boolean }[] = [
  { id: 'coils', label: '线圈', codes: '01/05/0F', bit: true },
  { id: 'discreteInputs', label: '离散输入', codes: '02', bit: true },
  { id: 'holdingRegisters', label: '保持寄存器', codes: '03/06/10', bit: false },
  { id: 'inputRegisters', label: '输入寄存器', codes: '04', bit: false },
]

const area = ref<SlaveArea>('holdingRegisters')
const format = ref<RegFormat>('U16')
const search = ref('')
const error = ref('')
const busy = ref(false)
const drafts = ref<Record<number, string>>({})
const policyOpen = ref(false)

onMounted(() => {
  if (!s.slave) void props.controller.syncSlaveConfig(s).catch(e => error.value = describe(e))
})

const activeMeta = computed(() => areas.find(a => a.id === area.value) ?? areas[2])
const values = computed<(boolean | number)[]>(() => s.slave ? s.slave[area.value] : [])
const rows = computed(() => {
  const list = values.value
  const q = search.value.trim().toLowerCase()
  const out: { address: number, hexAddr: string, value: boolean | number, changed: boolean }[] = []
  for (let i = 0; i < list.length; i++) {
    const hexAddr = '0x' + i.toString(16).toUpperCase().padStart(4, '0')
    if (q && !String(i).includes(q) && !hexAddr.toLowerCase().includes(q)) continue
    out.push({
      address: i,
      hexAddr,
      value: list[i],
      changed: !!s.slaveChanged[`${area.value}:${i}`],
    })
  }
  return out
})

watch([area, format, () => s.slave], () => {
  drafts.value = {}
})

function formatRegister(v: number) {
  if (format.value === 'I16') return String(v > 32767 ? v - 65536 : v)
  if (format.value === 'HEX') return '0x' + v.toString(16).toUpperCase().padStart(4, '0')
  return String(v)
}

function parseRegister(text: string): number | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  if (format.value === 'HEX' || /^0x/i.test(trimmed)) {
    const raw = trimmed.replace(/^0x/i, '')
    if (!/^[0-9a-fA-F]{1,4}$/.test(raw)) return null
    return parseInt(raw, 16)
  }
  if (format.value === 'I16') {
    if (!/^-?\d+$/.test(trimmed)) return null
    const n = Number(trimmed)
    if (n < -32768 || n > 32767) return null
    return n < 0 ? n + 65536 : n
  }
  if (!/^\d+$/.test(trimmed)) return null
  const n = Number(trimmed)
  return n >= 0 && n <= 65535 ? n : null
}

function displayValue(address: number, value: number) {
  return address in drafts.value ? drafts.value[address] : formatRegister(value)
}

function onInput(address: number, event: Event) {
  error.value = ''
  drafts.value[address] = (event.target as HTMLInputElement).value
}

async function commitRegister(address: number, current: number) {
  if (!(address in drafts.value)) return
  const text = drafts.value[address]
  delete drafts.value[address]
  const parsed = parseRegister(text)
  if (parsed === null) {
    error.value = format.value === 'I16'
      ? `地址 ${address} 需要 -32768 至 32767 的整数`
      : format.value === 'HEX'
        ? `地址 ${address} 需要 0000 至 FFFF 的十六进制值`
        : `地址 ${address} 需要 0 至 65535 的整数`
    return
  }
  if (parsed === current) return
  error.value = ''
  busy.value = true
  try {
    await props.controller.editSlaveValues(s, [{ area: area.value, address, value: parsed }], true)
    delete s.slaveChanged[`${area.value}:${address}`]
    emit('edited')
  } catch (e) {
    error.value = describe(e)
  } finally {
    busy.value = false
  }
}

async function toggleBit(address: number, current: boolean) {
  if (busy.value) return
  error.value = ''
  busy.value = true
  try {
    await props.controller.editSlaveValues(s, [{ area: area.value, address, value: current ? 0 : 1 }], true)
    delete s.slaveChanged[`${area.value}:${address}`]
    emit('edited')
  } catch (e) {
    error.value = describe(e)
  } finally {
    busy.value = false
  }
}

const dataAreas: { id: SlaveDataArea, label: string, bit: boolean }[] = [
  { id: 'Coils', label: '线圈', bit: true },
  { id: 'DiscreteInputs', label: '离散输入', bit: true },
  { id: 'HoldingRegisters', label: '保持寄存器', bit: false },
  { id: 'InputRegisters', label: '输入寄存器', bit: false },
]
const responseModes: { id: SlaveResponseMode, label: string }[] = [
  { id: 'Normal', label: '正常' },
  { id: 'Delay', label: '人工延迟' },
  { id: 'Silent', label: '静默不回复' },
  { id: 'Exception', label: '固定异常码' },
]
const bitKinds: [SlaveDataRuleKind, string][] = [['Toggle', '周期翻转'], ['Random', '随机']]
const registerKinds: [SlaveDataRuleKind, string][] = [['Increment', '递增加回绕'], ['Random', '随机']]
const isBitRule = (rule: SlaveDataRule) => rule.area === 'Coils' || rule.area === 'DiscreteInputs'
const kindOptions = (rule: SlaveDataRule) => isBitRule(rule) ? bitKinds : registerKinds
function normalizeRule(rule: SlaveDataRule) {
  const kinds = kindOptions(rule)
  if (!kinds.some(([kind]) => kind === rule.kind)) rule.kind = kinds[0][0]
  if (rule.endAddress < rule.startAddress) rule.endAddress = rule.startAddress
}
function togglePolicy() {
  policyOpen.value = !policyOpen.value
  if (policyOpen.value && s.slaveHeight < 390) s.slaveHeight = 390
}
function addRule() {
  const ruleArea = area.value === 'coils' ? 'Coils' : area.value === 'discreteInputs' ? 'DiscreteInputs'
    : area.value === 'inputRegisters' ? 'InputRegisters' : 'HoldingRegisters'
  const bit = ruleArea === 'Coils' || ruleArea === 'DiscreteInputs'
  s.params.slaveDataRules.push({
    area: ruleArea, startAddress: 0, endAddress: Math.min(9, Math.max(0, values.value.length - 1)),
    kind: bit ? 'Toggle' : 'Increment', intervalMs: 1000, step: 1,
    minValue: 0, maxValue: bit ? 1 : 65535, seed: 1,
  })
  void savePolicy()
}
function removeRule(index: number) {
  s.params.slaveDataRules.splice(index, 1)
  void savePolicy()
}
let savingPolicy = false
let policyQueued = false
async function savePolicy() {
  if (savingPolicy) { policyQueued = true; return }
  savingPolicy = true
  error.value = ''
  try {
    do {
      policyQueued = false
      for (const rule of s.params.slaveDataRules) normalizeRule(rule)
      await props.controller.syncSlavePolicy(s)
    } while (policyQueued)
    emit('edited')
  } catch (e) {
    error.value = describe(e)
  } finally {
    savingPolicy = false
  }
}

async function reset() {
  if (busy.value) return
  error.value = ''
  busy.value = true
  try {
    await props.controller.resetSlave(s)
    drafts.value = {}
    emit('notice', '已恢复从站初始值')
  } catch (e) {
    error.value = describe(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section id="slavePanel" :style="{ '--slave-height': s.slaveHeight + 'px' }">
    <PanelGrip id="slaveGrip" v-model="s.slaveHeight" aria-label="调整从站数据表高度" aria-controls="slaveTable"
      :min="160" :max="520" :initial="260" reverse />
    <div class="bar slaveBar">
      <div class="segment" role="tablist" aria-label="从站数据区">
        <button v-for="item in areas" :key="item.id" type="button" role="tab"
          :data-area="item.id" :aria-selected="area === item.id" :class="{ chosen: area === item.id }"
          @click="area = item.id; error = ''">
          {{ item.label }}<small class="areaCount">{{ s.slave ? s.slave[item.id].length : 0 }}</small>
        </button>
      </div>
      <div class="tools slaveTools">
        <span class="slaveBadge mono" id="slaveUnitBadge">站号 #{{ s.slave?.unitId ?? s.params.slaveUnitId }}</span>
        <select v-if="!activeMeta.bit" id="slaveFormat" v-model="format" aria-label="寄存器显示格式">
          <option value="U16">无符号 (U16)</option>
          <option value="I16">有符号 (I16)</option>
          <option value="HEX">十六进制 (HEX)</option>
        </select>
        <label class="slaveSearch"><Icon name="search" />
          <input id="slaveAddrSearch" v-model="search" type="search" placeholder="按地址筛选" aria-label="按地址筛选">
        </label>
        <button id="slavePolicyToggle" type="button" class="lite" :aria-expanded="policyOpen"
          @click="togglePolicy"><Icon name="options" />策略</button>
        <button id="slaveReset" type="button" class="lite" :disabled="busy || !s.slave"
          data-tip="恢复为当前会话保存的初始值" @click="reset"><Icon name="reset" />重置</button>
      </div>
    </div>
    <div v-if="error" id="slaveError" class="bad slaveError" role="alert">{{ error }}</div>
    <div v-if="policyOpen" id="slavePolicy" class="slavePolicy">
      <div class="responsePolicy">
        <label>响应策略
          <select id="responseMode" v-model="s.params.slaveResponse.mode" @change="savePolicy">
            <option v-for="mode in responseModes" :key="mode.id" :value="mode.id">{{ mode.label }}</option>
          </select>
        </label>
        <label v-if="s.params.slaveResponse.mode === 'Delay'">延迟（毫秒）
          <input id="responseDelay" type="number" min="0" max="10000" v-model.number="s.params.slaveResponse.delayMilliseconds" @change="savePolicy">
        </label>
        <label v-if="s.params.slaveResponse.mode === 'Exception'">异常码
          <input id="responseException" type="number" min="1" max="11" v-model.number="s.params.slaveResponse.exceptionCode" @change="savePolicy">
        </label>
        <label class="policyCheck"><input id="writeProtect" type="checkbox" v-model="s.params.slaveResponse.writeProtect" @change="savePolicy">写保护</label>
      </div>
      <div class="ruleHead">
        <strong>数据变化策略</strong>
        <button id="addDataRule" type="button" class="lite" @click="addRule"><Icon name="plus" />添加规则</button>
      </div>
      <div v-if="!s.params.slaveDataRules.length" class="empty policyEmpty">未配置变化规则，从站数据保持静态</div>
      <div v-for="(rule, index) in s.params.slaveDataRules" :key="index" class="ruleRow" :data-rule="index">
        <select v-model="rule.area" aria-label="数据区" @change="normalizeRule(rule); savePolicy()">
          <option v-for="item in dataAreas" :key="item.id" :value="item.id">{{ item.label }}</option>
        </select>
        <select v-model="rule.kind" aria-label="变化方式" @change="savePolicy">
          <option v-for="[kind, label] in kindOptions(rule)" :key="kind" :value="kind">{{ label }}</option>
        </select>
        <label>起始<input type="number" min="0" max="65535" v-model.number="rule.startAddress" @change="normalizeRule(rule); savePolicy()"></label>
        <label>结束<input type="number" min="0" max="65535" v-model.number="rule.endAddress" @change="normalizeRule(rule); savePolicy()"></label>
        <label>间隔 ms<input type="number" min="50" max="60000" v-model.number="rule.intervalMs" @change="savePolicy()"></label>
        <label v-if="rule.kind === 'Increment'">步长<input type="number" min="1" max="65535" v-model.number="rule.step" @change="savePolicy()"></label>
        <template v-if="!isBitRule(rule)">
          <label>下限<input type="number" min="0" max="65535" v-model.number="rule.minValue" @change="savePolicy()"></label>
          <label>上限<input type="number" min="0" max="65535" v-model.number="rule.maxValue" @change="savePolicy()"></label>
        </template>
        <button type="button" class="lite dangerBtn" :aria-label="'删除规则 ' + (index + 1)" @click="removeRule(index)"><Icon name="trash" /></button>
      </div>
    </div>
    <div id="slaveTable" class="slaveTable" role="region" :aria-label="activeMeta.label + '数据表'">
      <div v-if="!s.slave" class="empty">正在加载从站数据表…</div>
      <div v-else-if="!rows.length" class="empty">无匹配地址</div>
      <div v-else class="slaveGrid" :class="{ bitGrid: activeMeta.bit }">
        <div v-for="row in rows" :key="row.address" class="slaveCell mono"
          :class="{ masterUpdated: row.changed }" :data-slave-addr="row.address">
          <span class="cellAddr" :title="row.hexAddr">{{ row.address }}<small>{{ row.hexAddr }}</small></span>
          <button v-if="activeMeta.bit" type="button" class="bitToggle"
            :class="{ on: Boolean(row.value) }" :aria-pressed="Boolean(row.value)"
            :data-slave-toggle="row.address" :disabled="busy"
            @click="toggleBit(row.address, Boolean(row.value))">
            {{ row.value ? '1 (ON)' : '0 (OFF)' }}
          </button>
          <input v-else class="regInput mono" :data-slave-input="row.address"
            :aria-label="`${activeMeta.label} 地址 ${row.address}`"
            :value="displayValue(row.address, Number(row.value))" :disabled="busy"
            autocomplete="off" spellcheck="false"
            @input="onInput(row.address, $event)"
            @blur="commitRegister(row.address, Number(row.value))"
            @keydown.enter.prevent="commitRegister(row.address, Number(row.value))">
        </div>
      </div>
    </div>
  </section>
</template>
