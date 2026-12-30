<script lang="ts">
import type { Session } from './model'
const views = new WeakMap<Session, { query:string, folded:Set<string>, packet:string, folder:string, scroll:number }>()
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { endpoint, describe } from './model'
import { locked } from './series'
import { parseHex } from './conversion'
import { focusId, hideHint, moves, preference, remember } from './ui'
import { emptyLibrary, findPackets, libraryKey, mergeLibrary, movePacket, readLibrary, validName,
  type Library, type Packet, type Folder } from './library'
import Icon from './Icon.vue'

const props = defineProps<{s:Session, open:boolean}>()
const emit = defineEmits<{ toggle:[open:boolean], fill:[hex:string], send:[hex:string, generation:number], notice:[text:string] }>()
const s = props.s
const view = reactive(views.get(s) ?? { query:'', folded:new Set<string>(), packet:'', folder:'', scroll:0 })
views.set(s, view)
const list = ref<HTMLElement>()
const dialog = ref<HTMLDialogElement>()
const file = ref<HTMLInputElement>()
const error = ref('')
const library = ref<Library>(emptyLibrary())
const storageError = ref('')
let revision: string | null = null
function load() {
  try {
    revision = localStorage.getItem(libraryKey)
    const next = revision === null ? emptyLibrary() : readLibrary(revision)
    if (!next.folders.some(f => !f.id)) throw Error()
    library.value = next
    storageError.value = ''
  } catch { storageError.value = '无法读取本机报文库，已暂停保存' }
}
load()
function changed(e: StorageEvent) {
  if (e.key !== libraryKey && e.key !== null) return
  close()
  view.packet = ''
  load()
}
function update(change: (copy: Library) => void) {
  try {
    if (storageError.value) throw Error(storageError.value)
    if (localStorage.getItem(libraryKey) !== revision) {
      load()
      throw Error('报文库已更新，请重新操作')
    }
    const copy: Library = JSON.parse(JSON.stringify(library.value))
    change(copy)
    const json = JSON.stringify(copy)
    localStorage.setItem(libraryKey, json)
    revision = json
    library.value = copy
    return true
  } catch (e) {
    const message = e instanceof DOMException ? '本机保存失败，请检查可用空间' : describe(e)
    if (dialog.value?.open) error.value = message
    else emit('notice', message)
    return false
  }
}

const folders = computed(() => library.value.folders)
const visible = computed(() => findPackets(library.value, view.query))
const expanded = (f: Folder) => !!view.query.trim() || !view.folded.has(f.id)
const group = computed(() => folders.value.find(f => f.id === view.folder) || folders.value[0])
const selected = computed(() => visible.value.find(f => f.id === group.value.id && expanded(f))
  ?.packets.find(p => p.id === view.packet))
function select(f: Folder, p?: Packet) {
  view.folder = f.id
  view.packet = p?.id ?? ''
}
function reveal(folder: string, packet = '') {
  view.query = ''
  view.folder = folder
  view.packet = packet
  view.folded.delete(folder)
  emit('toggle',true)
  nextTick(() => list.value?.querySelector('.chosen')?.scrollIntoView({block:'nearest'}))
}
function fold(f: Folder) {
  if (view.query.trim()) return
  select(f)
  if (view.folded.has(f.id)) view.folded.delete(f.id)
  else view.folded.add(f.id)
}
const space = ref(0)
const preferred = ref(Number(preference('libraryWidth')) || 300)
const floating = computed(() => space.value < 880)
const max = computed(() => Math.max(260, Math.min(480, floating.value ? innerWidth - 24 : space.value - 612)))
const width = computed(() => Math.max(260,Math.min(max.value,preferred.value)))
const dragging = ref(false)
const observer = new ResizeObserver(([entry]) => { space.value = entry.contentRect.width })
function resize(size: number) {
  preferred.value = Math.max(260,Math.min(max.value,Math.round(size)))
}
function drag(e: PointerEvent) {
  if (!e.isPrimary || e.button !== 0) return
  e.preventDefault()
  const grip = e.currentTarget as HTMLElement
  const initial = width.value
  grip.setPointerCapture(e.pointerId)
  dragging.value = true
  grip.onpointermove = move => resize(initial + e.clientX - move.clientX)
  grip.onlostpointercapture = () => { dragging.value = false; grip.onpointermove = null }
}
watch(preferred, value => remember('libraryWidth',String(value)))
watch(width, value => document.getElementById('app')!.style.setProperty('--library-width',value+'px'), { immediate:true })
watch(() => props.open, open => {
  if (!open) view.scroll = list.value?.scrollTop ?? 0
  else nextTick(() => { if (list.value) list.value.scrollTop = view.scroll })
})
onMounted(() => {
  observer.observe(document.querySelector('header')!)
  if (list.value) list.value.scrollTop = view.scroll
  window.addEventListener('storage',changed)
})
onBeforeUnmount(() => {
  if (props.open) view.scroll = list.value?.scrollTop ?? 0
  observer.disconnect()
  window.removeEventListener('storage',changed)
  close()
})
function collapse() { emit('toggle',false); focusId('toggleLibrary') }
function fill(p: Packet) {
  if (locked(s)) return
  emit('fill',p.hex)
  if (floating.value) emit('toggle',false)
}

type Mode = '管理报文库'|'新建报文'|'存入报文库'|'编辑报文'|'新建文件夹'|'重命名文件夹'|'删除文件夹'|'删除报文'|'确认发送'|'导入报文库'|'报文操作'|'文件夹操作'
const mode = ref<Mode>('管理报文库')
const draft = reactive({name:'', hex:'', note:'', id:'', folder:'' as string | null, newFolder:''})
const editing = computed(() => ['新建报文','存入报文库','编辑报文'].includes(mode.value))
function show(title: Mode) {
  hideHint()
  error.value = ''
  mode.value = title
  if (!dialog.value?.open) dialog.value?.showModal()
  nextTick(() => {
    const target = dialog.value?.querySelector<HTMLElement>('[data-initial]') || dialog.value?.querySelector<HTMLElement>('.libraryMenu button')
    target?.focus()
  })
}
function close() { dialog.value?.close() }
function edit(p?: Packet, copy = false, history?: string) {
  Object.assign(draft,{id:copy?'':p?.id || '', name:(p?.name || '') + (copy?' 副本':''),
    hex:history ?? p?.hex ?? '', note:p?.note || '', folder:group.value.id, newFolder:''})
  show(history ? '存入报文库' : draft.id ? '编辑报文' : '新建报文')
}
defineExpose({ saveHistory: (hex:string) => edit(undefined,false,hex) })
function editFolder(rename = false) {
  draft.name = rename ? group.value.name : ''
  show(rename ? '重命名文件夹' : '新建文件夹')
}
function save() {
  const id = draft.id || crypto.randomUUID()
  const createFolder = mode.value === '新建文件夹' || (editing.value && draft.folder === null)
  const folderId = createFolder ? crypto.randomUUID() : editing.value ? draft.folder! : group.value.id
  if (!update(lib => {
    const name = validName(draft.name)
    if (createFolder) {
      const title = editing.value ? validName(draft.newFolder) : name
      if (lib.folders.some(f => f.name === title)) throw Error('文件夹名称已存在')
      lib.folders.push({ id:folderId, name:title, packets:[] })
    }
    const folder = lib.folders.find(f => f.id === folderId)
    if (editing.value) {
      if (!folder) throw Error('请选择文件夹')
      const hex = parseHex(draft.hex)
      const packet = { id,name,hex,note:draft.note.trim() }
      if (draft.id && group.value.id !== folderId) movePacket(lib,id,folderId)
      const index = folder.packets.findIndex(p => p.id === id)
      if (index < 0) folder.packets.push(packet)
      else folder.packets[index] = packet
    } else if (!createFolder && folder) {
      if (lib.folders.some(f => f.id !== folderId && f.name === name)) throw Error('文件夹名称已存在')
      folder.name = name
    }
  })) return
  close()
  reveal(folderId,editing.value ? id : '')
}
function remove() {
  if (!update(lib => {
    const f = lib.folders.find(f => f.id === view.folder)!
    if (mode.value === '删除报文') f.packets = f.packets.filter(p => p.id !== view.packet)
    else if (f.id) {
      lib.folders.find(f => !f.id)!.packets.push(...f.packets)
      lib.folders = lib.folders.filter(other => other !== f)
    }
  })) return
  close()
  reveal(mode.value === '删除报文' ? view.folder : '')
}
let source: { packet:string, folder:string } | undefined
function startMove(e: DragEvent, f: Folder, p?: Packet) {
  source = {folder:f.id,packet:p?.id || ''}
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
}
function move(from: typeof source, to: Folder, index?: number) {
  if (!from) return
  if (!update(lib => {
    if (from.packet) movePacket(lib,from.packet,to.id,index)
    else {
      const list = lib.folders
      const pos = list.findIndex(f => f.id === from.folder)
      const target = list.findIndex(f => f.id === to.id)
      list.splice(target,0,...list.splice(pos,1))
    }
  })) return
  close()
  reveal(from.packet ? to.id : from.folder,from.packet)
}
function drop(f:Folder, p?:Packet) {
  move(source,f,p ? f.packets.findIndex(item => item.id === p.id) : undefined)
  source = undefined
}
const packetAction = computed(() => mode.value === '报文操作')
const position = computed(() => packetAction.value ? group.value.packets.findIndex(p => p.id === view.packet) :
  folders.value.indexOf(group.value))
function step(delta:number) {
  const f = group.value
  const target = position.value + delta
  move({folder:f.id,packet:packetAction.value ? view.packet : ''},packetAction.value ? f : folders.value[target],target)
}
async function copyHex() {
  const hex = selected.value?.hex
  if (!hex) return
  close()
  try { await navigator.clipboard.writeText(hex); emit('notice','已复制') }
  catch {
    const el = document.getElementById('libraryHex')
    if (el) getSelection()?.selectAllChildren(el)
    emit('notice','请按 Ctrl+C 复制')
  }
}
const incoming = ref<Library>()
async function readFile() {
  const chosen = file.value?.files?.[0]
  if (!chosen) return
  file.value!.value = ''
  incoming.value = undefined
  show('导入报文库')
  try {
    if (chosen.size > 8*1024*1024) throw Error('文件不能超过 8 MB')
    incoming.value = readLibrary(await chosen.text())
  } catch (e) { error.value = describe(e) }
}
function importLibrary() {
  if (!incoming.value) return
  let message = ''
  if (!update(lib => {
    const {added,skipped} = mergeLibrary(lib,incoming.value!)
    message = '已导入 ' + added + ' 条，跳过 ' + skipped + ' 条'
  })) return
  close()
  view.query = ''
  view.folded.clear()
  emit('notice',message)
}
function download(folder?:Folder) {
  const json = JSON.stringify(folder ? {version:1, folders:[folder]} : library.value,null,2)
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([json],{type:'application/json'}))
  a.download = 'FrameBack-Library-' + Date.now() + '.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href),30000)
  close()
}
const pending = ref<{name:string,hex:string,generation:number,address:string}>()
const unavailable = computed(() => !s.generation || s.closed || s.disconnecting || s.validating || locked(s))
const stale = computed(() => unavailable.value || pending.value?.generation !== s.generation || pending.value?.address !== endpoint(s))
function confirm(p: Packet) {
  if (unavailable.value) return
  pending.value = {name:p.name,hex:p.hex,generation:s.generation,address:endpoint(s)}
  show('确认发送')
}
function send() {
  if (!pending.value || stale.value || mode.value !== '确认发送') return
  close()
  emit('send',pending.value.hex,pending.value.generation)
  pending.value = undefined
}
</script>

<template>
  <div v-if="open && floating" class="libraryBackdrop" @click="collapse" />
  <div id="library" role="complementary" aria-label="报文库" :inert="!open"
    :class="{ open, floating, moving:moves && !dragging, resizing:dragging }" @keydown.esc.stop="collapse">
    <div class="libraryBody">
      <div id="libraryGrip" role="separator" tabindex="0" aria-orientation="vertical" aria-label="调整报文库宽度"
        :aria-valuemin="260" :aria-valuemax="max" :aria-valuenow="width" data-tip="左右拖动调整宽度，双击还原"
        @pointerdown="drag" @dblclick="preferred=300" @keydown.left.prevent="resize(width+20)"
        @keydown.right.prevent="resize(width-20)" @keydown.home.prevent="preferred=300" />
      <div class="bar">
        <h2>报文库</h2>
        <button id="newPacket" class="icon" aria-label="新建报文" data-tip="新建报文" @click="edit()"><Icon name="plus"/></button>
        <button id="libraryOptions" class="icon dots" aria-label="管理报文库" data-tip="管理报文库" @click="show('管理报文库')">⋯</button>
        <button v-if="floating" class="icon" aria-label="收起报文库" data-tip="收起报文库" @click="collapse"><Icon name="close"/></button>
      </div>
      <label class="librarySearch"><Icon name="search"/><input id="libraryQuery" v-model="view.query" type="search"
        aria-label="搜索报文库" placeholder="搜索名称或 HEX" /></label>
      <div v-if="storageError" class="bad" role="alert">{{ storageError }}</div>
      <div ref="list" class="libraryList" @dragend="source = undefined">
        <div v-for="f in visible" :key="f.id" class="libraryGroup">
          <div class="folderLine" :class="{chosen:f.id===view.folder && !view.packet}"
            :draggable="!view.query" @dragstart="startMove($event,f)" @dragover.prevent @drop.prevent="drop(f)">
            <button class="folderName" :aria-expanded="expanded(f)" :aria-label="f.name" @click="fold(f)">
              <Icon :name="expanded(f)?'down':'next'"/><Icon v-if="f.id" name="folder"/><span>{{ f.name }}</span><small>{{ f.packets.length }}</small>
            </button>
            <button class="icon dots" :aria-label="f.name+' 文件夹操作'" data-tip="文件夹操作" @click="select(f);show('文件夹操作')">⋯</button>
          </div>
          <template v-if="expanded(f)">
            <button v-for="p in f.packets" :key="p.id" class="libraryItem" :class="{chosen:p.id===view.packet}"
              :aria-pressed="p.id===view.packet" :data-tip="p.note || p.name" :draggable="!view.query"
              @dragstart="startMove($event,f,p)" @dragover.prevent @drop.prevent="drop(f,p)"
              @click="select(f,p)" @dblclick="fill(p)" @contextmenu.prevent="select(f,p);show('报文操作')">
              <span>{{ p.name }}</span>
            </button>
          </template>
        </div>
        <div v-if="!visible.length" class="libraryEmpty">无匹配报文</div>
        <button v-else-if="folders.length===1 && !folders[0].packets.length" class="libraryEmpty" @click="edit()"><Icon name="plus"/>新建报文</button>
      </div>
      <div v-if="selected" class="packetDetail">
        <div class="bar"><strong>{{ selected.name }}</strong>
          <button id="packetOptions" class="icon dots" aria-label="报文操作" data-tip="报文操作" @click="show('报文操作')">⋯</button>
        </div>
        <div v-if="selected.note" class="packetNote">{{ selected.note }}</div>
        <code id="libraryHex" class="packetHex" tabindex="0">{{ selected.hex }}</code>
        <div class="libraryActions">
          <button id="packetFill" class="primary" :disabled="locked(s)" @click="fill(selected)">填入</button>
          <button id="packetSend" :disabled="unavailable" @click="confirm(selected)">发送</button>
        </div>
      </div>
    </div>
  </div>
  <input type="file" hidden ref="file" id="libraryFile" accept=".json,application/json" @change="readFile"/>
  <dialog id="libraryDialog" ref="dialog" aria-labelledby="libraryTitle" @cancel.prevent="close">
    <div class="bar"><h2 id="libraryTitle">{{ mode }}</h2>
      <button class="icon" aria-label="关闭" data-tip="关闭" @click="close"><Icon name="close"/></button>
    </div>
    <div v-if="mode==='管理报文库'" class="libraryMenu">
      <button @click="editFolder()">新建文件夹</button>
      <button @click="file?.click()">导入报文库</button>
      <button @click="download()">导出全部</button>
    </div>
    <div v-else-if="packetAction || mode==='文件夹操作'" class="libraryMenu">
      <template v-if="packetAction && selected">
        <button @click="edit(selected)">编辑报文</button>
        <button @click="copyHex">复制报文</button>
        <button @click="edit(selected,true)">创建副本</button>
      </template>
      <template v-else>
        <button @click="edit()">新建报文</button>
        <button v-if="group.id" @click="editFolder(true)">重命名文件夹</button>
        <button @click="download(group)">导出当前文件夹</button>
      </template>
      <button :disabled="position<=0" @click="step(-1)">上移</button>
      <button :disabled="position>=(packetAction?group.packets.length:folders.length)-1" @click="step(1)">下移</button>
      <button v-if="packetAction || group.id" class="bad" @click="show(packetAction?'删除报文':'删除文件夹')">删除</button>
    </div>
    <form v-else-if="editing || mode==='新建文件夹' || mode==='重命名文件夹'" @submit.prevent="save">
      <label>名称<input id="packetName" v-model="draft.name" maxlength="80" data-initial autocomplete="off"/></label>
      <template v-if="editing">
        <label>文件夹<select id="packetFolder" v-model="draft.folder">
          <option v-for="f in folders" :key="f.id" :value="f.id">{{ f.name }}</option>
          <option :value="null">＋ 新建文件夹</option>
        </select></label>
        <label v-if="draft.folder===null">文件夹名称<input id="newPacketFolder" v-model="draft.newFolder" maxlength="80"/></label>
        <label>原始十六进制<textarea id="packetText" class="mono" v-model="draft.hex" spellcheck="false" rows="4"/></label>
        <label>备注<input id="packetNote" v-model="draft.note" maxlength="1000"/></label>
      </template>
      <div class="libraryActions"><button type="button" @click="close">取消</button><button class="primary" id="packetSave">保存</button></div>
    </form>
    <template v-else-if="mode==='确认发送' && pending">
      <strong>{{ pending.name }}</strong>
      <p>{{ s.protocol }}　{{ pending.address }}</p>
      <code class="packetHex" tabindex="0">{{ pending.hex }}</code>
      <p v-if="stale" class="bad">连接已变更，请重新确认</p>
      <p v-else>原样发送　{{ (pending.hex.length+1)/3 }} 字节</p>
      <div class="libraryActions"><button data-initial @click="close">取消</button>
        <button id="packetConfirm" class="primary" :disabled="stale" @click="send">确认发送</button></div>
    </template>
    <template v-else-if="mode==='导入报文库'">
      <p v-if="incoming">共 {{ incoming.folders.reduce((n,f)=>n+f.packets.length,0) }} 条报文。同名文件夹合并，已有的相同报文会跳过。</p>
      <div class="libraryActions"><button data-initial @click="close">取消</button>
        <button class="primary" :disabled="!incoming" @click="importLibrary">导入</button></div>
    </template>
    <template v-else>
      <p v-if="mode==='删除文件夹'">删除「{{ group.name }}」？其中的报文将移至「未分类」。</p>
      <p v-else>删除「{{ selected?.name }}」？</p>
      <div class="libraryActions"><button data-initial @click="close">取消</button><button class="bad" @click="remove">删除</button></div>
    </template>
    <div v-if="error" class="bad" role="alert">{{ error }}</div>
  </dialog>
</template>
