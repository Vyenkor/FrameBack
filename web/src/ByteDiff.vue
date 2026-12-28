<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { LinkEvent } from './bridge'
import { diffByteOffsets } from './messageTable'
import Icon from './Icon.vue'

const props = defineProps<{ rows: [LinkEvent, LinkEvent] }>()
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>()
const closeButton = ref<HTMLButtonElement>()
const matrix = ref<HTMLElement>()
const onlyDiff = ref(true)
let returnFocus: HTMLElement | null = null

const aBytes = computed(() => props.rows[0].hex ? props.rows[0].hex.split(' ') : [])
const bBytes = computed(() => props.rows[1].hex ? props.rows[1].hex.split(' ') : [])
const diff = computed(() => diffByteOffsets(props.rows[0].hex, props.rows[1].hex))
const visibleOffsets = computed(() => onlyDiff.value
  ? diff.value.offsets
  : Array.from({ length: diff.value.length }, (_, index) => index))

function byteAt(bytes: string[], offset: number) { return bytes[offset] }
function differs(offset: number) { return aBytes.value[offset] !== bBytes.value[offset] }
function sourceLabel(row: LinkEvent) { return row.type === 'tx' ? '发送' : '接收' }
function onClose() {
  emit('close')
  void nextTick(() => returnFocus?.focus({ preventScroll: true }))
}
function dismiss() { dialog.value?.close() }
watch(onlyDiff, async () => {
  await nextTick()
  if (matrix.value) matrix.value.scrollTop = 0
})

onMounted(async () => {
  returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  dialog.value?.showModal()
  await nextTick()
  closeButton.value?.focus({ preventScroll: true })
})

onBeforeUnmount(() => {
  if (dialog.value?.open) dialog.value.close()
})
</script>

<template>
  <dialog id="tool" ref="dialog" class="wide" aria-labelledby="toolName" @cancel.prevent="dismiss" @close="onClose">
    <div class="bar">
      <h2 id="toolName">字节对比</h2>
      <div id="diffMode" class="segment">
        <button id="only" :aria-pressed="onlyDiff" :class="{ chosen: onlyDiff }" @click="onlyDiff = true">
          差异 <span>{{ diff.offsets.length }}</span>
        </button>
        <button id="allBytes" :aria-pressed="!onlyDiff" :class="{ chosen: !onlyDiff }" @click="onlyDiff = false">
          全部 <span>{{ diff.length }}</span>
        </button>
      </div>
      <button id="dismiss" ref="closeButton" class="icon" aria-label="关闭" data-tip="关闭" @click="dismiss"><Icon name="close" /></button>
    </div>
    <div id="toolBody">
      <div id="matrix" ref="matrix">
        <table aria-label="字节对比">
          <thead>
            <tr>
              <th scope="col">偏移</th>
              <th scope="col">
                <div class="source" :class="rows[0].type.toUpperCase()"><b class="a">A</b><Icon :name="rows[0].type === 'tx' ? 'TX' : 'RX'" />{{ sourceLabel(rows[0]) }}</div>
                <div class="meta"><time>{{ rows[0].time }}</time><span>{{ aBytes.length }} 字节</span></div>
              </th>
              <th scope="col">
                <div class="source" :class="rows[1].type.toUpperCase()"><b class="b">B</b><Icon :name="rows[1].type === 'tx' ? 'TX' : 'RX'" />{{ sourceLabel(rows[1]) }}</div>
                <div class="meta"><time>{{ rows[1].time }}</time><span>{{ bBytes.length }} 字节</span></div>
              </th>
            </tr>
          </thead>
          <tbody id="diffRows">
            <tr v-for="offset in visibleOffsets" :key="offset" :class="{ changed: differs(offset) }">
              <th scope="row">{{ offset }}</th>
              <td><span v-if="byteAt(aBytes, offset) !== undefined" :class="{ a: differs(offset) }">{{ byteAt(aBytes, offset) }}</span><span v-else class="missing">缺失</span></td>
              <td><span v-if="byteAt(bBytes, offset) !== undefined" :class="{ b: differs(offset) }">{{ byteAt(bBytes, offset) }}</span><span v-else class="missing">缺失</span></td>
            </tr>
            <tr v-if="onlyDiff && !diff.offsets.length"><td class="same" colspan="3">报文相同</td></tr>
          </tbody>
        </table>
      </div>
    </div>
  </dialog>
</template>
