<script setup lang="ts">
import { onMounted, ref } from 'vue'
import Icon from './Icon.vue'
import { library, removePreset, saveMessagePreset } from './library'

const props = defineProps<{ currentHex: string }>()
const emit = defineEmits<{
  use: [hex: string]
  close: []
}>()
const dialog = ref<HTMLDialogElement>()
const name = ref('')
const error = ref('')
onMounted(() => dialog.value?.showModal())
function save() {
  error.value = ''
  try {
    saveMessagePreset(name.value, props.currentHex)
    name.value = ''
  } catch (e) { error.value = e instanceof Error ? e.message : String(e) }
}
function use(hex: string) {
  emit('use', hex)
  dialog.value?.close()
}
</script>

<template>
  <dialog ref="dialog" class="libraryDialog" @close="emit('close')">
    <h2>常用报文</h2>
    <form class="saveLine" @submit.prevent="save">
      <input v-model="name" maxlength="60" placeholder="报文名称" aria-label="报文名称">
      <button class="lite" type="submit" :disabled="!currentHex"><Icon name="plus" />保存当前</button>
    </form>
    <p v-if="error" class="bad">{{ error }}</p>
    <div v-if="library.messages.length" class="presetList">
      <div v-for="item in library.messages" :key="item.id" class="presetRow">
        <button type="button" class="presetMain" :title="item.hex" @click="use(item.hex)">
          <span>{{ item.name }}</span><code>{{ item.hex }}</code>
        </button>
        <button type="button" class="icon" :aria-label="'删除 ' + item.name" @click="removePreset('messages', item.id)"><Icon name="trash" /></button>
      </div>
    </div>
    <p v-else class="note">保存当前输入的完整 HEX 报文，点击名称即可填入。</p>
    <div class="actions">
      <button type="button" class="lite" @click="dialog?.close()">关闭</button>
    </div>
  </dialog>
</template>
