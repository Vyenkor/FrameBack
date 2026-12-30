import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { byteOrders, dataTypes } from './dataTypes'
import { monitorConfigIssue } from './monitor'
import type { MonitorRowConfig } from './library'

export const monitorHeaders = ['启用','名称','单元/站号','功能码','地址','数据类型','字节序','比例','单位']

function escapeXml(value: string) {
  return value.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')
}
function unescapeXml(value: string) {
  return value.replace(/&quot;/g,'"').replace(/&gt;/g,'>').replace(/&lt;/g,'<').replace(/&amp;/g,'&')
}
function columnName(index: number) {
  let name = ''
  for (let n = index + 1; n; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name
  return name
}
function columnIndex(name: string) {
  return [...name].reduce((sum, char) => sum * 26 + char.charCodeAt(0) - 64, 0) - 1
}
export function rowsToMatrix(rows: MonitorRowConfig[]) {
  return [
    monitorHeaders,
    ...rows.map(row => [
      row.enabled ? '是' : '否', row.name, row.target, row.fn.padStart(2, '0'), row.addr,
      dataTypes[row.type], byteOrders[row.order], row.scale, row.unit
    ])
  ]
}
export function matrixToRows(matrix: unknown[][]): MonitorRowConfig[] {
  const header = (matrix[0] || []).map(cell => String(cell ?? '').trim())
  if (!monitorHeaders.every((name, index) => header[index] === name))
    throw new Error('表头必须为：' + monitorHeaders.join('、'))
  const typeByLabel = new Map(Object.entries(dataTypes).flatMap(([key, label]) => [[key, key], [label, key]]))
  const orderByLabel = new Map(Object.entries(byteOrders).flatMap(([key, label]) => [[key, key], [label, key]]))
  const rows: MonitorRowConfig[] = []
  for (const [index, raw] of matrix.slice(1).entries()) {
    const cells = Array.from({ length: 9 }, (_, i) => String(raw?.[i] ?? '').trim())
    if (cells.every(cell => !cell)) continue
    const line = index + 2
    const fail = (message: string): never => { throw new Error(`第 ${line} 行：${message}`) }
    const enabledText = cells[0].toLowerCase()
    if (!['是','否','true','false','1','0','yes','no'].includes(enabledText)) fail('启用必须是“是”或“否”')
    const fn = cells[3].match(/^0?([1-4])(?:\s|$)/)?.[1]
    if (!fn) fail('功能码必须是 01 至 04')
    if (!/^\d+$/.test(cells[2])) fail('单元/站号必须是整数')
    if (!/^\d+$/.test(cells[4])) fail('地址必须是整数')
    const type = typeByLabel.get(cells[5]) || typeByLabel.get(cells[5].toUpperCase())
    const order = orderByLabel.get(cells[6]) || orderByLabel.get(cells[6].toUpperCase())
    if (!type) fail('数据类型无法识别')
    if (!order) fail('字节序无法识别')
    if (!Number.isFinite(Number(cells[7] || '1'))) fail('比例必须是数字')
    if (rows.length >= 500) fail('变量表不能超过 500 行')
    const row: MonitorRowConfig = {
      enabled: ['是','true','1','yes'].includes(enabledText),
      name: cells[1], target: cells[2], fn: fn as MonitorRowConfig['fn'], addr: cells[4],
      type: type as MonitorRowConfig['type'], order: order as MonitorRowConfig['order'],
      scale: cells[7] || '1', unit: cells[8]
    }
    const issue = monitorConfigIssue(row)
    if (issue) fail(issue)
    rows.push(row)
  }
  if (!rows.length) throw new Error('文件中没有变量行')
  return rows
}

function csvCell(value: unknown) {
  const text = String(value ?? '')
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text
}
export function writeCsv(rows: MonitorRowConfig[]) {
  return '\ufeff' + rowsToMatrix(rows).map(row => row.map(csvCell).join(',')).join('\r\n')
}
export function parseCsv(text: string) {
  const rows: string[][] = []
  let cell = '', row: string[] = [], quoted = false
  const pushCell = () => { row.push(cell); cell = '' }
  const pushRow = () => { pushCell(); rows.push(row); row = [] }
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { cell += '"'; i++ }
      else if (char === '"') quoted = false
      else cell += char
    } else if (char === '"' && !cell) quoted = true
    else if (char === ',') pushCell()
    else if (char === '\n') pushRow()
    else if (char !== '\r') cell += char
  }
  if (cell || row.length) pushRow()
  if (rows[0]?.[0]) rows[0][0] = rows[0][0].replace(/^\ufeff/, '')
  return rows.filter(cells => cells.some(value => value.trim()))
}

function sheetXml(matrix: unknown[][]) {
  const rows = matrix.map((row, rowIndex) => '<row r="' + (rowIndex + 1) + '">' + row.map((value, colIndex) => {
    const ref = columnName(colIndex) + (rowIndex + 1)
    return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(String(value ?? ''))}</t></is></c>`
  }).join('') + '</row>').join('')
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' + rows + '</sheetData></worksheet>'
}
export function writeXlsx(rows: MonitorRowConfig[]) {
  const matrix = rowsToMatrix(rows)
  const files = {
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="变量表" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': sheetXml(matrix)
  }
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)])))
}

function sharedStrings(files: Record<string, Uint8Array>) {
  const text = files['xl/sharedStrings.xml'] ? strFromU8(files['xl/sharedStrings.xml']) : ''
  return [...text.matchAll(/<(?:\w+:)?si\b[\s\S]*?<\/(?:\w+:)?si>/g)].map(match =>
    unescapeXml([...match[0].matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)].map(part => part[1]).join('')))
}
function sheetPath(files: Record<string, Uint8Array>) {
  if (files['xl/worksheets/sheet1.xml']) return 'xl/worksheets/sheet1.xml'
  return Object.keys(files).find(name => /^xl\/worksheets\/[^/]+\.xml$/.test(name))
}
export function parseXlsx(data: Uint8Array) {
  let files: Record<string, Uint8Array>
  try { files = unzipSync(data) } catch { throw new Error('Excel 文件无法读取') }
  const path = sheetPath(files)
  if (!path) throw new Error('Excel 文件中没有工作表')
  const xml = strFromU8(files[path])
  const strings = sharedStrings(files)
  const matrix: string[][] = []
  const cellPattern = /<(?:\w+:)?c\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?c>|<(?:\w+:)?c\b([^>]*)\/>/g
  for (const match of xml.matchAll(cellPattern)) {
    const attrs = match[1] || match[3] || ''
    const body = match[2] || ''
    const ref = attrs.match(/\br="([A-Z]+)(\d+)"/)
    if (!ref) continue
    const type = attrs.match(/\bt="([^"]+)"/)?.[1]
    const valueText = type === 'inlineStr'
      ? [...body.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)].map(part => part[1]).join('')
      : body.match(/<(?:\w+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?v>/)?.[1] ?? ''
    let value = unescapeXml(valueText)
    if (type === 's') value = strings[Number(valueText)] ?? ''
    const rowIndex = Number(ref[2]) - 1
    const colIndex = columnIndex(ref[1])
    matrix[rowIndex] ??= []
    matrix[rowIndex][colIndex] = value
  }
  return matrix.map(row => row ?? [])
}
