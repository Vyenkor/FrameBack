<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type { LinkEvent } from './bridge'
import { bytesToHex, decodeFormat, formatHexAs, nextFormat } from './conversion'
import { isSlave, type Session } from './model'
import { hideHint } from './ui'
import { getMessageTableState, matchesMessage, matchesRound, orderedRawRows, resetColumnWidth, resolveColumnWidths, setColumnWidth } from './messageTable'
import ByteDiff from './ByteDiff.vue'
import Icon from './Icon.vue'

const props = defineProps<{ s: Session, timerText: string, running: boolean }>()
const emit = defineEmits<{ reuse: [hex: string], save: [hex: string], notice: [text: string, undo?: () => void] }>()
const saveMenu = ref<HTMLElement>()
const saveHex = ref('')
let saveOrigin: HTMLElement | null = null
let saveChosen = false
function showSaveMenu(e: MouseEvent) {
  const target = (e.target as Element).closest<HTMLElement>('[data-row],[data-round]')
  if (!target || state.comparing || !saveMenu.value || isSlave(s)) return
  const selection = window.getSelection()
  if (selection && !selection.isCollapsed && target.contains(selection.anchorNode)) return
  const index = target.dataset.row !== undefined ? Number(target.dataset.row) :
    s.rounds.find(t => t.id === Number(target.dataset.round))?.indices.find(i => s.rows[i].type === 'tx')
  const row = index === undefined ? undefined : s.rows[index]
  if (row?.type !== 'tx' || !row.hex) return
  e.preventDefault()
  saveHex.value = row.hex
  saveOrigin = document.activeElement instanceof HTMLElement ? document.activeElement : target
  saveChosen = false
  const menu = saveMenu.value
  const rect = target.getBoundingClientRect()
  menu.style.left = Math.max(4, Math.min(e.clientX || rect.left, innerWidth - 158)) + 'px'
  menu.style.top = Math.max(4, Math.min(e.clientY || rect.bottom, innerHeight - 54)) + 'px'
  menu.showPopover()
  menu.querySelector('button')?.focus()
}
function onSaveToggle(e: Event) {
  const toggle = e as ToggleEvent
  if (toggle.newState === 'closed' && !saveChosen) {
    saveOrigin?.focus({ preventScroll: true })
    saveOrigin = null
  }
}
function chooseSave() {
  saveChosen = true
  saveMenu.value?.hidePopover()
  emit('save', saveHex.value)
}
const s = props.s
const state = reactive(getMessageTableState(s))
const records = ref<HTMLElement>()
const grid = ref<HTMLElement>()
import RoundRow from './RoundRow.vue'
import WireBytes from './WireBytes.vue'
import { code, fnName, size, csv, metrics, type Round } from './transactions'
import { minimum, roundWidths, roundLayout, changeRoundWidth } from './columnLayout'
const raw = computed(()=>state.raw || state.comparing)
const filtered = computed(()=>!!(state.search || (raw.value ? state.filters.some(Boolean) : state.fc || state.outcome)))
const metricsLabel = computed(() => state.metricsOpen ? '收起通讯统计' : '展开通讯统计')
const stats = computed(()=>metrics(s.rounds))
const last = computed(()=>s.rounds.at(-1)?.state)
const counters = computed<[string,string|number,string?][]>(()=>[
  ['事务',stats.value.total],['成功率',stats.value.rate],['平均耗时',stats.value.avg],
  ['正常',stats.value.ok,'green'],['异常',stats.value.errors,'red'],['超时',stats.value.timeout,'amber']
])
const volume = computed(()=>s.rows.reduce((a,r)=>{
  if (r.type==='tx'||r.type==='rx') a[r.type]+=size(r)
  return a
},{tx:0,rx:0}))
const codes = computed(()=>[...new Set([1,2,3,4,5,6,...(isSlave(s)?[15,16]:[]),...s.rounds.flatMap(t=>t.fn==null?[]:[t.fn])])])
const matches = (t:Round,row:LinkEvent) => matchesRound(state,t,row)
const visibleRounds = computed(()=>filtered.value?s.rounds.filter(t=>t.indices.some(i=>matches(t,s.rows[i]))):s.rounds)
const visibleRows = computed(()=>raw.value
  ? orderedRawRows(s.rounds,s.rows,(t,row)=>!filtered.value||matches(t,row))
  : visibleRounds.value.flatMap(t=>t.indices.filter(i=>!filtered.value||matches(t,s.rows[i])).map(index=>({t,row:s.rows[index],index}))))
const comparable = computed(()=>{
  let count=0
  for(const t of visibleRounds.value) for(const i of t.indices) if(s.rows[i].hex && (!filtered.value || matches(t,s.rows[i])) && ++count===2)return true
  return false
})
watch(()=>[state.fc,state.outcome,state.search,...state.filters,s.rows.length],()=>{
  if(state.picked.length)state.picked=state.picked.filter(i=>visibleRows.value.some(r=>r.index===i))
})
function view(frames:boolean) {
  state.raw=frames
  state.comparing=false
  state.picked=[]
  closeFilter()
}
function exportLog() {
  const lines=raw.value?visibleRows.value:visibleRounds.value.flatMap(t=>t.indices.map(i=>({t,row:s.rows[i]})))
  if(!lines.length)return
  const url=URL.createObjectURL(new Blob([csv(lines)],{type:'text/csv;charset=utf-8'}))
  const a=document.createElement('a')
  a.href=url
  a.download='FrameBack-'+Date.now()+'.csv'
  a.click()
  setTimeout(()=>URL.revokeObjectURL(url),30000)
}
function clearLog() {
  if(s.busy||props.running||!s.rows.length)return
  const {rows,rounds,tx,rx,series,result,resultNote,nextRound}=s
  s.rows=[]
  s.rounds=[]
  s.nextRound=0
  s.tx=s.rx=0
  s.series=null
  s.result=''
  s.resultNote=''
  s.follow=true
  s.unread=false
  view(state.raw)
  clearFilters(true)
  emit('notice','已清空报文',()=>{
    for(const t of s.rounds) {
      t.id+=nextRound
      t.indices=t.indices.map(i=>i+rows.length)
    }
    if(!s.rounds.length && !s.busy && !s.series) Object.assign(s,{series,result,resultNote})
    s.rows=rows.concat(s.rows)
    s.rounds=rounds.concat(s.rounds)
    s.nextRound=nextRound+s.rounds.length-rounds.length
    s.tx+=tx
    s.rx+=rx
    state.picked=[]
    emit('notice','已恢复报文')
  })
}
// Keep source indexes stable for filtering, comparison and selection. Each
// block lets WebView skip layout of offscreen rows while the rail moves.
const blockSize = 32
type RecordBlock = typeof visibleRows.value
const blocks = computed<RecordBlock[]>((previous) => {
  const rows = visibleRows.value
  const groups: RecordBlock[] = []
  for (let i = 0; i < rows.length; i += blockSize) {
    const old = previous?.[groups.length]
    const length = Math.min(blockSize, rows.length - i)
    const same = old?.length === length && old.every(({ row, index }, j) =>
      row === rows[i+j].row && index === rows[i+j].index)
    groups.push(same ? old : rows.slice(i, i + length))
  }
  return groups
})
const selectedPair = computed<[LinkEvent, LinkEvent] | null>(() => {
  const a = s.rows[state.picked[0]]
  const b = s.rows[state.picked[1]]
  return a && b ? [a, b] : null
})
const canCompare = computed(() => selectedPair.value !== null)

const filterOpen = ref<number | null>(null)
const filterValue = ref('')
const filterError = ref('')
const filterPosition = ref({ left: 6, top: 6 })
const diffOpen = ref(false)
let resizeObserver: ResizeObserver | undefined

function isSelectedText() {
  const selection = window.getSelection()
  return !!selection && !selection.isCollapsed && !!records.value?.contains(selection.anchorNode)
}

function jump() {
  const el = grid.value
  if (!el) return
  el.scrollTop = el.scrollHeight
  s.scroll = el.scrollTop
  s.follow = true
  s.unread = false
}

function onScroll() {
  const el = grid.value
  if (!el) return
  // A queued scroll from jump() can arrive after the next drawer animation
  // frame has shortened the grid. Only a changed position can cancel follow.
  if (s.follow && el.scrollTop === s.scroll) return
  s.scroll = el.scrollTop
  if (isSelectedText()) return
  s.follow = el.scrollHeight - el.scrollTop - el.clientHeight < 3
  if (s.follow) s.unread = false
}

function copySelection(event: ClipboardEvent) {
  const selection = window.getSelection()
  if (!selection?.rangeCount || !isSelectedText() || !records.value?.contains(selection.focusNode) || !event.clipboardData) return
  const fragment = selection.getRangeAt(0).cloneContents()
  if (!fragment.querySelector('[data-code]')) return
  fragment.querySelectorAll<HTMLElement>('[data-code]').forEach(el => { el.textContent = `  ${el.dataset.code}  ` })
  fragment.querySelectorAll('.bad').forEach(el => el.prepend('  '))
  fragment.querySelectorAll('.row').forEach(el => el.append('\n'))
  event.clipboardData.setData('text/plain', fragment.textContent?.trim() ?? '')
  event.preventDefault()
}

const gridWidth=ref(0)
const actualWidths=computed(()=>raw.value?resolveColumnWidths():roundLayout(gridWidth.value))
const dataHeader=computed(()=>state.format==='HEX'?'十六进制原文':state.format+' 原文')
const headers=computed(()=>raw.value?['时间','方向',dataHeader.value]:['#','时间','功能','参数','结果','耗时',''])
function cycleLogFormat() {
  hideHint()
  state.format = nextFormat(state.format)
  closeFilter()
}
function refreshWidths() {
  const el=grid.value
  if(!el)return
  // clientWidth rounds up at fractional DPI. The records block spans the
  // actual viewport inside the vertical scrollbar, even when rows overflow.
  gridWidth.value=records.value?.getBoundingClientRect().width ?? el.clientWidth
  const widths=actualWidths.value
  el.style.setProperty('--round-cols',widths.map(w=>w+'px').join(' '))
  el.style.setProperty('--round-min',widths.reduce((a,b)=>a+b,24)+'px')
  const [time,dir]=resolveColumnWidths()
  el.style.setProperty('--time',time+'px')
  el.style.setProperty('--dir',dir+'px')
}
function adjust(i:number,w:number) {
  if(raw.value) {
    setColumnWidth(i===0?0:1,w)
  }else changeRoundWidth(i,w,actualWidths.value)
  refreshWidths()
}
function beginResize(e:PointerEvent,i:number) {
  if(e.button!==0)return
  e.preventDefault()
  const el=e.currentTarget as HTMLElement,x=e.clientX,w=actualWidths.value[i]
  el.setPointerCapture(e.pointerId)
  el.onpointermove=event=>{if(el.hasPointerCapture(event.pointerId))adjust(i,w+event.clientX-x)}
  el.onlostpointercapture=()=>{el.onpointermove=null}
}
function resetWidth(i:number) {
  if(raw.value) resetColumnWidth(i===0?0:1)
  else if(i===4) {
    const elapsed = roundWidths[4] ?? 100
    if(actualWidths.value[4] !== 100) {
      roundWidths[3] = elapsed === 100 ? null : elapsed + 100
    } else {
      roundWidths[4] = null
      if(roundWidths[3] !== null && roundWidths[3] === elapsed + 100) roundWidths[3] = null
    }
  } else roundWidths[i]=null
  refreshWidths()
}
watch(raw,()=>nextTick(refreshWidths))

async function openFilter(event: MouseEvent, index: number) {
  if (filterOpen.value === index) {
    closeFilter(false)
    return
  }
  filterOpen.value = index
  filterValue.value = index === 2 && state.filters[2] ? formatHexAs(state.filters[2], state.format) : state.filters[index] ?? ''
  filterError.value = ''
  const button = event.currentTarget as HTMLElement
  await nextTick()
  const rect = button.getBoundingClientRect()
  const box = document.getElementById('filterBox')
  const width = box?.offsetWidth ?? 275
  const height = box?.offsetHeight ?? 140
  filterPosition.value = {
    left: Math.max(6, Math.min(rect.left, innerWidth - width - 8)),
    top: Math.max(6, Math.min(rect.bottom + 6, innerHeight - height - 10)),
  }
  await nextTick()
  document.getElementById('query')?.focus()
}

function closeFilter(restoreFocus = false) {
  const index = filterOpen.value
  filterOpen.value = null
  filterError.value = ''
  if (restoreFocus && index !== null) {
    void nextTick(() => grid.value?.querySelector<HTMLButtonElement>(`[data-filter="${index}"]`)?.focus())
  }
}

function applyFilter() {
  const index = filterOpen.value
  if (index === null) return
  let value = index === 2 && state.format === 'ASCII' ? filterValue.value : filterValue.value.trim()
  if (index === 2 && value) {
    try { value = bytesToHex(decodeFormat(state.format, value)) }
    catch (error) {
      filterError.value = error instanceof Error ? error.message : '请输入有效的报文'
      return
    }
  }
  state.filters[index] = value
  state.picked = state.picked.filter(rowIndex => !!s.rows[rowIndex] && matchesMessage(s.rows[rowIndex], state.filters))
  closeFilter(true)
}

function resetFilter() {
  filterValue.value = ''
  applyFilter()
}

function clearFilters(allViews = false) {
  if (allViews || raw.value) state.filters.splice(0, 3, '', '', '')
  if (allViews || !raw.value) state.fc = state.outcome = ''
  state.search = ''
}

function onDocumentPointerDown(event: PointerEvent) {
  const target = event.target as HTMLElement | null
  if (filterOpen.value !== null && !target?.closest('#filterBox,[data-filter]')) closeFilter()
}

function onDocumentKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && filterOpen.value !== null) {
    event.stopPropagation()
    closeFilter(true)
  }
}

function toggleCompare() {
  state.comparing = !state.comparing
  state.picked = []
  refreshWidths()
}

function togglePick(index: number) {
  if (!s.rows[index]?.hex) return
  const selectedIndex = state.picked.indexOf(index)
  if (selectedIndex >= 0) state.picked.splice(selectedIndex, 1)
  else if (state.picked.length < 2) state.picked.push(index)
  else emit('notice', '已选两条报文')
}

function selectRow(index: number, event: MouseEvent) {
  if (!state.comparing || !s.rows[index]?.hex || (event.target as HTMLElement).closest('button')) return
  togglePick(index)
}

function reuseRow(row: LinkEvent) {
  if (state.comparing || !row.hex) return
  window.getSelection()?.removeAllRanges()
  emit('reuse', row.hex)
}

function showDiff() {
  if (canCompare.value) diffOpen.value = true
}

watch(() => s.logSeq, () => {
  // Pruning keeps rows.length constant once the retention window is full, so
  // this sequencing counter is the reliable signal for newly appended events.
  const latestRound = s.rounds.at(-1)
  const latestRow = s.rows.at(-1)
  if (latestRound && latestRow && filtered.value && !matches(latestRound, latestRow)) return
  refreshWidths()
  if (isSelectedText() || !s.follow) {
    s.follow = false
    s.unread = true
  } else jump()
}, { flush: 'post' })

// A queued scroll event can run before ResizeObserver on consecutive key presses.
// Keep the bottom anchored in the same render as the new panel height.
watch(() => s.height, () => {
  if (s.follow && !isSelectedText()) jump()
}, { flush: 'post' })
onMounted(() => {
  const el = grid.value!
  if (s.follow) jump()
  else el.scrollTop = s.scroll
  if (grid.value) {
    resizeObserver = new ResizeObserver(() => {
      refreshWidths()
      if (s.follow && !isSelectedText()) jump()
    })
    resizeObserver.observe(grid.value)
    if (records.value) resizeObserver.observe(records.value)
    refreshWidths()
  }
  document.addEventListener('copy', copySelection)
  document.addEventListener('pointerdown', onDocumentPointerDown)
  document.addEventListener('keydown', onDocumentKeydown)
})

onBeforeUnmount(() => {
  if (grid.value) s.scroll = grid.value.scrollTop
  resizeObserver?.disconnect()
  document.removeEventListener('copy', copySelection)
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  document.removeEventListener('keydown', onDocumentKeydown)
})
</script>

<template>
  <section id="logPanel" class="log">
    <span v-if="s.resultNote" class="connectionStatus" id="resultNote" role="status">{{ s.resultNote }}</span>
    <div id="timerStatus" :class="{ running }" role="status" aria-live="polite">{{ timerText }}</div>
    <div id="streamTools">
      <div class="segment"><button id="frames" :aria-pressed="raw" :class="{chosen:raw}" @click="view(true)">原始报文</button><button id="transactions" :aria-pressed="!raw" :class="{chosen:!raw}" @click="view(false)">事务</button></div>
      <i v-if="last" class="lastState" :class="last==='正常'?'green':last==='超时'?'amber':last==='失败'||last==='异常'?'red':''" :title="last" :aria-label="last"><Icon :name="last==='正常'?'ok':last==='等待'||last==='超时'?'clock':last==='接收'||last==='回显'?'RX':'error'"/></i>
      <label class="packetSearch"><Icon name="search"/><input id="findPacket" v-model="state.search" type="search" placeholder="搜索" aria-label="搜索报文"></label>
      <button id="clearFilter" class="lite" :hidden="!filtered" @click="clearFilters()">清除筛选</button>
      <button id="logFormat" class="lite" :aria-label="'报文显示格式：' + state.format + '，切换为 ' + nextFormat(state.format)"
        :data-tip="'切换为 ' + nextFormat(state.format)" @click="cycleLogFormat"><Icon name="swap"/>{{ state.format }}</button>
      <button id="compare" class="lite" :aria-pressed="state.comparing" :disabled="!state.comparing && !comparable" @click="toggleCompare"><Icon name="compare"/>{{ state.comparing?'退出字节对比':'字节对比' }}</button>
      <button id="exportLog" class="lite" :disabled="!visibleRounds.length" @click="exportLog"><Icon name="download"/>导出</button>
      <button id="clearLog" class="lite" :disabled="!s.rows.length||s.busy||running" @click="clearLog"><Icon name="trash"/>清空</button>
    </div>
    <div id="choose" :hidden="!state.comparing">已选 {{ state.picked.length }} / 2<button id="viewDiff" class="primary" :disabled="!canCompare" @click="showDiff">字节对比</button></div>
    <div id="grid" ref="grid" :class="{comparing:state.comparing,byRound:!raw}" @scroll="onScroll">
      <div class="row head" id="head">
        <component :is="raw?'div':'span'" v-for="(label,i) in headers" :key="i" :class="{th:raw||i<5}">
          <button v-if="raw" :data-filter="i" :aria-label="'筛选'+label" :class="{filtered:!!state.filters[i]}" @click="openFilter($event,i)">{{ label }}<Icon name="filter"/></button>
          <label v-else-if="i===2" class="functionFilter"><b>{{ state.fc?code(+state.fc)+' '+fnName(+state.fc):'功能' }}</b><Icon name="filter"/><select id="funcFilter" v-model="state.fc" aria-label="功能码"><option value="">功能</option><option v-for="f in codes" :key="f" :value="String(f)">{{ code(f) }} {{ fnName(f) }}</option></select></label>
          <label v-else-if="i===4" class="functionFilter">
            <b>{{ state.outcome || '结果' }}</b><Icon name="filter"/>
            <select id="resultFilter" v-model="state.outcome" aria-label="结果">
              <option value="">全部结果</option>
              <option v-for="v in ['正常','异常','超时','失败','等待','回显','接收']" :key="v" :value="v">{{ v }}</option>
            </select>
          </label>
          <template v-else>{{ label }}</template>
          <i v-if="i<(raw?2:5)" role="separator" aria-orientation="vertical" tabindex="0"
            :data-col="i" :aria-label="'调整'+(label==='#'?'序号':label)+'列宽'" :aria-valuemin="raw?[102,76][i]:minimum[i]"
            :aria-valuemax="!raw&&i===4?actualWidths[4]+actualWidths[5]-68:!raw&&i===3?actualWidths[3]+actualWidths[4]-72:1200"
            :aria-valuenow="actualWidths[i]" data-tip="左右拖动调整宽度，双击还原"
            @pointerdown="beginResize($event,i)" @dblclick="resetWidth(i)" @keydown.home.prevent="resetWidth(i)"
            @keydown.left.prevent="adjust(i,actualWidths[i]-10)" @keydown.right.prevent="adjust(i,actualWidths[i]+10)" />
        </component>
      </div>
      <div ref="saveMenu" id="savePacket" role="menu" popover @toggle="onSaveToggle">
        <button role="menuitem" @click="chooseSave"><Icon name="plus"/>存入报文库</button>
      </div>
      <div id="records" ref="records" tabindex="0" aria-label="报文记录" @contextmenu="showSaveMenu">
        <div v-if="!visibleRounds.length" class="empty"><Icon name="log"/>{{ filtered?'无匹配报文':isSlave(s)?'等待主站请求':'点击下方发送第一条报文' }}</div>
        <template v-else-if="!raw">
          <RoundRow v-for="t in visibleRounds" :key="t.id" :t="t" :s="s" :format="state.format" @reuse="emit('reuse',$event)"/>
        </template>
        <template v-else>
        <div v-for="(block, i) in blocks" :key="i" class="recordBlock"
          v-memo="[block, state.comparing, state.picked[0], state.picked[1], state.format]"
          :style="{ '--rows': block.length }">
          <!-- Captured bytes are immutable. Only comparison mode and A/B selection can alter an existing row. -->
          <div v-for="{ row, index } in block" :key="index"
            class="row mono" :class="{ picked: state.picked.includes(index), pick: state.comparing && !!row.hex }"
            :data-row="index" @click="selectRow(index, $event)" @dblclick="reuseRow(row)">
            <time>{{ row.time }}</time>
            <span v-if="row.type === 'tx' || row.type === 'rx'" role="img" tabindex="0" :data-code="row.type.toUpperCase()"
              class="direction" :class="{ tx: row.type === 'tx' }"
              :data-tip="row.type === 'tx' ? '发送（TX）' : '接收（RX）'" :aria-label="row.type === 'tx' ? '发送（TX）' : '接收（RX）'">
              <Icon :name="row.type === 'tx' ? 'TX' : 'RX'" />{{ row.type === 'tx' ? '发送' : '接收' }}
            </span>
            <span v-else class="direction">{{ row.type === 'timeout' ? '超时' : '发送失败' }}</span>
            <div class="bytes"><small v-if="row.peer" class="peerTag">{{ row.peer }}</small><WireBytes :hex="row.hex" :tcp="s.protocol==='TCP'" :format="state.format"/><div v-if="row.note" class="bad">{{ row.note }}</div></div>
            <button v-if="state.comparing && row.hex" class="icon" :data-pick="index" :aria-pressed="state.picked.includes(index)"
              :aria-label="`选择第 ${index + 1} 条报文`" @click.stop="togglePick(index)">
              <span v-if="!state.picked.includes(index)">○</span><span v-else class="tag info">{{ state.picked.indexOf(index) ? 'B' : 'A' }}</span>
            </button>
          </div>
        </div>
        </template>
      </div>
    </div>
    <div id="metricsDrawer" :class="{ open: state.metricsOpen }">
      <button id="toggleMetrics" :aria-expanded="state.metricsOpen" aria-controls="metrics"
        :aria-label="metricsLabel" :data-tip="metricsLabel"
        @click="state.metricsOpen = !state.metricsOpen" @keydown.esc="state.metricsOpen = false">
        <Icon name="down" />
      </button>
      <div class="metricsClip" :inert="!state.metricsOpen">
        <div id="metrics" role="group" aria-label="通讯统计">
          <span v-for="[name,value,color] in counters" :key="name"><i v-if="color" class="pip" :class="color"/>{{ name }}<b>{{ value }}</b></span>
          <span title="发送和接收字节数"><b class="volume TX" :aria-label="'发送 '+volume.tx+' 字节'"><Icon name="TX"/>{{ volume.tx }}</b><b class="volume RX" :aria-label="'接收 '+volume.rx+' 字节'"><Icon name="RX"/>{{ volume.rx }}</b>字节</span>
        </div>
      </div>
      <button id="jump" aria-label="跳至最新报文" data-tip="跳至最新报文" :hidden="!s.unread" @click="jump"><Icon name="RX" /></button>
    </div>
    <form v-if="filterOpen !== null" id="filterBox" :style="{ left: `${filterPosition.left}px`, top: `${filterPosition.top}px` }"
      @submit.prevent="applyFilter">
      <label>{{ ['时间', '方向', dataHeader][filterOpen] }}
        <select v-if="filterOpen === 1" id="query" v-model="filterValue" aria-label="方向">
          <option value="">全部</option><option value="TX">发送</option><option value="RX">接收</option>
          <option value="超时">超时</option><option value="发送失败">发送失败</option>
        </select>
        <input v-else id="query" v-model="filterValue" :placeholder="filterOpen === 0 ? '例如 14:32' : state.format === 'HEX' ? '例如 03 00' : state.format === 'ASCII' ? '例如 AT' : state.format === '二进制' ? '例如 00000011' : '例如 3 0'" autocomplete="off">
      </label>
      <div class="bad" id="filterError" role="alert">{{ filterError }}</div>
      <div class="actions"><button type="button" id="resetFilter" @click="resetFilter">重置</button><button class="primary">应用</button></div>
    </form>
    <Teleport to="body">
      <ByteDiff v-if="diffOpen && selectedPair" :rows="selectedPair" @close="diffOpen = false" />
    </Teleport>
  </section>
</template>
