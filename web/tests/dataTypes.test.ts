import { expect, it } from 'vitest'
import { decodeValue, orderedBytes, registerWidth, scaledText } from '../src/dataTypes'

it('orders multi-register bytes for common Modbus layouts', () => {
  const input = [0x07, 0x5B, 0xCD, 0x15]
  expect(Array.from(orderedBytes(input, 'BE'))).toEqual(input)
  expect(Array.from(orderedBytes(input, 'WS'))).toEqual([0xCD, 0x15, 0x07, 0x5B])
  expect(Array.from(orderedBytes(input, 'BS'))).toEqual([0x5B, 0x07, 0x15, 0xCD])
  expect(Array.from(orderedBytes(input, 'LE'))).toEqual([0x15, 0xCD, 0x5B, 0x07])
})

it('decodes integer and floating point values by width', () => {
  expect(registerWidth('U32')).toBe(2)
  expect(registerWidth('F64')).toBe(4)
  expect(decodeValue([0x07, 0x5B, 0xCD, 0x15], 'U32')).toBe(123456789)
  expect(decodeValue([0x15, 0xCD, 0x5B, 0x07], 'U32', 'LE')).toBe(123456789)
  expect(decodeValue([0x3F, 0x80, 0x00, 0x00], 'Float')).toBe(1)
  expect(decodeValue([0xFF, 0xFF], 'I16')).toBe(-1)
  expect(decodeValue([1], 'BIT')).toBe('开')
})

it('scales numeric display without changing bit-oriented text', () => {
  expect(scaledText(12.3456, 0.1, 'MPa')).toBe('1.23456 MPa')
  expect(scaledText('0x3F80', 0.1, 'MPa')).toBe('0x3F80')
})
