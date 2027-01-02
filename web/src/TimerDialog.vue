<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type { Controller, Session } from './model'
import { seriesIssue } from './series'
import Icon from './Icon.vue'

const props = defineProps<{ s: Session, controller: Controller }>()
const emit = defineEmits<{ close: [] }>()
const s = props.s
const dialog = ref<HTMLDialogElement>()
const interval = ref<number | string>(s.series?.interval ?? 1000)
const times = ref<number | string>(s.series?.total ?? 5)
const continuous = ref(s.series?.continuous ?? false)
const issue = computed(() => seriesIssue(s, Number(interval.value), Number(times.value), continuous.value))
const bytes = computed(() => s.preview?.hex || (s.assisted ? s.frame : s.raw))
function start() {
  if (!dialog.value?.open || issue.value) return
  if (props.controller.startSeries(s, Number(interval.value), Number(times.value), continuous.value)) emit('close')
}
onMounted(() => dialog.value?.showModal())
onBeforeUnmount(() => dialog.value?.close())
</script>

<template>
  <dialog ref="dialog" id="tool" aria-labelledby="toolName" @cancel.prevent="emit('close')">
    <div class="bar">
      <h2 id="toolName">定时发送</h2>
      <button class="icon" aria-label="关闭" data-tip="关闭" id="dismiss" @click="emit('close')"><Icon name="close" /></button>
    </div>
    <div id="toolBody">
      <div class="pane mono">{{ bytes }}</div>
      <div class="fields">
        <label>间隔（毫秒）<input id="interval" type="number" min="100" max="60000" v-model="interval"></label>
        <label>模式<select id="pollMode" v-model="continuous">
          <option :value="false">有限次数</option>
          <option :value="true">持续轮询</option>
        </select></label>
        <label>次数<input id="times" type="number" min="1" max="1000" v-model="times" :disabled="continuous"></label>
      </div>
      <div class="bad" id="toolError" role="alert">{{ issue }}</div>
      <div class="actions"><button id="start" class="primary" :disabled="!!issue" @click="start">开始</button></div>
    </div>
  </dialog>
</template>
