<script setup lang="ts">
import { nextTick } from 'vue'

const height = defineModel<number>({ required: true })
const props = defineProps<{ min: number, max: number, initial: number, reverse?: boolean }>()
function resize(value: number) {
  height.value = Math.max(props.min, Math.min(props.max, Math.round(value)))
}
function startDrag(e: PointerEvent) {
  if (e.button !== 0 || !e.isPrimary) return
  e.preventDefault()
  const grip = e.currentTarget as HTMLElement
  const panel = grip.parentElement!
  const main = panel.parentElement!
  const scroller = getComputedStyle(main).overflowY === 'auto' ? main : document.scrollingElement!
  const anchor = panel.getBoundingClientRect().bottom
  const initial = height.value
  const sign = props.reverse ? -1 : 1
  grip.setPointerCapture(e.pointerId)
  grip.onpointermove = async move => {
    if (!grip.hasPointerCapture(move.pointerId)) return
    resize(initial + sign * (move.clientY - e.clientY))
    await nextTick()
    if (sign < 0) scroller.scrollTop += panel.getBoundingClientRect().bottom - anchor
  }
  grip.onlostpointercapture = () => { grip.onpointermove = null }
}
function gripKey(event: KeyboardEvent) {
  const step = props.reverse ? -20 : 20
  const values: Record<string, number> = {
    ArrowUp: height.value - step, ArrowDown: height.value + step, Home: props.initial, End: props.max
  }
  if (Object.hasOwn(values, event.key)) { event.preventDefault(); resize(values[event.key]) }
}
</script>

<template>
  <div role="separator" tabindex="0" aria-orientation="horizontal" :aria-valuemin="min" :aria-valuemax="max"
    :aria-valuenow="height" data-tip="上下拖动调整高度，双击还原"
    @pointerdown="startDrag" @dblclick="resize(initial)" @keydown="gripKey" />
</template>
