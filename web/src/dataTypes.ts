export const dataTypes = {
  BIT: '位', U16: '无符号 16 位', I16: '有符号 16 位',
  U32: '无符号 32 位', I32: '有符号 32 位',
  U64: '无符号 64 位', I64: '有符号 64 位',
  Float: '浮点 32 位', F64: '浮点 64 位', HEX: '十六进制', BIN: '二进制'
} as const
export type DataType = keyof typeof dataTypes

export const byteOrders = {
  BE: '大端 AB CD', WS: '字交换 CD AB', BS: '字节交换 BA DC', LE: '小端 DC BA'
} as const
export type ByteOrder = keyof typeof byteOrders

export const registerWidth = (type: DataType) =>
  type === 'BIT' || type === 'U16' || type === 'I16' || type === 'HEX' || type === 'BIN' ? 1 :
  type === 'U64' || type === 'I64' || type === 'F64' ? 4 : 2

export function orderedBytes(bytes: number[] | Uint8Array, order: ByteOrder): Uint8Array {
  const input = Array.from(bytes)
  if (input.length < 2 || order === 'BE') return Uint8Array.from(input)
  if (order === 'LE') return Uint8Array.from(input.reverse())
  const output: number[] = []
  for (let i = 0; i < input.length; i += 2) {
    const word = input.slice(i, i + 2)
    if (order === 'BS') output.push(...word.reverse())
    else output.unshift(...word)
  }
  return Uint8Array.from(output)
}

export function decodeValue(bytes: number[] | Uint8Array, type: DataType, order: ByteOrder = 'BE'): number | bigint | string {
  if (type === 'BIT') return (bytes[0] ?? 0) & 1 ? '开' : '关'
  const ordered = orderedBytes(bytes, order)
  const view = new DataView(ordered.buffer, ordered.byteOffset, ordered.byteLength)
  switch (type) {
    case 'U16': return view.getUint16(0)
    case 'I16': return view.getInt16(0)
    case 'U32': return view.getUint32(0)
    case 'I32': return view.getInt32(0)
    case 'U64': return view.getBigUint64(0)
    case 'I64': return view.getBigInt64(0)
    case 'Float': return Number(view.getFloat32(0).toPrecision(7))
    case 'F64': return Number(view.getFloat64(0).toPrecision(15))
    case 'HEX': return '0x' + Array.from(ordered, b => b.toString(16).padStart(2, '0').toUpperCase()).join('')
    case 'BIN': return Array.from(ordered, b => b.toString(2).padStart(8, '0')).join('')
  }
}

export function scaledText(value: number | bigint | string, scale: number, unit = '') {
  if (typeof value === 'number' && scale !== 1) value = Number((value * scale).toPrecision(12))
  const numeric = typeof value === 'number' || typeof value === 'bigint'
  const suffix = numeric && unit ? ' ' + unit : ''
  return value + suffix
}
