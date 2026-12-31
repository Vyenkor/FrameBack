<script setup lang="ts">
import { computed } from 'vue'
import { formatHexAs, type ConversionFormat } from './conversion'
import { hasCRC } from './transactions'
const props = defineProps<{hex:string,tcp:boolean,format?:ConversionFormat}>()
const formatted = computed(() => props.format && props.format !== 'HEX' ? formatHexAs(props.hex, props.format) : '')
const parts = computed(() => {
  if (props.format && props.format !== 'HEX') return []
  const a=props.hex.split(' '), data=a.map(x=>parseInt(x,16)), i=props.tcp?7:1
  if (a.length<=i) return []
  const crc=(!props.tcp || a.length===8+256*data[4]+data[5]) && hasCRC(data)
  const end=crc?a.length-2:a.length, bad=data[i]>127
  return [
    {cls:'prefix',title:props.tcp?'MBAP':'站号',bytes:a.slice(0,i)},
    {cls:'function',title:'功能码',bytes:[a[i]]},
    {cls:bad?'crcByte':'payload',title:bad?'异常码':'数据',bytes:a.slice(i+1,end)},
    {cls:'crcByte',title:'CRC',bytes:a.slice(end)}
  ].filter(p=>p.bytes.length)
})
</script>
<template>
  <template v-if="formatted">{{ formatted }}</template><template v-else-if="parts.length"><template v-for="(part,i) in parts" :key="i">{{ i?' ':'' }}<span :title="part.title" :class="part.cls"><template v-for="(byte,j) in part.bytes" :key="j">{{ j?' ':'' }}<i>{{ byte }}</i></template></span></template></template><template v-else>{{ hex }}</template>
</template>
