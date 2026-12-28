<script setup lang="ts">
import { paths, type Glyph } from './icons'
defineProps<{ name: Glyph }>()
</script>

<template>
  <svg aria-hidden="true" viewBox="0 0 24 24" :class="name === 'spin' ? 'spin' : 'glyph'">
    <path :d="paths[name]" />
  </svg>
</template>
