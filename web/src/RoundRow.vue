<script setup lang="ts">
import { computed } from 'vue'
import type { Session } from './model'
import { code, fnName, locationText, formats, registers, size, direction, type Round } from './transactions'
import { byteOrders } from './dataTypes'
import Icon from './Icon.vue'
import WireBytes from './WireBytes.vue'
const props = defineProps<{s:Session,t:Round,filter:string}>()
defineEmits<{reuse:[hex:string]}>()
const bad = computed(()=>['异常','超时','失败'].includes(props.t.state))
const values = computed(()=>props.t.open?registers(props.t,props.s.protocol==='TCP'):[])
const lines = computed(()=>props.t.indices.map(i=>({i,row:props.s.rows[i]})).filter(x=>!props.filter||direction(x.row)===props.filter))
function navigate(e:KeyboardEvent) {
  const b=e.currentTarget as HTMLElement
  const target=e.key==='ArrowUp'?b.parentElement?.previousElementSibling:b.parentElement?.nextElementSibling
  target?.querySelector<HTMLButtonElement>('.transaction')?.focus()
}
</script>
<template>
  <div class="round" :class="{fault:bad}">
    <button class="transaction" :data-round="t.id" :aria-expanded="t.open" @click="t.open=!t.open" @keydown.up.down.prevent="navigate">
      <span>{{ t.id }}</span><time>{{ t.time }}</time>
      <span><template v-if="t.fn!=null"><b class="fnTag">{{ code(t.fn) }}</b>{{ fnName(t.fn) }}</template><template v-else>原始报文</template></span>
      <span>{{ locationText(t) }}</span><span class="outcome" :class="{bad,good:t.state==='正常'}"><Icon :name="t.state==='正常'?'ok':t.state==='等待'||t.state==='超时'?'clock':bad?'error':'RX'" />{{ t.state }}</span>
      <span>{{ t.ms==null?'—':t.ms+' ms' }}</span><Icon name="down"/>
    </button>
    <div v-if="t.open" class="detail">
      <template v-for="{i,row} in lines" :key="i">
        <template v-if="row.hex">
          <div class="wire" :data-row="i" @dblclick="$emit('reuse',row.hex)">
            <span class="kind" :class="direction(row)"><Icon :name="row.type==='tx'?'TX':'RX'"/>{{ row.type==='tx'?'请求':'响应' }}</span>
            <code><WireBytes :hex="row.hex" :tcp="s.protocol==='TCP'"/></code><small>{{ size(row) }} 字节</small>
          </div><div v-if="row.note" class="bad">{{ row.note }}</div>
        </template>
        <span v-else class="bad">{{ row.note||direction(row) }}</span>
      </template>
      <div v-if="values.length && filter!=='TX'" class="registers" :data-id="t.id"><strong>寄存器值</strong>共 {{ t.qty }} 个<select v-model="t.format" aria-label="寄存器格式"><option v-for="(label,key) in formats" :key="key" :value="key">{{ label }}</option></select><select v-model="t.order" class="byteOrder" aria-label="字节序"><option v-for="(label,key) in byteOrders" :key="key" :value="key">{{ label }}</option></select>
        <div class="regList"><div v-for="v in values" :key="v.addr" class="regCard"><small>地址 {{ v.addr }}</small><b>{{ v.value }}</b></div></div>
      </div>
    </div>
  </div>
</template>
