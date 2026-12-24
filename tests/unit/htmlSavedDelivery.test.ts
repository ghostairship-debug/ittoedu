// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { compileHtml } from '../../src/core/delivery/html'
import { patchHtmlAuthoringRecords, readHtmlAuthoringRecords, refreshHtmlAuthoringConsumer } from '../../src/shared/html/htmlAuthoringRecords'
import { sourceEditsFromChanges } from '../../src/shared/document/sourceMerge'
import type { ComponentAuthorRecord } from '../../src/shared/html/preview/contracts'
import { legacyHtml } from '../helpers/legacyHtml'

const record: ComponentAuthorRecord = { kind: 'text', binding: { kind: 'dom',
  path: [{ tag: 'p', index: 0 }], textIndex: 0, baseline: 'Original' }, overrides: { text: 'Changed' } }

it('transfers an unambiguous generated caption to its literal in the working file and the offline reader', async () => {
  const program = '<main></main><script>document.querySelector("main").innerHTML = `<p id="one">Original</p><p id="other">Original</p>`</script>'
  const field: ComponentAuthorRecord = { ...record, binding: { ...record.binding, jsxLiteral: true,
    path: [{ tag: 'p', index: 0, attributes: { id: 'one' } }] } }
  const source = legacyHtml(program, { field })
  const changes: { from: number; to: number; inserted: number }[] = []
  const saved = patchHtmlAuthoringRecords(source, readHtmlAuthoringRecords(source), {}, changes)
  expect(saved).toContain('<p id="one">Changed</p><p id="other">Original</p>')
  expect(sourceEditsFromChanges(source, saved, changes)).toBeDefined()
  expect(readHtmlAuthoringRecords(saved)).toEqual({})
  expect(refreshHtmlAuthoringConsumer(saved)).toBe(saved)
  const reader = await compileHtml(source)
  for (const html of [saved, reader]) {
    const { window } = new JSDOM(html, { runScripts: 'dangerously' })
    try {
      expect(Array.from(window.document.querySelectorAll('p'), p => p.textContent)).toEqual(['Changed', 'Original'])
      expect(window.oldSoftware).toBeUndefined()
    } finally { window.close() }
  }
  const missing = legacyHtml(program.replace('id="one"', 'id="renamed"'), { field })
  const retained = refreshHtmlAuthoringConsumer(missing)
  expect(readHtmlAuthoringRecords(retained)).toEqual({ field })
  expect(retained).toContain('<p id="renamed">Original</p>')
  const diagnostics: string[] = []
  const delivered = await compileHtml(missing, '', undefined, '', undefined, '', diagnostics)
  expect(delivered).not.toContain('Changed')
  expect(diagnostics.join()).toContain('1 处旧手改')
})

it('preserves a disconnected revision with no ordinary override for explicit recovery', () => {
  const pending = { ...record, binding: { ...record.binding, textRevision: { baseline: 'Before', text: 'Pending' } }, overrides: {} }
  const source = legacyHtml('<p>New source</p>', { pending })
  expect(readHtmlAuthoringRecords(refreshHtmlAuthoringConsumer(source))).toEqual({ pending })
})

it('moves only the keyed source value when two generated rows use the same words', () => {
  const html = '<main></main><script>const rows=[{id:"a", caption:"Original"},{id:"b", caption:"Original"}];' +
    'document.querySelector("main").innerHTML = rows.map(row => `<article data-key="${row.id}"><b>${row.caption}</b></article>`).join("")</script>'
  const row = { ...record, scope: { 'dom:1:data-key': 'b' }, binding: { ...record.binding,
    path: [{ tag: 'article', index: 0 }, { tag: 'b', index: 0 }] } }
  const migrated = refreshHtmlAuthoringConsumer(legacyHtml(html, { row }))
  expect(migrated).toContain('{id:"a", caption:"Original"},{id:"b", caption:"Changed"}')
  expect(readHtmlAuthoringRecords(migrated)).toEqual({})
  const unknown = { ...row, scope: { 'dom:1:data-key': 'missing' } }
  expect(readHtmlAuthoringRecords(refreshHtmlAuthoringConsumer(legacyHtml(html, { unknown })))).toEqual({ unknown })
})
