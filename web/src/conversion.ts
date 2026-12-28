export const formats = ['HEX', 'ASCII', '十进制', '二进制'] as const
export type ConversionFormat = typeof formats[number]

export function parseHex(text: string): string {
  if (!text.trim()) throw new Error('请输入十六进制报文')

  let compact = ''
  let splitByte = false
  for (const character of text) {
    if (/\s/.test(character)) {
      splitByte ||= compact.length % 2 !== 0
      continue
    }
    if (!/^[\da-f]$/i.test(character))
      throw new Error('只允许十六进制字符 0–9、A–F 和空白')
    compact += character
  }
  if (splitByte || compact.length % 2 !== 0)
    throw new Error('每个字节需要两位十六进制字符')
  return compact.match(/.{2}/g)!.map(byte => byte.toUpperCase()).join(' ')
}

export function decodeFormat(format: ConversionFormat, text: string): number[] {
  if (format === 'HEX') {
    const hex = parseHex(text)
    return hex.split(' ').map(byte => Number.parseInt(byte, 16))
  }
  if (format === 'ASCII') {
    const bytes: number[] = []
    for (let index = 0; index < text.length; index++) {
      if (text[index] === '\\') {
        if (text[index + 1] === '\\') { bytes.push(92); index++; continue }
        if (!/^\\x[\da-f]{2}/i.test(text.slice(index)))
          throw new Error('转义格式应为 \\xHH')
        bytes.push(Number.parseInt(text.slice(index + 2, index + 4), 16))
        index += 3
      } else {
        const code = text.charCodeAt(index)
        if (code > 127) throw new Error('请输入 ASCII 字符')
        bytes.push(code)
      }
    }
    return bytes
  }

  const parts = text.trim().split(/\s+/)
  if (format === '十进制') {
    if (parts.some(value => !/^\d+$/.test(value) || Number(value) > 255))
      throw new Error('每个字节应为 0 至 255 的整数')
    return parts.map(Number)
  }
  if (parts.some(value => !/^(?:[01]{8})+$/.test(value)))
    throw new Error('每个字节需要 8 位二进制数字')
  return parts.join('').match(/.{8}/g)!.map(value => Number.parseInt(value, 2))
}

export function formatBytes(bytes: readonly number[]): [string, string, string, string] {
  const hex = bytes.map(value => value.toString(16).toUpperCase().padStart(2, '0')).join(' ')
  const ascii = bytes.map(value => value === 92 ? '\\\\' : value >= 32 && value <= 126
    ? String.fromCharCode(value)
    : '\\x' + value.toString(16).toUpperCase().padStart(2, '0')).join('')
  return [hex, ascii, bytes.join(' '), bytes.map(value => value.toString(2).padStart(8, '0')).join(' ')]
}
