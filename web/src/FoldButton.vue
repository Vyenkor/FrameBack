<script setup lang="ts">
import { computed } from 'vue'
import { hideHint } from './ui'

const folded = defineModel<boolean>({ required: true })
const props = defineProps<{ name: string }>()
const label = computed(() => (folded.value ? '展开' : '折叠') + props.name)
</script>

<template>
  <button type="button" class="icon foldBtn" :aria-expanded="!folded" :aria-label="label" :data-tip="label"
    @click="hideHint(); folded = !folded">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>
  </button>
</template>
