import { parseHex } from './conversion'

export type Packet = { id: string, name: string, hex: string, note: string }
export type Folder = { id: string, name: string, packets: Packet[] }
export type Library = { version: 1, folders: Folder[] }
export const libraryKey = 'FrameBack.packetLibrary.v1'
export const emptyLibrary = (): Library => ({ version: 1, folders: [{ id:'', name:'未分类', packets:[] }] })

export function validName(value: string) {
  const name = value.trim()
  if (!name || name.length > 80 || /[\r\n]/.test(name)) throw Error('名称应为 1 至 80 个字符')
  return name
}

// Validate the entire file and strip extra properties before changing the local library.
export function readLibrary(text: string): Library {
  const invalid = Error('请选择有效的 FrameBack 报文库文件')
  let input: Library
  try { input = JSON.parse(text) } catch { throw invalid }
  if (input?.version !== 1 || !Array.isArray(input.folders) || !input.folders.length) throw invalid
  const ids = new Set<string>()
  const names = new Set<string>()
  function unique(id: string) {
    if (typeof id !== 'string' || id.length > 80 || ids.has(id)) throw invalid
    ids.add(id)
    return id
  }
  const folders = input.folders.map(folder => {
    if (typeof folder?.name !== 'string' || !Array.isArray(folder.packets)) throw invalid
    const id = unique(folder.id)
    const name = validName(folder.name)
    if (names.has(name) || (name === '未分类') !== (id === '')) throw invalid
    names.add(name)
    const packets = folder.packets.map(p => {
      if (!p?.id || typeof p.name !== 'string' || typeof p.hex !== 'string' ||
          typeof p.note !== 'string' || p.note.length > 1000) throw invalid
      return { id:unique(p.id), name:validName(p.name), hex:parseHex(p.hex), note:p.note }
    })
    return { id, name, packets }
  })
  return { version:1, folders }
}

export function mergeLibrary(target: Library, incoming: Library) {
  let added = 0, skipped = 0
  for (const source of incoming.folders) {
    let folder = target.folders.find(f => f.name === source.name)
    if (!folder) {
      folder = { id:crypto.randomUUID(), name:source.name, packets:[] }
      target.folders.push(folder)
    }
    const signature = (p: Packet) => JSON.stringify([p.name, p.hex, p.note])
    const known = new Set(folder.packets.map(signature))
    for (const packet of source.packets) {
      const key = signature(packet)
      if (known.has(key)) { skipped++; continue }
      known.add(key)
      folder.packets.push({ ...packet, id:crypto.randomUUID() })
      added++
    }
  }
  return { added, skipped }
}

export function movePacket(lib: Library, id: string, folderId: string, index?: number) {
  const from = lib.folders.find(f => f.packets.some(p => p.id === id))
  const to = lib.folders.find(f => f.id === folderId)
  if (!from || !to) return
  const [packet] = from.packets.splice(from.packets.findIndex(p => p.id === id), 1)
  to.packets.splice(index ?? to.packets.length, 0, packet)
}

export function findPackets(lib: Library, query: string) {
  const text = query.trim().toLowerCase()
  const hex = text.replace(/\s/g, '')
  if (!text) return lib.folders
  return lib.folders.map(f => ({...f, packets:f.packets.filter(p =>
    p.name.toLowerCase().includes(text) || p.hex.replaceAll(' ','').toLowerCase().includes(hex))
  })).filter(f => f.packets.length)
}
