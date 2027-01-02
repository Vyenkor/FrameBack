import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(dir, entry.name)
    if (!entry.isDirectory()) return [file]
    return entry.name === 'bin' || entry.name === 'obj' ? [] : sourceFiles(file)
  })
}
const csharpFiles = [
  'FrameBack.Protocol',
  'FrameBack.Transport',
  'FrameBack.Bridge',
  'FrameBack.Desktop',
  'FrameBack.UiHarness',
].flatMap(dir => sourceFiles(path.join(root, dir)))
  .filter(file => file.endsWith('.cs') && !file.split(path.sep).some(part => part === 'bin' || part === 'obj'))
const files = [
  ...sourceFiles(path.join(root, 'web/src')),
  ...csharpFiles,
  path.join(root, 'README.md'),
  path.join(root, 'FrameBack-MVP产品设计.md'),
  path.join(root, 'DESIGN.md'),
  path.join(root, 'DEVELOPMENT.md'),
  path.join(root, 'FrameBack-产品技术栈.md'),
  path.join(root, 'installer/Verify-FrameBackPackage.ps1'),
]

const deprecatedTerms = [
  '别名',
  '原始帧',
  '单元标识',
  '客户端',
  '服务端',
  '连续采样',
  '复用报文',
  '回填',
  '查看差异',
  '退出对比',
  '0 (OFF)',
  '1 (ON)',
  '请选择开或关',
]

describe('user-visible terminology', () => {
  it('does not use deprecated names in product source or documentation', () => {
    const hits: string[] = []
    for (const file of files) {
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/)
      lines.forEach((line, index) => {
        for (const term of deprecatedTerms)
          if (line.includes(term)) hits.push(`${path.relative(root, file)}:${index + 1}: ${term}`)
      })
    }
    expect(hits).toEqual([])
  })
})
