// @vitest-environment node
import { expect, it } from 'vitest'
import { JSDOM } from 'jsdom'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import { HtmlSourceEditService } from '../../src/main/workbench/htmlPreview/HtmlSourceEditService'
import { editParagraphSource } from '../../src/shared/html/paragraphEdit'
import type { HtmlPreviewTargetReport } from '../../src/shared/html/preview/contracts'
import { readHtmlSourceDocument } from '../../src/shared/html/htmlSourceParser'

function field(rawText: string, ...steps: [string, number][]): HtmlPreviewTargetReport {
  return { handle: 'text', kind: 'text', rawText, sectionOrder: null, scriptCreated: false,
    domPath: [{ name: 'html', index: 0 }, { name: 'body', index: 1 }, ...steps.map(([name, index]) => ({ name, index }))],
    attributeName: null, rect: { x: 0, y: 0, width: 80, height: 30 } }
}

it('updates the local speaker once across several original runs, preserving quotes, markup and same-text neighbours', () => {
  const row = `<p>A <i>blue<br>bird</i> sings<button data-say='A blue bird sings' aria-label="朗读：A blue bird sings">▶</button></p>`
  const source = '<body>' + row + row + '</body>'
  const cached = readHtmlSourceDocument(source)
  const expected = structuredClone(cached)
  const updated = editParagraphSource(source, [
    { run: field(' sings', ['p', 1]), value: ' chirps' },
    { run: field('blue', ['p', 1], ['i', 0]), value: 'red & "gold"' },
    { run: field('A ', ['p', 1]), value: "Amy's " },
  ])
  expect(updated).toContain(row)
  expect(updated).toContain(`data-say='Amy&#39;s red &amp; "gold" bird chirps'`)
  expect(updated).toContain(`aria-label="朗读：Amy's red &amp; &quot;gold&quot; bird chirps"`)
  expect(updated).toContain(`<i>red &amp; "gold"<br>bird</i>`)
  expect(cached).toEqual(expected)
})

it.each(['before', 'after'])('keeps text, narration and line wrapping in one undo when the speaker comes %s', async position => {
  const speaker = '<button title="发音" data-text="Bird">▶</button>'
  const line = '<p style="color:teal">Bird</p>'
  const source = '<body><div>' + (position === 'before' ? speaker + line : line + speaker) + '</div></body>'
  const id = { documentId: 'draft', epoch: 'epoch', leaseId: 'lease', loadId: 'load', bindingVersion: 0 }
  const session = await DocumentSession.create({ documentId: id.documentId, epoch: id.epoch,
    model: { kind: 'text', source, resources: { assets: {}, components: {} } },
    binding: { kind: 'untitled', suggestedName: 'sample.html' } }, new TextDriver(),
  { async append() {}, async save() { throw new Error('Unexpected save') } })
  const service = new HtmlSourceEditService({ async readDocument() { return session.read() },
    execute: operation => session.execute(operation), withFileAccess() { throw new Error('Unexpected file access') } })
  const context = { lease: { ...id, revision: 0, url: 'https://preview.invalid' },
    tabId: 'tab', rootRealPath: '', entryRealPath: '', bindingPath: '', snapshot: session.read() }
  const target = field('Bird', ['div', 0], ['p', position === 'before' ? 1 : 0])
  target.live = { tag: 'p', selector: 'p', text: 'Bird', index: 0, isolated: true, display: 'block',
    movable: true, rotatable: true, translate: 'none', rotate: 'none', scale: 'none',
    textBox: { width: 90, height: 30, fontSize: 16, fontFamily: 'serif', fontWeight: '400', fontStyle: 'normal',
      lineHeight: 'normal', letterSpacing: 'normal', wordSpacing: 'normal', whiteSpace: 'normal', textTransform: 'none',
      wordBreak: 'normal', overflowWrap: 'normal', writingMode: 'horizontal-tb', textIndent: '0px' } }
  await service.resolveTarget({ type: 'html-preview.resolve-target', leaseId: id.leaseId, loadId: id.loadId,
    revision: context.snapshot.revision, targets: [target] }, context)
  const value = 'Duck &\nGoose'
  expect(await service.edit({ ...id, type: 'html-preview.edit', target: target.handle, baseRevision: context.snapshot.revision,
    operationId: 'edit', change: { kind: 'text', value } }, context)).toMatchObject({ status: 'applied' })
  const { model, revision, undoDepth } = session.read()
  expect(undoDepth).toBe(1)
  if (model.kind !== 'text') throw new Error('Expected text')
  const { window } = new JSDOM(model.source)
  try {
    const p = window.document.querySelector('p')!
    expect(p.textContent).toBe(value)
    expect(p.style.whiteSpace).toBe('pre-line')
    expect(p.style.color).toBe('teal')
    expect(window.document.querySelector('button')!.dataset.text).toBe('Duck & Goose')
  } finally { window.close() }
  await session.execute({ documentId: id.documentId, epoch: id.epoch, baseRevision: revision, operationId: 'undo',
    actor: 'human', mutation: { type: 'undo' } })
  expect(session.read().model).toMatchObject({ source })
})
