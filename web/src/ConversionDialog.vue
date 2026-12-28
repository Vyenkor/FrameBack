<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import Icon from './Icon.vue'
import { decodeFormat, formatBytes, formats } from './conversion'

const props = defineProps<{ text: string, locked: boolean }>()
const emit = defineEmits<{ apply: [hex: string], close: [] }>()
const dialog = ref<HTMLDialogElement>()
const values = ref<string[]>(['', '', '', ''])
const bytes = ref<number[]>([])
const error = ref('')

function sync(index: number) {
  const source = values.value[index]
  error.value = ''
  let converted: number[] = []
  try { if (source) converted = decodeFormat(formats[index], source) }
  catch (reason) { error.value = reason instanceof Error ? reason.message : '转换失败' }
  bytes.value = converted
  const result = formatBytes(converted)
  result.forEach((value, target) => { if (target !== index) values.value[target] = value })
}

function edit(index: number, event: Event) {
  values.value[index] = (event.target as HTMLTextAreaElement).value
  sync(index)
}

function apply() {
  if (props.locked) { error.value = '发送中，稍后再试'; return }
  if (!bytes.value.length) return
  emit('apply', formatBytes(bytes.value)[0])
  emit('close')
}

function close() { emit('close') }

onMounted(() => {
  values.value[0] = props.text
  sync(0)
  dialog.value?.showModal()
})
onBeforeUnmount(() => {
  if (dialog.value?.open) dialog.value.close()
})
</script>

<template>
  <dialog id="tool" ref="dialog" aria-labelledby="toolName" @cancel.prevent="close">
    <div class="bar">
      <h2 id="toolName">数据转换</h2>
      <button class="icon" aria-label="关闭" id="dismiss" @click="close">
        <Icon name="close" />
      </button>
    </div>
    <div id="toolBody">
      <label v-for="(format, index) in formats" :key="format">{{ format }}
        <textarea :id="'fmt' + index" spellcheck="false" rows="2" :value="values[index]"
          @input="edit(index, $event)" />
      </label>
      <div id="toolError" class="bad" role="alert">{{ error }}</div>
      <div class="actions">
        <button class="primary" id="take" :disabled="!bytes.length" @click="apply">填入原始报文</button>
      </div>
    </div>
  </dialog>
</template>
