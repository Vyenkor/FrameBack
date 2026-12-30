<script setup lang="ts">
import { onMounted, ref } from 'vue'

const props = defineProps<{
  title: string
  label: string
  value: string
  confirm?: string
}>()
const emit = defineEmits<{
  save: [value: string]
  close: []
}>()
const dialog = ref<HTMLDialogElement>()
const text = ref(props.value)
onMounted(() => {
  dialog.value?.showModal()
  dialog.value?.querySelector('input')?.select()
})
function submit() {
  if (!text.value.trim()) return
  emit('save', text.value.trim())
}
</script>

<template>
  <dialog ref="dialog" class="nameDialog" @cancel.prevent="emit('close')" @close="emit('close')">
    <h2>{{ title }}</h2>
    <form method="dialog" @submit.prevent="submit">
      <label class="nameField">{{ label }}<input v-model="text" maxlength="60" required autofocus></label>
      <div class="actions">
        <button type="button" class="lite" @click="dialog?.close()">取消</button>
        <button type="submit" class="primary">{{ confirm || '保存' }}</button>
      </div>
    </form>
  </dialog>
</template>
