<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type { LinkEvent } from './bridge'
import { parseHex } from './conversion'
import type { Session } from './model'
import { filterMessages, getMessageTableState, matchesMessage, resetColumnWidth, resetColumnWidths, resolveColumnWidths, setColumnWidth } from './messageTable'
import { moves, useSpinner } from './ui'
import ByteDiff from './ByteDiff.vue'
import FoldButton from './FoldButton.vue'
import Icon from './Icon.vue'

const props = defineProps<{ s: Session, timerText: string, running: boolean }>()
const emit = defineEmits<{ reuse: [hex: string], notice: [text: string] }>()
const s = props.s
const state = reactive(getMessageTableState(s))
const records = ref<HTMLElement>()
const grid = ref<HTMLElement>()
const spinner = useSpinner(() => s.busy)
const title = computed(() => {
  switch (s.result) {
    case 'waiting': return '等待回复'
    case 'reply': return s.resultNote || '收到回复'
    case 'exception': return '设备异常'
    case 'timeout': return '超时'
    case 'failed': return '发送失败'
    default: return ''
  }
})
const visibleRows = computed(() => filterMessages(s.rows, state.filters))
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
const actualWidths = ref<[number, number]>([200, 200])
let resizeObserver: ResizeObserver | undefined
let drag: { index: 0 | 1, pointer: number, startX: number, startWidth: number } | undefined

function isSelectedText() {
  const selection = window.getSelection()
  return !!selection && !selection.isCollapsed && !!records.value?.contains(selection.anchorNode)
}

function jump() {
  const el = grid.value
  if (!el) return
  el.scrollTop = el.scrollHeight
  s.follow = true
  s.unread = false
}

function onScroll() {
  const el = grid.value
  if (!el || s.folded.logPanel) return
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

function refreshWidths() {
  const el = grid.value
  if (!el || s.folded.logPanel) return
  const widths = resolveColumnWidths(el.clientWidth, state.comparing)
  if (actualWidths.value[0] === widths[0] && actualWidths.value[1] === widths[1] &&
      el.style.getPropertyValue('--time') && el.style.getPropertyValue('--dir')) return
  actualWidths.value = widths
  el.style.setProperty('--time', `${widths[0]}px`)
  el.style.setProperty('--dir', `${widths[1]}px`)
}

function beginResize(event: PointerEvent, index: 0 | 1) {
  if (event.button !== 0) return
  event.preventDefault()
  const target = event.currentTarget as HTMLElement
  const width = Number(target.getAttribute('aria-valuenow')) || actualWidths.value[index]
  drag = { index, pointer: event.pointerId, startX: event.clientX, startWidth: width }
  target.setPointerCapture(event.pointerId)
}

function moveResize(event: PointerEvent) {
  if (!drag || event.pointerId !== drag.pointer) return
  const width = setColumnWidth(drag.index, drag.startWidth + event.clientX - drag.startX)
  actualWidths.value[drag.index] = width
  grid.value?.style.setProperty(drag.index === 0 ? '--time' : '--dir', `${width}px`)
}

function endResize() { drag = undefined }

function keyboardResize(event: KeyboardEvent, index: 0 | 1) {
  const current = Number((event.currentTarget as HTMLElement).getAttribute('aria-valuenow')) || actualWidths.value[index]
  if (event.key === 'Home') {
    event.preventDefault()
    resetColumnWidth(index)
    refreshWidths()
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault()
    const width = setColumnWidth(index, current + (event.key === 'ArrowLeft' ? -10 : 10))
    actualWidths.value[index] = width
    grid.value?.style.setProperty(index === 0 ? '--time' : '--dir', `${width}px`)
  }
}

function resetWidths() {
  resetColumnWidths()
  refreshWidths()
  if (grid.value) grid.value.scrollLeft = 0
}

async function openFilter(event: MouseEvent, index: number) {
  if (filterOpen.value === index) {
    closeFilter(false)
    return
  }
  filterOpen.value = index
  filterValue.value = state.filters[index] ?? ''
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
  let value = filterValue.value.trim()
  if (index === 2 && value) {
    try { value = parseHex(value) }
    catch (error) {
      filterError.value = error instanceof Error ? error.message : '请输入有效的 HEX 报文'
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

function clearFilters() {
  state.filters.splice(0, 3, '', '', '')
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

function columnIndex(index: number): 0 | 1 { return index === 0 ? 0 : 1 }
function onHeaderPointerDown(event: PointerEvent, index: number) { beginResize(event, columnIndex(index)) }
function onHeaderDoubleClick(index: number) { resetColumnWidth(columnIndex(index)); refreshWidths() }
function onHeaderKeydown(event: KeyboardEvent, index: number) { keyboardResize(event, columnIndex(index)) }

watch(() => s.rows.length, (count, previous) => {
  // A WebView message may add several rows before the next render.
  // Hidden rows update totals, but must not move the reader or show the arrow.
  if (count <= previous || !s.rows.slice(previous).some(row => matchesMessage(row, state.filters))) return
  if (s.folded.logPanel) {
    if (!s.follow) s.unread = true
    return
  }
  refreshWidths()
  if (isSelectedText() || !s.follow) {
    s.follow = false
    s.unread = true
  } else jump()
}, { flush: 'post' })

watch(s.folded, () => closeFilter())
// Keep the expanded geometry during the slide. Only the clip and the
// request panel transform change per frame, even for a long packet log.
const collapsed = ref(s.folded.logPanel)
let slide: Animation | undefined
let crop: Animation | undefined
function cancelFold() {
  slide?.cancel()
  crop?.cancel()
  slide = crop = undefined
}
watch([() => s.folded.logPanel, moves], async ([folded, animate], [wasFolded], cleanup) => {
  const el = grid.value
  if (!el) return
  const panel = el.parentElement!
  const request = panel.nextElementSibling as HTMLElement | null
  const start = request?.getBoundingClientRect().top
  if (folded && !wasFolded) s.scroll = el.scrollTop
  cancelFold()
  let stale = false
  cleanup(() => { stale = true })
  const canSlide = animate && folded !== wasFolded && !panel.parentElement?.scrollTop
  collapsed.value = folded && !canSlide
  await nextTick()
  if (stale || !grid.value) return
  if (!folded) {
    refreshWidths()
    if (s.follow) jump()
    else el.scrollTop = s.scroll
  }
  if (!canSlide || !request || start === undefined) return
  const bottom = request.getBoundingClientRect().top
  const bar = panel.querySelector('.logbar')!.getBoundingClientRect()
  const distance = Math.max(0, bottom - bar.bottom)
  const from = Math.min(distance, Math.max(0, bottom - start))
  const to = folded ? distance : 0
  if (Math.abs(to - from) < 1) { collapsed.value = folded; return }
  const timing: KeyframeAnimationOptions = {
    duration: 140 * Math.abs(to - from) / distance, easing: 'cubic-bezier(.2,0,0,1)', fill: 'both'
  }
  slide = request.animate([from,to].map(y => ({ transform: 'translateY(-' + y + 'px)' })), timing)
  crop = panel.animate([from,to].map(y => ({ clipPath: 'inset(0 0 ' + y + 'px)' })), timing)
  slide.onfinish = () => {
    if (stale) return
    collapsed.value = folded
    cancelFold()
  }
})

watch(() => state.comparing, () => nextTick(refreshWidths))

onMounted(() => {
  const el = grid.value!
  if (s.follow) jump()
  else el.scrollTop = s.scroll
  if (grid.value) {
    resizeObserver = new ResizeObserver(() => {
      refreshWidths()
      if (!s.folded.logPanel && s.follow && !isSelectedText()) jump()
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
  cancelFold()
  if (grid.value && !s.folded.logPanel) s.scroll = grid.value.scrollTop
  resizeObserver?.disconnect()
  document.removeEventListener('copy', copySelection)
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  document.removeEventListener('keydown', onDocumentKeydown)
})
</script>

<template>
  <section :class="{ folded: collapsed }" id="logPanel" class="log">
    <div class="bar logbar">
      <div class="logSummary">
      <FoldButton v-model="s.folded.logPanel" name="报文区" />
      <h2><Icon name="log" />报文<span id="result" role="status">
        <span v-if="s.result === 'waiting' || s.result === 'reply'" role="img" tabindex="0" class="indicator"
          :class="s.busy ? 'info' : 'ok'" :aria-label="title" :data-tip="title">
          <Icon :name="s.busy ? (spinner ? 'spin' : 'clock') : 'ok'" />
        </span>
        <span v-else-if="title" class="tag" :class="s.result === 'timeout' ? 'warn' : 'error'"
          :data-tip="s.resultNote || undefined">
          <Icon :name="s.result === 'timeout' ? 'clock' : 'error'" />{{ title }}
        </span>
      </span></h2>
      <div id="count">
        <span><Icon name="TX" />发送<b>{{ s.tx }}</b></span>
        <span><Icon name="RX" />接收<b>{{ s.rx }}</b></span>
      </div>
      </div>
      <span id="timerStatus" :class="{ running }" role="status" aria-live="polite">{{ timerText }}</span>
      <div class="flex">
        <button id="clearFilter" class="lite" :hidden="!state.filters.some(Boolean)" @click="clearFilters">清除筛选</button>
        <button id="resetCols" class="icon" aria-label="恢复列宽" data-tip="恢复列宽" @click="resetWidths"><Icon name="reset" /></button>
        <button id="compare" class="lite" :aria-pressed="state.comparing" @click="toggleCompare">
          <Icon name="compare" />{{ state.comparing ? '退出对比' : '对比' }}
        </button>
      </div>
    </div>
    <div id="choose" :hidden="!state.comparing">
      已选 {{ state.picked.length }} / 2
      <button id="viewDiff" class="primary" :disabled="!canCompare" @click="showDiff">查看差异</button>
    </div>
    <div id="grid" ref="grid" :class="{ comparing: state.comparing }" @scroll="onScroll">
      <div class="row head" id="head">
        <div v-for="(label, index) in ['时间', '方向', '十六进制原文']" :key="label" class="th">
          <button type="button" :data-filter="index" :aria-label="`筛选${label}`" :aria-pressed="!!state.filters[index]"
            :class="{ filtered: !!state.filters[index] }" @click="openFilter($event, index)">
            {{ label }}<Icon name="filter" />
          </button>
          <i v-if="index < 2" role="separator" aria-orientation="vertical" tabindex="0"
            :data-col="index" :aria-label="`调整${label}列宽`" :aria-valuemin="index === 0 ? 102 : 76" aria-valuemax="1200"
            :aria-valuenow="actualWidths[index]" data-tip="拖动调整，双击还原"
            @pointerdown="onHeaderPointerDown($event, index)" @pointermove="moveResize"
            @pointerup="endResize" @pointercancel="endResize" @lostpointercapture="endResize"
            @dblclick="onHeaderDoubleClick(index)" @keydown="onHeaderKeydown($event, index)" />
        </div>
      </div>
      <div id="records" ref="records" tabindex="0" aria-label="报文记录">
        <div v-for="(block, i) in blocks" :key="i" class="recordBlock"
          v-memo="[block, state.comparing, state.picked[0], state.picked[1]]"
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
            <div class="bytes">{{ row.hex }}<div v-if="row.note" class="bad">{{ row.note }}</div></div>
            <button v-if="state.comparing && row.hex" class="icon" :data-pick="index" :aria-pressed="state.picked.includes(index)"
              :aria-label="`选择第 ${index + 1} 条报文`" @click.stop="togglePick(index)">
              <span v-if="!state.picked.includes(index)">○</span><span v-else class="tag info">{{ state.picked.indexOf(index) ? 'B' : 'A' }}</span>
            </button>
          </div>
        </div>
        <div v-if="state.filters.some(Boolean) && !visibleRows.length" class="empty">无匹配报文</div>
      </div>
    </div>
    <button id="jump" aria-label="跳至最新报文" data-tip="跳至最新报文" :hidden="!s.unread" @click="jump"><Icon name="RX" /></button>
    <form v-if="filterOpen !== null" id="filterBox" :style="{ left: `${filterPosition.left}px`, top: `${filterPosition.top}px` }"
      @submit.prevent="applyFilter">
      <label>{{ ['时间', '方向', '十六进制原文'][filterOpen] }}
        <select v-if="filterOpen === 1" id="query" v-model="filterValue" aria-label="方向">
          <option value="">全部</option><option value="TX">发送</option><option value="RX">接收</option>
          <option value="超时">超时</option><option value="发送失败">发送失败</option>
        </select>
        <input v-else id="query" v-model="filterValue" :placeholder="filterOpen === 0 ? '例如 14:32' : '例如 03 00'" autocomplete="off">
      </label>
      <div class="bad" id="filterError" role="alert">{{ filterError }}</div>
      <div class="actions"><button type="button" id="resetFilter" @click="resetFilter">重置</button><button class="primary">应用</button></div>
    </form>
    <Teleport to="body">
      <ByteDiff v-if="diffOpen && selectedPair" :rows="selectedPair" @close="diffOpen = false" />
    </Teleport>
  </section>
</template>
