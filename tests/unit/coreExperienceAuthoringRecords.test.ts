// @vitest-environment node
import { expect, it } from 'vitest'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { patchHtmlAuthoringRecords, readHtmlAuthoringRecords, UnresolvedHtmlAuthoringEdit } from '../../src/shared/html/htmlAuthoringRecords'
import type { ComponentAuthorRecord } from '../../src/shared/html/preview/contracts'
import { replayScriptBytes } from '../../src/shared/html/v2/organizeRemapVerify'
import { htmlPreviewRequestSchema, htmlPreviewTargetReportSchema } from '../../src/shared/workbench/htmlPreview'
import { htmlSourceEditCommandSchema } from '../../src/shared/html/sourceEditCommands'

const source = '<body><p id="first">Original</p><p id="second">Original</p></body>'
const spot: ComponentAuthorRecord = {
  kind: 'text', binding: { kind: 'dom', baseline: 'Original', textIndex: 0,
    path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0, attributes: { id: 'first' } }] },
  overrides: { text: 'Edited' },
}

it('persists the first text edit in its HTML original and reopens it without an overlay', async () => {
  const updated = patchHtmlAuthoringRecords(source, { first: spot })
  const model = createGlxModel({ title: '内部编辑', files: { 'index.html': Buffer.from(updated) } })
  const reopened = modelToProjectData(await readGlxModel(await createGlxBytes(model))).files['index.html'] as string
  expect(reopened).toBe(source.replace('Original', 'Edited'))
  expect(readHtmlAuthoringRecords(reopened)).toEqual({})
  expect(replayScriptBytes(reopened)).toBe(0)
})

it('merges a delayed text edit with a newer drag and another object while refusing stale text and mismatched bindings', () => {
  const moved = patchHtmlAuthoringRecords(source, { first: { ...spot, overrides: { geometry: { translateX: 35 } } } })
  const draft = moved.replace('id="second">Original', 'id="second">Human')
  const updated = patchHtmlAuthoringRecords(draft, { first: spot })
  expect(updated).toMatch(/translate:\s*35px 0px/)
  expect(updated).toContain('>Edited</p><p id="second">Human</p>')
  for (const changed of [updated, draft.replace('id="first"', 'id="other"')])
    expect(() => patchHtmlAuthoringRecords(changed, { first: spot })).toThrow(UnresolvedHtmlAuthoringEdit)
})

it('carries the same local record through HTML reports and accepts a single source gesture batch', () => {
  const record = { kind: 'text', scope: spot.scope, binding: spot.binding, overrides: { text: 'Edited', geometry: { translateX: 35 } } }
  const report = htmlPreviewTargetReportSchema.parse({ handle: 'hit', kind: 'text', domPath: [], sectionOrder: null,
    rawText: 'Original', attributeName: null, rect: { x: 0, y: 0, width: 100, height: 20 }, scriptCreated: true,
    authoring: { authorKey: 'local-a', record } })
  expect(report.authoring?.record).toEqual(record)
  expect(htmlPreviewRequestSchema.parse({ type: 'html-preview.edit', operationId: 'op', documentId: 'doc', epoch: 'epoch',
    baseRevision: 1, bindingVersion: 1, leaseId: 'lease', loadId: 'load', target: 'hit', change: { kind: 'geometry', geometry: { width: 200 } } }).type).toBe('html-preview.edit')
  expect(htmlSourceEditCommandSchema.parse({ type: 'batch', commands: [
    { type: 'style', target: { kind: 'element', from: 0, to: 10 }, patch: { color: 'blue' } },
    { type: 'move', target: { kind: 'element', from: 0, to: 10 }, parent: { kind: 'element', from: 0, to: 20 }, index: 1 },
  ] }).type).toBe('batch')
})
