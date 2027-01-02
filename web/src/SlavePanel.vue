<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { SlaveArea, SlaveResponseMode } from './bridge'
import { describe, type Controller, type Session } from './model'
import PanelGrip from './PanelGrip.vue'
import Icon from './Icon.vue'

const props = defineProps<{ s: Session, controller: Controller }>()
const emit = defineEmits<{ edited: [], notice: [text: string] }>()
const s = props.s

type RegFormat = 'U16' | 'I16' | 'HEX'
const areas: { id: SlaveArea, label: string, bit: boolean, plcPrefix: string }[] = [
  { id: 'coils', label: '线圈', bit: true, plcPrefix: '0x' },
  { id: 'discreteInputs', label: '离散输入', bit: true, plcPrefix: '1x' },
  { id: 'holdingRegisters', label: '保持寄存器', bit: false, plcPrefix: '4x' },
  { id: 'inputRegisters', label: '输入寄存器', bit: false, plcPrefix: '3x' },
]
const responseModes: { id: SlaveResponseMode, label: string }[] = [
  { id: 'Normal', label: '正常' },
  { id: 'Silent', label: '不回复' },
  { id: 'Delay', label: '延迟回复' },
  { id: 'Busy', label: '返回异常 06 Busy' },
]

const area = ref<SlaveArea>('holdingRegisters')
const format = ref<RegFormat>('U16')
const search = ref('')
const error = ref('')
const busy = ref(false)
const displayOpen = ref(false)
const drafts = ref<Record<number, string>>({})
const aliasDrafts = ref<Record<number, string>>({})
const responseDelayDraft = ref(String(s.params.slaveResponse.delayMilliseconds))

onMounted(() => {
  if (!s.slave) void props.controller.syncSlaveConfig(s).catch(e => error.value = describe(e))
  measureTable()
  if (tableEl.value) {
    resizeObserver = new ResizeObserver(measureTable)
    resizeObserver.observe(tableEl.value)
  }
})
onBeforeUnmount(() => resizeObserver?.disconnect())

const activeMeta = computed(() => areas.find(a => a.id === area.value) ?? areas[2])
const activeWindow = computed(() => s.slave?.areas?.[area.value] ?? { start: 0, quantity: 0 })
const values = computed<(boolean | number)[]>(() => s.slave ? s.slave[area.value] : [])
const rowCount = computed(() => {
  if (s.params.slaveRows === 'fit') return Math.max(1, values.value.length)
  const n = Number(s.params.slaveRows)
  return Number.isFinite(n) && n > 0 ? n : 20
})
const aliasMap = computed(() => {
  const map = new Map<number, string>()
  for (const item of s.params.slaveAliases ?? [])
    if (item.area === area.value) map.set(item.address, item.alias)
  return map
})
type RowItem = { offset: number, address: number, value: boolean | number, changed: boolean, alias: string }
type SheetRowItem = RowItem & { slot: number }
const rows = computed<RowItem[]>(() => {
  const list = values.value
  const start = activeWindow.value.start
  const q = search.value.trim().toLowerCase()
  const out: RowItem[] = []
  for (let i = 0; i < list.length; i++) {
    const address = start + i
    const alias = aliasMap.value.get(address) ?? ''
    const hexAddr = '0x' + address.toString(16).toUpperCase().padStart(4, '0')
    const plcAddr = displayAddress(address)
    const windowAddr = displayWindowAddress(address)
    if (q && !String(address).includes(q) && !plcAddr.toLowerCase().includes(q) &&
        !windowAddr.toLowerCase().includes(q) && !hexAddr.toLowerCase().includes(q) && !alias.toLowerCase().includes(q)) continue
    out.push({
      offset: i,
      address,
      value: list[i],
      changed: !!s.slaveChanged[`${area.value}:${address}`],
      alias,
    })
  }
  return out
})
const groups = computed(() => {
  const size = rowCount.value
  const out: { key: string, startAddress: number, rows: SheetRowItem[] }[] = []
  for (let i = 0; i < rows.value.length; i += size) {
    const chunk = rows.value.slice(i, i + size)
    out.push({
      key: String(i / size),
      startAddress: chunk[0]?.address ?? activeWindow.value.start,
      rows: chunk.map((row, slot) => ({ ...row, slot })),
    })
  }
  return out
})

const tableEl = ref<HTMLElement>()
const scrollLeft = ref(0)
const scrollTop = ref(0)
const viewportWidth = ref(1200)
const viewportHeight = ref(320)
const groupWidth = computed(() => 34 +
  (s.params.slaveHideAlias ? 0 : 128) +
  (s.params.slaveAddressInCell ? 164 : 112))
const sheetWidth = computed(() => Math.max(groups.value.length * groupWidth.value, viewportWidth.value))
const sheetHeight = computed(() => (Math.min(rowCount.value, Math.max(1, rows.value.length)) + 1) * 25)
const visibleGroups = computed(() => {
  const width = groupWidth.value
  const first = Math.max(0, Math.floor(scrollLeft.value / width) - 2)
  const last = Math.min(groups.value.length, Math.ceil((scrollLeft.value + viewportWidth.value) / width) + 2)
  return groups.value.slice(first, last).map((group, index) => ({
    ...group,
    left: (first + index) * width,
  }))
})
let resizeObserver: ResizeObserver | undefined
function measureTable() {
  if (!tableEl.value) return
  viewportWidth.value = tableEl.value.clientWidth || 1200
  viewportHeight.value = tableEl.value.clientHeight || 320
  scrollLeft.value = tableEl.value.scrollLeft
  scrollTop.value = tableEl.value.scrollTop
}
function onTableScroll(event: Event) {
  const target = event.target as HTMLElement
  scrollLeft.value = target.scrollLeft
  scrollTop.value = target.scrollTop
}
function onDisplayToggle(event: Event) {
  displayOpen.value = (event.target as HTMLElement).matches(':popover-open')
}
function moveCell(address: number, delta: number) {
  const index = rows.value.findIndex(row => row.address === address)
  const target = rows.value[index + delta]
  if (!target) return
  const selector = activeMeta.value.bit
    ? `[data-slave-toggle="${target.address}"]`
    : `[data-slave-input="${target.address}"]`
  const el = tableEl.value?.querySelector<HTMLElement>(selector)
  if (!el) return
  el.focus({ preventScroll: true })
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  if (el instanceof HTMLInputElement) el.select()
}
function caretShouldMoveInInput(input: HTMLInputElement, key: string) {
  const start = input.selectionStart ?? 0
  const end = input.selectionEnd ?? start
  if (input.value && start === 0 && end === input.value.length) return false
  if (start !== end) return true
  return key === 'ArrowLeft' ? start > 0 : start < input.value.length
}
function onCellKeydown(address: number, event: KeyboardEvent, current?: number) {
  const control = event.target as HTMLElement
  if (event.key === 'Escape') {
    event.preventDefault()
    if (current !== undefined) {
      delete drafts.value[address]
      const input = control as HTMLInputElement
      input.value = formatRegister(current)
    }
    control.blur()
    return
  }
  if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') &&
      control instanceof HTMLInputElement && caretShouldMoveInInput(control, event.key)) return
  const delta = event.key === 'ArrowUp' ? -1
    : event.key === 'ArrowDown' ? 1
      : event.key === 'ArrowLeft' ? -rowCount.value
        : event.key === 'ArrowRight' ? rowCount.value
          : 0
  if (!delta) return
  event.preventDefault()
  moveCell(address, delta)
}
const visibleRowFirst = computed(() => Math.max(0, Math.floor(scrollTop.value / 25) - 4))
const visibleRowEnd = computed(() => Math.ceil((scrollTop.value + viewportHeight.value) / 25) + 4)
function visibleRows(rows: SheetRowItem[]) {
  return rows.slice(Math.min(visibleRowFirst.value, rows.length), Math.min(visibleRowEnd.value, rows.length))
}

watch([area, format], () => {
  drafts.value = {}
  aliasDrafts.value = {}
})

function displayAddress(address: number) {
  if (!s.params.slavePlcAddresses) return String(address)
  return activeMeta.value.plcPrefix[0] + String(address + 1).padStart(4, '0')
}
function displayRowIndex(row: SheetRowItem) {
  return row.offset % rowCount.value + (s.params.slavePlcAddresses ? 1 : 0)
}
function displayWindowAddress(address: number) {
  if (!s.params.slavePlcAddresses) return String(address).padStart(5, '0')
  return activeMeta.value.plcPrefix + String(address).padStart(4, '0')
}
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
function clearSearch() {
  search.value = ''
}
function onInput(address: number, event: Event) {
  error.value = ''
  drafts.value[address] = (event.target as HTMLInputElement).value
}
async function commitRegister(address: number) {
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

function displayAlias(address: number, alias: string) {
  return address in aliasDrafts.value ? aliasDrafts.value[address] : alias
}
function onAliasInput(address: number, event: Event) {
  aliasDrafts.value[address] = (event.target as HTMLInputElement).value
}
function commitAlias(address: number) {
  if (!(address in aliasDrafts.value)) return
  const alias = aliasDrafts.value[address].trim().slice(0, 60)
  delete aliasDrafts.value[address]
  if (alias === (aliasMap.value.get(address) ?? '')) return
  const key = `${area.value}:${address}`
  const next = (s.params.slaveAliases ?? []).filter(item => `${item.area}:${item.address}` !== key)
  if (alias) next.push({ area: area.value, address, alias })
  next.sort((a, b) => a.area.localeCompare(b.area) || a.address - b.address)
  s.params.slaveAliases = next
  emit('edited')
}

let savingResponse = false
let responseQueued = false
async function saveResponse() {
  if (s.params.slaveResponse.mode === 'Delay') {
    const text = String(responseDelayDraft.value ?? '').trim()
    const delay = Number(text)
    if (!text || !Number.isInteger(delay) || delay < 0 || delay > 10000) {
      error.value = '延迟回复范围为 0 至 10000 毫秒'
      return
    }
    s.params.slaveResponse.delayMilliseconds = delay
  }
  if (savingResponse) { responseQueued = true; return }
  savingResponse = true
  error.value = ''
  try {
    do {
      responseQueued = false
      await props.controller.syncSlaveResponse(s)
    } while (responseQueued)
    emit('edited')
  } catch (e) {
    error.value = describe(e)
  } finally {
    savingResponse = false
  }
}
function saveViewOption() {
  emit('edited')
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
      :min="220" :max="680" :initial="560" />
    <div class="bar slaveBar">
      <div class="segment" role="tablist" aria-label="从站数据区">
        <button v-for="item in areas" :key="item.id" type="button" role="tab"
          :data-area="item.id" :aria-selected="area === item.id" :class="{ chosen: area === item.id }"
          :aria-label="`${item.label}，${s.slave?.areas?.[item.id]?.quantity ?? 0} 项`"
          :data-tip="`${item.label} ${s.slave?.areas?.[item.id]?.quantity ?? 0} 项`"
          @click="area = item.id; error = ''">
          {{ item.label }}
        </button>
      </div>
      <div class="tools slaveTools">
        <span class="slaveBadge mono" id="slaveUnitBadge">站号 {{ s.slave?.unitId ?? s.params.slaveUnitId }}</span>
        <div class="toolCluster" role="group" aria-label="表格布局">
          <label class="toolField">行数
            <select id="slaveRows" v-model="s.params.slaveRows" aria-label="每列行数" @change="saveViewOption">
              <option value="10">10</option>
              <option value="20">20</option>
              <option value="50">50</option>
              <option value="100">100</option>
              <option value="fit">按数量自适应</option>
            </select>
          </label>
          <select v-if="!activeMeta.bit" id="slaveFormat" v-model="format" aria-label="寄存器显示格式">
            <option value="U16">无符号 (U16)</option>
            <option value="I16">有符号 (I16)</option>
            <option value="HEX">十六进制 (HEX)</option>
          </select>
        </div>
        <label class="slaveSearch"><Icon name="search" />
          <input id="slaveAddrSearch" v-model="search" type="search" placeholder="搜索地址或名称" aria-label="搜索地址或名称">
        </label>
        <button id="slaveDisplayButton" type="button" class="lite displayButton" popovertarget="slaveDisplayMenu"
          aria-haspopup="dialog" aria-controls="slaveDisplayMenu" :aria-expanded="displayOpen" data-tip="表格显示选项">
          <Icon name="options" />显示
        </button>
        <div class="responseCluster" role="group" aria-label="响应故障">
          <span class="responseLabel">响应故障</span>
          <select id="responseMode" v-model="s.params.slaveResponse.mode" aria-label="响应故障" @change="saveResponse">
            <option v-for="mode in responseModes" :key="mode.id" :value="mode.id">{{ mode.label }}</option>
          </select>
          <label v-if="s.params.slaveResponse.mode === 'Delay'" class="delayField">毫秒
            <input id="responseDelay" type="number" min="0" max="10000" v-model="responseDelayDraft" @blur="saveResponse" @keydown.enter.prevent="saveResponse">
          </label>
        </div>
        <button id="slaveReset" type="button" class="lite" :disabled="busy || !s.slave"
          data-tip="恢复为当前会话保存的初始值" @click="reset"><Icon name="reset" />恢复初始值</button>
      </div>
    </div>
    <div id="slaveDisplayMenu" popover="auto" role="dialog" aria-label="表格显示选项" @toggle="onDisplayToggle">
      <strong>表格显示</strong>
      <label class="checkOption"><input id="hideAliasColumns" type="checkbox" v-model="s.params.slaveHideAlias" @change="saveViewOption">隐藏名称列</label>
      <label class="checkOption"><input id="plcAddresses" type="checkbox" v-model="s.params.slavePlcAddresses" @change="saveViewOption">PLC 地址（从 1 开始）</label>
      <label class="checkOption"><input id="addressInCell" type="checkbox" v-model="s.params.slaveAddressInCell" @change="saveViewOption">单元格显示地址</label>
      <small>值单元格支持方向键移动，Enter 提交，Esc 放弃。</small>
    </div>
    <div v-if="error" id="slaveError" class="bad slaveError" role="alert">{{ error }}</div>
    <div id="slaveTable" ref="tableEl" class="slaveTable" role="region" :aria-label="activeMeta.label + '数据表'" @scroll.passive="onTableScroll">
      <div v-if="!s.slave" class="empty">正在加载从站数据表…</div>
      <div v-else-if="!rows.length" class="empty slaveEmpty">
        <template v-if="search.trim()">
          <strong>没有找到匹配的地址或名称</strong>
          <p>当前搜索：{{ search.trim() }}</p>
          <button id="clearSlaveSearch" type="button" class="lite" @click="clearSearch">清除搜索</button>
        </template>
        <template v-else>当前数据区没有数据</template>
      </div>
      <div v-else class="slaveSheet" :class="{ hideAlias: s.params.slaveHideAlias, addressInCell: s.params.slaveAddressInCell }" role="grid" :data-rows-per-group="rowCount"
        :style="{ width: sheetWidth + 'px', height: sheetHeight + 'px' }">
        <div v-for="group in visibleGroups" :key="group.key" class="sheetGroup" role="rowgroup" :style="{ left: group.left + 'px' }">
          <div class="sheetHead" role="row">
            <span class="rowIndex" role="columnheader"></span>
            <span v-if="!s.params.slaveHideAlias" class="aliasHead" role="columnheader">名称</span>
            <span class="valueHead" role="columnheader">{{ displayWindowAddress(group.startAddress) }}</span>
          </div>
          <div class="sheetRows">
            <div v-for="row in visibleRows(group.rows)" :key="row.address" class="sheetRow mono" role="row"
              :class="{ masterUpdated: row.changed }" :data-slave-addr="row.address" :style="{ top: row.slot * 25 + 'px' }">
              <span class="rowIndex" role="rowheader">{{ displayRowIndex(row) }}</span>
              <input v-if="!s.params.slaveHideAlias" class="aliasInput" :data-slave-alias="row.address"
                :aria-label="`地址 ${row.address} 名称`" :value="displayAlias(row.address, row.alias)"
                placeholder="名称" autocomplete="off" spellcheck="false" maxlength="60"
                @input="onAliasInput(row.address, $event)"
                @blur="commitAlias(row.address)"
                @keydown.enter.prevent="commitAlias(row.address)">
              <div class="valueCell">
                <span v-if="s.params.slaveAddressInCell" class="valueAddress">{{ displayAddress(row.address) }} =</span>
                <button v-if="activeMeta.bit" type="button" class="bitToggle"
                  :class="{ on: Boolean(row.value) }" :aria-pressed="Boolean(row.value)"
                  :data-slave-toggle="row.address" :disabled="busy"
                  @click="toggleBit(row.address, Boolean(row.value))"
                  @keydown="onCellKeydown(row.address, $event)">
                  {{ row.value ? '1 开' : '0 关' }}
                </button>
                <input v-else class="regInput mono" :data-slave-input="row.address"
                  :aria-label="`${activeMeta.label} 地址 ${row.address}`"
                  :value="displayValue(row.address, Number(row.value))" :disabled="busy"
                  autocomplete="off" spellcheck="false"
                  @input="onInput(row.address, $event)"
                  @blur="commitRegister(row.address)"
                  @keydown.enter.prevent="commitRegister(row.address)"
                  @keydown="onCellKeydown(row.address, $event, Number(row.value))">
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
