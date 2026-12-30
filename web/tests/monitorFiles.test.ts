import { describe, expect, it } from 'vitest'
import { matrixToRows, parseCsv, parseXlsx, rowsToMatrix, writeCsv, writeXlsx } from '../src/monitorFiles'
import type { MonitorRowConfig } from '../src/library'

const rows: MonitorRowConfig[] = [{
  enabled: true, name: '温度,一号', target: '1', fn: '3', addr: '100', type: 'Float', order: 'WS', scale: '0.1', unit: '℃'
}, {
  enabled: false, name: '阀门', target: '2', fn: '1', addr: '5', type: 'BIT', order: 'BE', scale: '1', unit: ''
}]

describe('monitor files', () => {
  it('round-trips CSV with quoting', () => {
    const csv = writeCsv(rows)
    expect(csv).toContain('"温度,一号"')
    expect(matrixToRows(parseCsv(csv))).toEqual(rows)
  })

  it('round-trips XLSX files', () => {
    const parsed = matrixToRows(parseXlsx(writeXlsx(rows)))
    expect(parsed).toEqual(rows)
  })

  it('exports labels and accepts stable keys plus two-digit function codes', () => {
    const matrix = rowsToMatrix(rows)
    expect(matrix[1][5]).toBe('浮点 32 位')
    expect(matrix[1][6]).toBe('字交换 CD AB')
    matrix[1][5] = 'Float'
    matrix[1][6] = 'WS'
    matrix[1][3] = '03 读保持寄存器'
    expect(matrixToRows(matrix)[0]).toEqual(rows[0])
  })

  it('reports row errors and requires the header', () => {
    const matrix = rowsToMatrix(rows)
    matrix[1][4] = 'abc'
    expect(() => matrixToRows(matrix)).toThrow('第 2 行')
    expect(() => matrixToRows([matrix[1]])).toThrow('表头')
  })

  it('rejects out-of-range addresses and invalid type combinations', () => {
    const matrix = rowsToMatrix(rows)
    matrix[1][4] = '65536'
    expect(() => matrixToRows(matrix)).toThrow('第 2 行：地址范围')
    const incompatible = rowsToMatrix(rows)
    incompatible[2][5] = '浮点 32 位'
    expect(() => matrixToRows(incompatible)).toThrow('第 3 行：数据类型不适用于当前功能码')
    const overflow = rowsToMatrix(rows)
    overflow[1][4] = '65535'
    expect(() => matrixToRows(overflow)).toThrow('第 2 行：当前地址超出寄存器范围')
  })
})
