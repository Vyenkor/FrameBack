<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Call } from './bridge'
import { browseHistory, clearConsole, interrupt, promptFor, submitCommand, type TerminalSession } from './terminal'
import { glyph } from './workspace'
import Icon from './Icon.vue'

const props = defineProps<{ s: TerminalSession, call: Call }>()
const s = props.s
const log = ref<HTMLElement>()
const input = ref<HTMLInputElement>()
const pasteRejected = ref(false)
watch(() => s.line, () => { pasteRejected.value = false })
function paste(e: ClipboardEvent) {
  // A single-line input would flatten line breaks before v-model sees them.
  const text = e.clipboardData?.getData('text/plain') ?? ''
  pasteRejected.value = /[\r\n\0\u001a\u0085\u2028\u2029]/.test(text)
  if (pasteRejected.value) e.preventDefault()
}
function track() {
  const el = log.value!
  s.scroll = el.scrollTop
  s.follow = el.scrollHeight - el.clientHeight - el.scrollTop < 4
}
function restore() {
  const el = log.value
  if (el) el.scrollTop = s.follow ? el.scrollHeight : s.scroll
}
onMounted(restore)
onBeforeUnmount(() => { if (log.value) s.scroll = log.value.scrollTop })
watch(() => [s.entries.length, s.entries.at(-1)?.output.length], () => {
  const selection = window.getSelection()
  if (selection && !selection.isCollapsed && log.value?.contains(selection.anchorNode)) s.follow = false
  if (s.follow) restore()
}, { flush: 'post' })

function enter() {
  if (s.running) return
  void submitCommand(s, props.call)
  input.value?.focus({ preventScroll: true })
}
function edit() {
  s.cursor = s.history.length
  s.draft = s.line
}
async function key(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229) return
  if (e.key === 'Enter' && e.repeat) e.preventDefault()
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    e.preventDefault()
    browseHistory(s, e.key === 'ArrowUp' ? -1 : 1)
    await nextTick()
    input.value?.setSelectionRange(s.line.length, s.line.length)
  }
}
function stopCommand() {
  void interrupt(s, props.call)
  input.value?.focus({ preventScroll: true })
}
function copyOrInterrupt(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229 || e.altKey || e.shiftKey) return
  if (s.running && e.ctrlKey && e.key.toLowerCase() === 'c' && !e.repeat &&
      (e.target !== input.value || input.value?.selectionStart === input.value?.selectionEnd) && !window.getSelection()?.toString()) {
    e.preventDefault()
    stopCommand()
  }
}
</script>

<template>
  <section id="terminal" @keydown="copyOrInterrupt">
    <div class="bar">
      <h2><Icon :name="glyph[s.protocol]" />{{ s.protocol }}</h2>
      <button id="clearTerm" class="lite" @click="clearConsole(s)">清屏</button>
    </div>
    <div id="console" tabindex="0" ref="log" role="log" aria-label="终端输出" @scroll="track"><template
      v-for="(entry, index) in s.entries" :key="s.cleared + '-' + index"><b
        v-if="entry.command" :title="entry.cwd">{{ promptFor(s.protocol, entry.cwd) }}</b>{{ (entry.command ? ' ' + entry.command + '\n' : '') + entry.output + (index < s.entries.length - 1 ? '\n' : '') }}</template></div>
    <div v-if="s.linkError" role="alert" class="bad">{{ s.linkError }}</div>
    <div v-if="pasteRejected" role="alert" class="bad">未粘贴，请一次输入一行命令</div>
    <form id="commandForm" @submit.prevent="enter">
      <b id="prompt" class="mono" :title="s.cwd" :aria-label="s.cwd">{{ promptFor(s.protocol, s.cwd) }}</b>
      <input id="command" ref="input" v-model="s.line" class="mono" autocomplete="off" spellcheck="false"
        aria-label="命令" placeholder="输入命令" :disabled="s.exited" @input="edit" @paste="paste" @keydown="key">
      <button v-if="s.running" class="primary" type="button" aria-label="中断命令" data-tip="中断命令 (Ctrl+C)"
        :disabled="s.interrupting"
        @click="stopCommand"><Icon name="stop" /></button>
      <button v-else class="primary" :disabled="s.exited" aria-label="提交命令" data-tip="提交命令"><Icon name="send" /></button>
    </form>
  </section>
</template>
