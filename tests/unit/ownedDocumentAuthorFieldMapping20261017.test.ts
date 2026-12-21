// @vitest-environment node
import { expect, it } from 'vitest'
import { patchHtmlAuthoringRecords, UnresolvedHtmlAuthoringEdit } from '../../src/shared/html/htmlAuthoringRecords'
import { decorateHtmlFrameAuthoring } from '../../src/shared/html/htmlFrameAuthoring'
import { locateInlineFrame } from '../../src/shared/html/htmlSourceLocator'
import type { ComponentAuthorRecord } from '../../src/shared/html/preview/contracts'
import { replayScriptBytes } from '../../src/shared/html/v2/organizeRemapVerify'

const frame = (id: string) => '<iframe id="' + id + '" srcdoc="<h2 id=&quot;title&quot;>Original</h2>"></iframe>'
const source = '<h2 id="title">Original</h2>' + frame('primary') + frame('sibling')
const edit = (text: string, baseline = 'Original'): ComponentAuthorRecord => ({
  kind: 'text', scope: { 'html:frame': '/id:primary' },
  binding: { kind: 'dom', baseline, textIndex: 0,
    path: [{ tag: 'body', index: 1 }, { tag: 'h2', index: 0, attributes: { id: 'title' } }] },
  overrides: { text },
})
const child = (html: string, id: string) => locateInlineFrame(html, '/id:' + id)?.attribute.decodedValue

it('re-resolves the exact inline child for a second edit after inserting an equal sibling', () => {
  const first = patchHtmlAuthoringRecords(source, { title: edit('Changed') })
  const next = patchHtmlAuthoringRecords(frame('inserted') + first, { title: edit('Changed again', 'Changed') })
  expect(child(next, 'primary')).toBe('<h2 id="title">Changed again</h2>')
  for (const id of ['inserted', 'sibling']) expect(child(next, id)).toBe('<h2 id="title">Original</h2>')
  expect(next).toContain('<h2 id="title">Original</h2>')
  expect(next).not.toContain('data-cw-author-key')
  expect(replayScriptBytes(next)).toBe(0)
})

it('refuses a changed child value, an unrelated scope and a duplicate frame identity', () => {
  const once = patchHtmlAuthoringRecords(source, { title: edit('Human') })
  for (const stale of [once, source.replace('primary', 'other'), frame('primary') + source])
    expect(() => patchHtmlAuthoringRecords(stale, { title: edit('AI') })).toThrow(UnresolvedHtmlAuthoringEdit)
  expect(child(once, 'primary')).toContain('Human')
})

it('never recycles a child-document binding as an edit to the parent page', () => {
  const stale = { ...edit('Wrong'), scope: { 'document:path': 'pending:0:frame-key' } }
  expect(() => patchHtmlAuthoringRecords(frame('inserted') + source, { title: stale })).toThrow(UnresolvedHtmlAuthoringEdit)
})

it('strips preview-only frame identities on export without losing anonymous source edits', () => {
  const source = '<iframe srcdoc="<h2 id=&quot;title&quot;>Original</h2>"></iframe>' + frame('peer')
  const decorated = decorateHtmlFrameAuthoring(source, 'window.preview = true')
  const title = { ...edit('New title'), scope: { 'html:frame': '/srcdoc:0' } }
  const saved = patchHtmlAuthoringRecords(decorated, { title })
  expect(saved).not.toContain('data-cw-frame-key')
  expect(saved).not.toContain('cw-html-frame-bootstrap')
  expect(locateInlineFrame(saved, '/srcdoc:0')?.attribute.decodedValue).toContain('New title')
  expect(child(saved, 'peer')).toContain('Original')
})
