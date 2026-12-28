<script setup lang="ts">
import { paths, type Glyph } from './icons'
defineProps<{ name: Glyph }>()
</script>

<template>
  <svg v-if="name === 'tcp'" aria-hidden="true" viewBox="0 0 24 24" class="glyph facet">
    <path fill="#71767c" d="M2 5 6 2H22L19 5Z"/><path fill="#50545a" d="M19 5 22 2V15L19 18Z"/><path d="M2 5H19V18H14V21H7V18H2Z"/><path stroke="white" stroke-width="1.6" d="M7 8V13M10.5 8V13M14 8V13"/>
  </svg>
  <svg v-else-if="name === 'rtu'" aria-hidden="true" viewBox="0 0 24 24" class="glyph facet">
    <path fill="#797e84" d="M1 7 5 4H23L20 7Z"/><path fill="#50545a" d="M20 7 23 4 20 16 17 19Z"/><path d="M1 7H20L17 19H4Z"/><g fill="white"><circle cx="6" cy="11" r="1"/><circle cx="10.5" cy="11" r="1"/><circle cx="15" cy="11" r="1"/><circle cx="8.25" cy="15" r="1"/><circle cx="12.75" cy="15" r="1"/></g>
  </svg>
  <svg v-else-if="name === 'powershell'" aria-hidden="true" viewBox="0 0 24 24" class="glyph facet">
    <path fill="#777c83" d="M5 6 8 3H23L19 19 16 21Z"/><path d="M5 6H20L16 21H1Z"/><path stroke="white" stroke-width="1.6" fill="none" d="M8 9 12 13 6 17M11 17H15"/>
  </svg>
  <svg v-else-if="name === 'cmd'" aria-hidden="true" viewBox="0 0 24 24" class="glyph facet">
    <path fill="#777c83" d="M2 6 5 3H22V17L19 20Z"/><path d="M2 6H19V20H2Z"/><path stroke="white" stroke-width="1.6" fill="none" d="M5 10 8 13 5 16M10 16H15"/>
  </svg>
  <svg v-else-if="name === 'TX'" aria-hidden="true" viewBox="0 0 24 24" class="glyph facet">
    <path d="M2 10 13 5V1L23 12 13 22V17L2 20Z"/>
  </svg>
  <svg v-else-if="name === 'RX'" aria-hidden="true" viewBox="0 0 24 24" class="glyph facet">
    <path d="M22 14 11 19V23L1 12 11 2V7L22 4Z"/>
  </svg>
  <svg v-else-if="name === 'send'" aria-hidden="true" viewBox="0 0 24 24" class="glyph facet">
    <path fill="#adb1b7" d="M2 12 20 11 2 21 5 13Z"/><path d="M2 3 23 12 5 12Z"/>
  </svg>
  <svg v-else aria-hidden="true" viewBox="0 0 24 24" :class="name === 'spin' ? 'spin' : 'glyph'">
    <path :d="paths[name]" />
  </svg>
</template>
