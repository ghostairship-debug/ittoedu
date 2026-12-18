// @vitest-environment node
import { strToU8, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { compareProgramCopies, resolvedCopyEdits } from '../../src/renderer/documents/programCopyFiles'

const entry = 'index.html'
const pack = (files: Record<string, string>) => zipSync(Object.fromEntries(
  Object.entries(files).map(([path, text]) => [path, strToU8(text)])))

it('matches a rewrapped project, preserving local changes and leaving new text for explicit selection', () => {
  const original = { [entry]: '<h1>讲座</h1>', 'src/a.ts': 'export const max = 3',
    'src/b.ts': 'export const max = 3', 'workbook.json': '{"value":4}' }
  const updated = pack({ '回件/index.html': original[entry], '回件/src/a.ts': 'export const max = 1',
    '回件/src/new.json': '{"max":2}', '回件/workbook.json': '{"value":9}' })
  const result = compareProgramCopies(entry, ['src/a.ts', 'src/b.ts'], '', pack(original), updated, path => {
    expect(path).toBe('src/a.ts')
    return original['src/a.ts'] + '\n// 人工注释'
  }, 'workbook.json')
  expect(result.notices.join('')).toContain('工作簿')
  expect(resolvedCopyEdits(result.comparisons)).toMatchObject([{ path: 'src/a.ts', next: 'export const max = 1\n// 人工注释' }])
  result.comparisons[1]!.selected = true
  expect(resolvedCopyEdits(result.comparisons)[1]).toEqual({ path: 'src/new.json', before: undefined, next: '{"max":2}' })
})

it('retains the single member workflow and does not apply an unchecked conflict', () => {
  const { comparisons } = compareProgramCopies(entry, ['src/main.ts'], 'src/main.ts',
    strToU8('const n = 19'), strToU8('const n = 29'), () => 'const n = 18')
  expect(comparisons[0]!.plan.conflicts[0]!.resolution).toBeNull()
  comparisons[0]!.selected = false
  expect(resolvedCopyEdits(comparisons)).toEqual([])
})
