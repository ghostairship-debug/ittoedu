// @vitest-environment node
import { expect, it } from 'vitest'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { wordCopyEdits } from '../../src/renderer/documents/wordCopyMerge'
import type { EmbeddedOfficeSnapshot } from '../../src/shared/workbench/embeddedOffice'

const word = { format: 'docx', id: 'letter' } as const
async function document(...text: string[]) {
  const { bytes } = await applyOfficeContent(undefined, { format: 'docx', operation: 'create',
    blocks: text.map(value => ({ type: 'paragraph' as const, text: value })) })
  return projectEmbeddedOffice({ ...word, bytes })
}
function body(doc: EmbeddedOfficeSnapshot) {
  if (doc.inspection.format !== 'docx') throw new Error()
  return doc.inspection.paragraphs.map(p => p.text)
}

it('merges returned text into the current Word file after a move, retaining its live fields and manual edits', async () => {
  const doc = await document('通知', '各位好！', '计划 28 人', '办公室')
  const linked = await projectEmbeddedOffice({ ...word, bytes: doc.bytes, fieldEdit: {
    type: 'bind', id: 'count', start: 3, text: '28', value: '28', paragraphId: 'p2',
  } })
  const base = await projectEmbeddedOffice({ ...word, bytes: linked.bytes, fieldEdit: { type: 'extract' } })
  const returned = await document('通知', '各位来宾好！', '计划 28 人', '办公室')
  const current = await projectEmbeddedOffice({ ...word, bytes: linked.bytes, content: { format: 'docx', edits: [
    { type: 'paragraph', index: 3, text: '校办公室' }, { type: 'insertParagraph', after: 0, text: '仅供校内' },
  ] } })
  const { edits, notices } = wordCopyEdits(base, returned, current)
  expect(notices).toEqual([])
  const merged = await projectEmbeddedOffice({ ...word, bytes: current.bytes, content: { format: 'docx', edits } })
  expect(body(merged)).toEqual(['通知', '仅供校内', '各位来宾好！', '计划 28 人', '校办公室'])
  expect(merged.fieldInfo?.fields).toMatchObject([{ id: 'count', value: '28', conflict: false }])
  expect(wordCopyEdits(base, returned, merged)).toEqual({ edits: [], notices: [] })
  const changed = await document('通知', '各位好！', '计划 64 人', '办公室')
  expect(wordCopyEdits(base, changed, current).edits).toEqual([])
})

it('keeps the current choice for a real conflict and still applies the other returned change', async () => {
  const base = await document('联欢会', '南门集合', '路线见图', '九点开门')
  const current = await document('联欢会', '西门集合', '路线见图', '九点开门')
  const incoming = await document('联欢会', '东门集合', '路线见图', '八点开门')
  const { edits, notices } = wordCopyEdits(base, incoming, current)
  expect(notices.join('')).toContain('冲突')
  const merged = await projectEmbeddedOffice({ ...word, bytes: current.bytes, content: { format: 'docx', edits } })
  expect(body(merged)).toEqual(['联欢会', '西门集合', '路线见图', '八点开门'])
})

it('does not infer a target by paragraph number in an unrelated or reordered document', async () => {
  const base = await document('甲', '乙', '丙')
  const unrelated = await document('早餐', '午餐', '晚餐')
  const reordered = await document('乙', '甲', '丙')
  expect(wordCopyEdits(base, unrelated, base).edits).toEqual([])
  expect(wordCopyEdits(base, reordered, base).edits).toEqual([])
})

it('leaves a copied sentence alone when no paragraph identity distinguishes it from the edited original', async () => {
  const base = await document('通知', '各位好！', '路线见图', '九点开门')
  const incoming = await document('通知', '各位来宾好！', '路线见图', '八点开门')
  for (const [after, manual] of [[3, '各位好！请带胸卡'], [1, '各位早上好！'], [1, '欢迎来宾。']] as const) {
    const current = await projectEmbeddedOffice({ ...word, bytes: base.bytes, content: { format: 'docx', edits: [
      { type: 'paragraph', index: 1, text: manual },
      { type: 'insertParagraph', after, text: '各位好！' },
    ] } })
    const { edits, notices } = wordCopyEdits(base, incoming, current)
    expect(notices.join('')).toContain('第 2 段')
    const merged = await projectEmbeddedOffice({ ...word, bytes: current.bytes, content: { format: 'docx', edits } })
    expect(body(merged)).toEqual(body(current).map(text => text === '九点开门' ? '八点开门' : text))
  }
})

it('uses a retained paragraph identity instead of a copy and does not attach an edit to a replacement', async () => {
  async function withIds(ids: string[], ...text: string[]) {
    const doc = await document(...text)
    if (doc.inspection.format === 'docx') doc.inspection.paragraphs.forEach((p, i) => { p.paraId = ids[i] })
    return doc
  }
  const ids = ['01', '02', '03']
  const base = await withIds(ids, '通知', '请于东门集合', '办公室')
  const received = await withIds(ids, '通知', '请于西门集合', '办公室')
  const edited = await withIds([...ids, '04'], '通知', '请于东门集合，携带胸卡', '办公室', '请于东门集合')
  const { edits } = wordCopyEdits(base, received, edited)
  const result = await projectEmbeddedOffice({ ...word, bytes: edited.bytes, content: { format: 'docx', edits } })
  expect(body(result)).toEqual(['通知', '请于西门集合，携带胸卡', '办公室', '请于东门集合'])
  const replacement = await withIds(['01', '04', '03'], '通知', '请于东门开会', '办公室')
  expect(wordCopyEdits(base, received, replacement).edits).toEqual([])
})
