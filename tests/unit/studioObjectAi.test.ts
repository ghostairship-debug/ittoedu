import { expect, it } from 'vitest'
import { studioChanges } from '../../src/renderer/workbench/studio/StudioObjectAi'

const item = { id: 'a', label: '标题', values: { text: '手工初稿', x: 20 } }
const sent = { scope: 'design:alpha', items: [item] }
const response = (patch: object) => JSON.stringify({ changes: [{ id: 'a', patch }] })

it('preserves later manual edits to other fields while rejecting a stale target or value', () => {
  const moved = { ...sent, items: [{ ...item, values: { ...item.values, x: 40 } }] }
  const reply = response({ text: '新标题', x: 20 })
  expect(studioChanges(reply, sent, moved)).toEqual([{ id: 'a', patch: { text: '新标题' } }])
  expect(() => studioChanges(response({ x: 30 }), sent, moved)).toThrow('已变动')
  expect(() => studioChanges(reply, sent, { ...sent, scope: 'design:beta' })).toThrow('选区')
  expect(() => studioChanges(reply, sent, { ...sent, items: [] })).toThrow('选区')
})

it('rejects ambiguous, unselected and non-editable changes before any edit is applied', () => {
  for (const id of ['a', 'unselected']) {
    const reply = JSON.stringify({ changes: [{ id: 'a', patch: { x: 12 } }, { id, patch: { text: '越界' } }] })
    expect(() => studioChanges(reply, sent, sent)).toThrow('选区')
  }
  expect(() => studioChanges(response({ text: '新标题', locked: false }), sent, sent)).toThrow('locked')
  expect(() => studioChanges(response({ x: '40' }), sent, sent)).toThrow('属性')
})
