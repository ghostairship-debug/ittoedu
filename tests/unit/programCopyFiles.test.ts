// @vitest-environment node
import { strToU8, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { compareProgramCopies, resolvedCopyEdits } from '../../src/renderer/documents/programCopyFiles'
import { patchHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'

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

it('merges the authored page separately from the portable replay of a canvas edit', () => {
  const html = '<html><head><title>夏季</title></head><body><main></main></body></html>'
  const copy = (source: string, baseline: string) => strToU8(patchHtmlAuthoringRecords(source, {
    label: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'main', index: 0 }], baseline },
      overrides: { text: '新展览' } },
  }))
  const initial = copy(html, '夏季展览')
  const revised = copy(html.replace('夏季', '秋季'), '秋季展览')
  const current = html.replace('<main>', '<main class="large">')
  const component = 'src/banner.tsx'
  const original = 'export const title = <b>夏季展览</b>'
  const updated = 'export const title = <b>秋季展览</b>'
  const withComponent = (html: Uint8Array, text: string) => zipSync({ [entry]: html, [component]: strToU8(text) })
  const { comparisons } = compareProgramCopies(entry, [component], '', withComponent(initial, original),
    withComponent(revised, updated), path => path === entry ? current : original)
  expect(comparisons[0]!.plan.conflicts).toEqual([])
  const page = { path: entry, before: current, next: current.replace('夏季', '秋季') }
  const label = { path: component, before: original, next: updated,
    rebindings: [{ key: 'label', from: '夏季展览', to: '秋季展览' }] }
  expect(resolvedCopyEdits(comparisons)).toEqual([page, label])
  expect(resolvedCopyEdits(comparisons.map(row => ({ ...row, selected: row.path === entry })))).toEqual([page])
  expect(resolvedCopyEdits(comparisons.map(row => ({ ...row, selected: row.path === component })))).toEqual([label])
  const clash = compareProgramCopies(entry, [], entry, initial, revised, () => html.replace('夏季', '冬季'))
  expect(clash.comparisons[0]!.plan.conflicts[0]!.resolution).toBeNull()
})
