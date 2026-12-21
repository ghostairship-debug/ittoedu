// @vitest-environment node
import { expect, it } from 'vitest'
import { applyLinkagePlan, originalReads, originalReferenceCounts, replaceOriginal, requireUsedOriginal,
  usedOriginalIds, type LinkageProjectSnapshot } from '../../src/core/office/linkage'

function sources(): LinkageProjectSnapshot {
  return {
    bytes: { book: Uint8Array.of(1), word: Uint8Array.of(2), deck: Uint8Array.of(3) },
    assets: {
      book: { id: 'book', path: '统计.xlsx', workbookVersion: 'v1' },
      word: { id: 'word', path: '公告.docx', officeVersion: 'w1',
        officeCells: { count: { assetId: 'book', sheet: '汇总', cell: 'C3' } } },
      deck: { id: 'deck', path: '报告.pptx', officeVersion: 'p1',
        officeCells: { title: { assetId: 'word', target: { kind: 'field', id: 'count' } } } },
    },
    placements: { slide: { id: 'slide', officeView: { assetId: 'deck', format: 'pptx', slidePart: 'ppt/slides/slide1.xml' } } },
  }
}

it('retains transitive Excel and Word originals until the last PPT view is removed', () => {
  const base = sources()
  base.placements.second = { ...base.placements.slide, id: 'second' }
  expect(Object.fromEntries(originalReferenceCounts(base))).toEqual({ deck: 2, word: 1, book: 1 })
  delete base.placements.slide
  expect(requireUsedOriginal(base, 'book')).toBe('book')
  delete base.placements.second
  expect(usedOriginalIds(base).size).toBe(0)
  expect(() => requireUsedOriginal(base, 'word')).toThrow('已无使用位置')
})

it('rejects a late source write after retarget, a late retarget after write and a newly added consumer', () => {
  const model = sources()
  const edit = replaceOriginal(model, { ...model.assets.book, workbookVersion: 'v2' },
    Uint8Array.of(4), originalReads(model, 'word', 'deck'))
  const change = replaceOriginal(model, { ...model.assets.word,
    officeCells: { count: { assetId: 'book', sheet: '汇总', cell: 'B2' } } }, model.bytes.word, originalReads(model, 'book'))
  const apply = (model: LinkageProjectSnapshot, op: typeof change) => applyLinkagePlan(model, [op]).snapshot
  expect(() => apply(apply(model, edit), change)).toThrow('来源原件已改变')
  expect(() => apply(apply(model, change), edit)).toThrow('来源原件已改变')
  model.placements.grid = { id: 'grid', workbook: { assetId: 'book', sheet: '汇总', range: 'A1:C3' } }
  expect(() => apply(model, edit)).toThrow('引用该原件的内容已变化')
  expect(model.assets.book.workbookVersion).toBe('v1')
})
