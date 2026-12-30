<script setup lang="ts">
import { onMounted, ref } from 'vue'
import Icon from './Icon.vue'
import { library, removePreset, saveMonitorTemplate, type MonitorRowConfig } from './library'
import { matrixToRows, parseCsv, parseXlsx, writeCsv, writeXlsx } from './monitorFiles'

const props = defineProps<{
  rows: MonitorRowConfig[]
  interval: string
}>()
const emit = defineEmits<{
  apply: [rows: MonitorRowConfig[], interval: string]
  close: []
}>()
const dialog = ref<HTMLDialogElement>()
const fileInput = ref<HTMLInputElement>()
const name = ref('')
const error = ref('')
const notice = ref('')
onMounted(() => dialog.value?.showModal())
function download(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
function save() {
  error.value = notice.value = ''
  try {
    saveMonitorTemplate(name.value, props.interval, props.rows)
    name.value = ''
    notice.value = '已保存变量表'
  } catch (e) { error.value = e instanceof Error ? e.message : String(e) }
}
function apply(rows: MonitorRowConfig[], interval: string) {
  emit('apply', rows.map(row => ({ ...row })), interval)
  dialog.value?.close()
}
function exportCsv() {
  download('FrameBack变量表-' + Date.now() + '.csv', new Blob([writeCsv(props.rows)], { type: 'text/csv;charset=utf-8' }))
}
function exportExcel() {
  download('FrameBack变量表-' + Date.now() + '.xlsx', new Blob([writeXlsx(props.rows)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
}
async function importFile(event: Event) {
  error.value = notice.value = ''
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  try {
    const rows = file.name.toLowerCase().endsWith('.xlsx')
      ? matrixToRows(parseXlsx(new Uint8Array(await file.arrayBuffer())))
      : matrixToRows(parseCsv(await file.text()))
    apply(rows, props.interval)
  } catch (e) { error.value = e instanceof Error ? e.message : String(e) }
}
</script>

<template>
  <dialog ref="dialog" class="libraryDialog" @close="emit('close')">
    <h2>变量表</h2>
    <form class="saveLine" @submit.prevent="save">
      <input v-model="name" maxlength="60" placeholder="变量表名称" aria-label="变量表名称">
      <button class="lite" type="submit"><Icon name="plus" />保存当前</button>
    </form>
    <div class="fileActions">
      <button type="button" class="lite" @click="exportCsv"><Icon name="download" />导出 CSV</button>
      <button type="button" class="lite" @click="exportExcel"><Icon name="download" />导出 Excel</button>
      <button type="button" class="lite" @click="fileInput?.click()"><Icon name="folder" />导入</button>
      <input ref="fileInput" type="file" accept=".csv,.xlsx" hidden @change="importFile">
    </div>
    <p v-if="error" class="bad">{{ error }}</p>
    <p v-else-if="notice" class="note">{{ notice }}</p>
    <div v-if="library.monitors.length" class="presetList">
      <div v-for="item in library.monitors" :key="item.id" class="presetRow">
        <button type="button" class="presetMain" @click="apply(item.rows, item.interval)">
          <span>{{ item.name }}</span><code>{{ item.rows.length }} 行 · {{ item.interval }} 毫秒</code>
        </button>
        <button type="button" class="icon" :aria-label="'删除 ' + item.name" @click="removePreset('monitors', item.id)"><Icon name="trash" /></button>
      </div>
    </div>
    <p v-else class="note">保存当前变量配置，或用 CSV、Excel 文件批量导入。</p>
    <div class="actions">
      <button type="button" class="lite" @click="dialog?.close()">关闭</button>
    </div>
  </dialog>
</template>
