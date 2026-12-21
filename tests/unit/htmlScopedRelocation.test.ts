import { expect, it } from 'vitest'
import { applyHtmlSourceEdit } from '../../src/shared/html/htmlSourceEdits'
import type { ComponentAuthorRecord } from '../../src/shared/html/preview/contracts'
import { locateHtmlAuthorRecordSource } from '../../src/shared/html/htmlSourceLocator'

const invite: ComponentAuthorRecord = {
  kind: 'text', scope: { 'dom:2:data-key': 'late', 'dom:3:data-id': 'library' },
  binding: { kind: 'dom', baseline: '预约', path: [
    { tag: 'body', index: 1 }, { tag: 'section', index: 0 }, { tag: 'article', index: 0 },
    { tag: 'button', index: 0, attributes: { class: 'invite' } }, { tag: 'span', index: 0 },
  ] },
  overrides: { text: '带信赴约' },
}
const button = (name = 'invite') => `<button class="${name}" data-guoling-nav="step.next"><span>预约</span></button>`
const card = (key: string, buttons = button()) => `<article data-key="${key}">${buttons}</article>`
const group = (cards: string, id = 'library') => `<section data-id="${id}">${cards}</section>`

it('keeps the chosen action inside its own nested item after a reorder and an extra layout wrapper', () => {
  const source = group(card('late'), 'museum') + group(card('early') +
    card('late', button('details') + '<div class="is-selected">' + button('invite current') + '</div>'))
  const match = locateHtmlAuthorRecordSource(source, invite, 'invitation')
  const span = match!.valueSpan!
  expect(span.start).toBe(source.lastIndexOf('预约'))
  const changed = applyHtmlSourceEdit(source, { type: 'text', target: { kind: 'text', from: span.start, to: span.end }, text: '带信赴约' })
  expect(changed.ok && changed.source).toBe(source.replace(button('invite current'), button('invite current').replace('预约', '带信赴约')))
  expect(match?.scope).toEqual({ 'dom:3:data-key': 'late', 'dom:4:data-id': 'library' })
  expect(match?.path.at(-2)?.attributes).toEqual({ class: 'invite' })
})

it('relocates a saved visited button without using the transient state as its source address', () => {
  const previous = JSON.parse(JSON.stringify(invite)) as ComponentAuthorRecord
  previous.binding.path[3]!.attributes!.class = 'invite visited'
  const source = group(card('late', button('details visited') + button('invite')))
  expect(locateHtmlAuthorRecordSource(source, previous, 'invitation')?.valueSpan?.start).toBe(source.lastIndexOf('预约'))
  const restored = locateHtmlAuthorRecordSource(group(card('late', button('invite is-visited'))), invite, 'invitation')
  expect(restored?.path.at(-2)?.attributes).toEqual({ class: 'invite' })
})

it.each([
  ['lost key', group(card('early'))],
  ['duplicate key', group(card('late') + card('late'))],
  ['replaced action', group(card('late', button('details')))],
  ['reused parent', group(card('late'), 'museum')],
])('does not borrow a matching label from the old position after %s', (_, html) => {
  expect(locateHtmlAuthorRecordSource(html, invite, 'invitation')).toBeNull()
  expect(locateHtmlAuthorRecordSource(html, invite, 'invitation', true)).toBeNull()
})

it.each([
  ['button', 'value', 'late'],
  ['button', 'aria-controls', 'late-panel'],
  ['span', 'aria-labelledby', 'late-name'],
  ['a', 'href', '#late'],
])('follows the %s %s of a repeated action and keeps it in the relocated path', (tag, name, value) => {
  const action = (id: string) => `<${tag} ${name}="${id}"><strong>预约</strong></${tag}>`
  const html = action('other') + action(value)
  const record: ComponentAuthorRecord = { kind: 'text', overrides: {}, binding: {
    kind: 'dom', baseline: '预约', path: [{ tag: 'body', index: 1 }, { tag, index: 0, attributes: { [name]: value } }, { tag: 'strong', index: 0 }],
  } }
  const match = locateHtmlAuthorRecordSource(html, record, 'action')
  expect(match?.valueSpan?.start).toBe(html.lastIndexOf('预约'))
  expect(match?.path[1]).toEqual({ tag, index: 1, attributes: { [name]: value } })
  expect(locateHtmlAuthorRecordSource(action(value) + action(value), record, 'action')).toBeNull()
})
