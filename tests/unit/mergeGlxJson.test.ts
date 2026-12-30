// @vitest-environment node
import { expect, it } from 'vitest'
import { mergedDocumentSource } from '../../src/shared/document/sourceMerge'
import { mergeGlxSource, planGlxSourceMerge } from '../../src/shared/html/v2/mergeGlxSource'

it('offers either move of a single answer and keeps separate edits outside the array', () => {
  const base = '{"answer":[0,1,0],"label":"Q"}'
  const local = '{"answer":[1,0,0],"label":"Q"}'
  const remote = '{"answer":[0,0,1],"label":"New"}'
  expect(mergeGlxSource('quiz.json', base, local, remote)).toBeUndefined()
  const plan = planGlxSourceMerge('quiz.json', base, local, remote)
  expect(plan.conflicts).toMatchObject([{ label: 'JSON · answer', local: '[1,0,0]', remote: '[0,0,1]' }])
  expect(mergedDocumentSource(plan)).toBe('{"answer":[1,0,0],"label":"New"}')
  plan.conflicts[0]!.resolution = plan.conflicts[0]!.remote
  expect(mergedDocumentSource(plan)).toBe(remote)
})

it('keeps independent slot edits even when both authors also corrected one value', () => {
  expect(mergeGlxSource('prices.json', '[1,2,3]', '[4,5,3]', '[1,5,6]')).toBe('[4,5,6]')
})

it('matches equivalent record ids without rewriting the returned spelling', () => {
  const base = '[{"id":"A"}]'
  const local = '[{"id":"B","qty":9},{"id":"A"}]'
  const remote = '[{"id":"A"},{"id":"\\u0042","qty":4}]'
  expect(mergeGlxSource('cards.json', base, local, remote)).toBeUndefined()
  expect(mergeGlxSource('items.json', '[{"id":2,"qty":1}]', '[{"id":2,"qty":9}]',
    '[{"id":2.0,"qty":1}]')).toBe('[{"id":2.0,"qty":9}]')
})

it.each([
  ['1934567890123456780', '1934567890123456781'],
  ['1.00000000000000001', '1'],
  ['1e999', '1e998'],
])('does not mistake a replacement record for the original id %s', (before, after) => {
  const base = `[{"id":${before},"qty":1}]`
  expect(mergeGlxSource('items.json', base, base.replace('"qty":1', '"qty":7'), base.replace(before, after))).toBeUndefined()
})
