// @vitest-environment node
import { expect, it } from 'vitest'
import { normalizeInteractionInput } from '../../src/core/course/interactionComponentFactory'
import { objectInsertInputSchema } from '../../src/core/tools/toolSchemas'
import { typedProfessionalHtmlDraft } from '../../src/main/workbench/contentApply/application/typedProfessionalHtml'
import type { JsonObject } from '../../src/shared/contracts/component-platform'

const options = [['水滴', '青花圈'], ['叶子', '青花圈'], ['叶子', '无圈']]
const traits = ['水滴', '青花圈']

it('negates the entire predicate, retaining the evidence and shared verdict on the selected option', () => {
  const choice = { rule: { traits, match: 'any', not: true }, options }
  const draft = typedProfessionalHtmlDraft({ kind: 'web', label: '柜外', sourcePath: [0], frame: { width: 600, height: 300,
    transform: [1, 0, 0, 1, 0, 0] }, style: {}, pseudoElements: {}, children: [], decorations: [], sourceRegions: [],
    content: { kind: 'element', tagName: 'guoling-native', attributes: {}, style: {}, pseudoElements: {},
      children: [{ kind: 'text', text: JSON.stringify({ nativeType: 'choice', inputs: { choice,
        feedback: { success: '对，留在柜外。', failure: '这只可以进柜。' } } }) }] } })
  if (draft?.kind !== 'native') throw new Error('Expected native choice')
  const data = draft.draft.data as JsonObject, items = data.options as JsonObject[]
  expect(data).toMatchObject({ contractVersion: 3, selectionMode: 'single', correctOptionIds: [items[2].id] })
  expect(data).not.toHaveProperty('rule')
  expect(items.map(({ text, feedback }) => [text, feedback])).toEqual([
    ['水滴 · 青花圈', '这只可以进柜。水滴、青花圈都有。'],
    ['叶子 · 青花圈', '这只可以进柜。有青花圈，没有水滴。'],
    ['叶子 · 无圈', '对，留在柜外。水滴、青花圈都没有。'],
  ])
})

it('counts only distinct requested attributes and keeps the ordinary single and multiple choice modes', () => {
  for (const [match, expected] of [['all', [0]], ['exactlyOne', [1]], ['any', [0, 1]]] as const) {
    const input = objectInsertInputSchema.parse({ target: 'page', kind: 'choice',
      choice: { rule: { traits: [...traits, '青花圈'], match }, options } })
    const data = normalizeInteractionInput('choice', input.choice), items = data.options as JsonObject[]
    expect(data.correctOptionIds).toEqual(expected.map(index => items[index].id))
    expect(data.selectionMode).toBe(expected.length === 1 ? 'single' : 'multiple')
    if (expected.length > 1) expect(items[1].feedback).toBe('叶子 · 青花圈：有青花圈，没有水滴。')
  }
})
