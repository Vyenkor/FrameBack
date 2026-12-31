import { describe, expect, it } from 'vitest'
import { bytesToHex, decodeFormat, encodeFormat, formatBytes, formatHexAs, isFormatEmpty, nextFormat, parseHex } from '../src/conversion'

describe('parseHex', () => {
  it('normalizes HEX while preserving byte values and leading zeroes', () => {
    expect(parseHex(' 00aB\t01  ff ')).toBe('00 AB 01 FF')
  })
  it.each([
    ['', '请输入十六进制报文'],
    ['  \n\t', '请输入十六进制报文'],
    ['01 0G', '只允许十六进制字符 0–9、A–F 和空白'],
    ['0 1', '每个字节需要两位十六进制字符'],
    ['01 F', '每个字节需要两位十六进制字符'],
  ])('rejects malformed HEX %j', (input, message) => {
    expect(() => parseHex(input)).toThrow(message)
  })
})

describe('four-format conversion', () => {
  const bytes = [0, 65, 92, 255]
  it('cycles formats in HEX -> ASCII -> 二进制 -> 十进制 -> HEX order', () => {
    expect(nextFormat('HEX')).toBe('ASCII')
    expect(nextFormat('ASCII')).toBe('二进制')
    expect(nextFormat('二进制')).toBe('十进制')
    expect(nextFormat('十进制')).toBe('HEX')
  })
  it('formats HEX, ASCII escapes, decimal and binary together', () => {
    expect(formatBytes(bytes)).toEqual([
      '00 41 5C FF', '\\x00A\\\\\\xFF', '0 65 92 255', '00000000 01000001 01011100 11111111',
    ])
    expect(bytesToHex(bytes)).toBe('00 41 5C FF')
    expect(formatHexAs('00 41 5C FF', 'ASCII')).toBe('\\x00A\\\\\\xFF')
    expect(formatHexAs('00 41 5C FF', '二进制')).toBe('00000000 01000001 01011100 11111111')
    expect(formatHexAs('00 41 5C FF', '十进制')).toBe('0 65 92 255')
    expect(encodeFormat(bytes, 'ASCII')).toBe('\\x00A\\\\\\xFF')
  })
  it('treats ASCII spaces as non-empty bytes while trimming other formats', () => {
    expect(isFormatEmpty('ASCII', ' ')).toBe(false)
    expect(isFormatEmpty('ASCII', '')).toBe(true)
    expect(isFormatEmpty('HEX', '   ')).toBe(true)
    expect(decodeFormat('ASCII', ' ')).toEqual([32])
  })
  it.each([
    ['HEX', '00 41 5C FF'],
    ['ASCII', '\\x00A\\\\\\xFF'],
    ['十进制', '0 65 92 255'],
    ['二进制', '00000000 01000001 01011100 11111111'],
  ] as const)('parses %s back to the same bytes', (format, text) => {
    expect(decodeFormat(format, text)).toEqual(bytes)
  })
  it('accepts a compact multi-byte binary word like the prototype', () => {
    expect(decodeFormat('二进制', '0000000000000001')).toEqual([0, 1])
  })
  it('supports escaped backslash and case-insensitive hex escapes', () => {
    expect(decodeFormat('ASCII', '\\\\\\xAf')).toEqual([92, 175])
  })
  it.each([
    ['ASCII', '\\x0', '转义格式应为 \\xHH'],
    ['ASCII', '汉', '请输入 ASCII 字符'],
    ['十进制', '256', '每个字节应为 0 至 255 的整数'],
    ['十进制', '-1', '每个字节应为 0 至 255 的整数'],
    ['二进制', '0101', '每个字节需要 8 位二进制数字'],
  ] as const)('reports prototype error for %s input', (format, text, message) => {
    expect(() => decodeFormat(format, text)).toThrow(message)
  })
})
