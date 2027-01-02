import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(dir, entry.name)
    return entry.isDirectory() ? sourceFiles(file) : [file]
  })
}
const files = [
  ...sourceFiles(path.join(root, 'web/src')),
  path.join(root, 'README.md'),
  path.join(root, 'FrameBack-MVP产品设计.md'),
]

const deprecatedTerms = [
  '别名',
  '原始帧',
  '单元标识',
  '客户端',
  '服务端',
  '连续采样',
  '回填',
  '查看差异',
  '退出对比',
  '0 (OFF)',
  '1 (ON)',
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
