// @vitest-environment node
import { expect, it } from 'vitest'
import { JSDOM } from 'jsdom'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import type { HtmlPreviewEditContext } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import { HtmlSourceEditService } from '../../src/main/workbench/htmlPreview/HtmlSourceEditService'
import { IDENTITY_MATRIX, composeMatrices, frameCorners, matrixAroundPoint, rotationMatrix, scaleMatrix, transformPoint, translationMatrix } from '../../src/shared/affineGeometry'
import { LocalAuthorTransformGesture } from '../../src/shared/html/authorTransform'
import { patchHtmlAuthoringRecords, readHtmlAuthoringRecords, UnresolvedHtmlAuthoringEdit } from '../../src/shared/html/htmlAuthoringRecords'
import { applyHtmlSourceEdit } from '../../src/shared/html/htmlSourceEdits'
import type { ComponentAuthorGeometryObservation, ComponentAuthorRecord } from '../../src/shared/html/preview/contracts'

const target = (): ComponentAuthorGeometryObservation => ({
  frame: { width: 200, height: 100, transform: [1, 0, 0, 1, 40, 30] },
  parentToInstance: [2, 0, 0, 2, 80, 50], author: {}, boxInsets: { width: 0, height: 0 },
})

it('resizes text width through the parent and host matrix once without scaling glyphs', () => {
  const original = target(), frozen = structuredClone(original), host = [0.5, 0, 0, 0.5, 100, 20] as const
  const corner = frameCorners(original.frame, original.parentToInstance)[1], pointer = transformPoint(host, corner)
  const gesture = new LocalAuthorTransformGesture({ geometry: original, kind: 'text', mode: 'resize', handle: 'e',
    rootToSurface: IDENTITY_MATRIX, pointer, surfaceToPointer: host })
  const edit = gesture.update({ x: pointer.x + 80, y: pointer.y })
  expect(edit.frame).toEqual({ width: 280, height: 100, transform: [1, 0, 0, 1, 40, 30] })
  expect(original).toEqual(frozen)
})

it('scales an image uniformly and starts every update from its frozen frame', () => {
  const original = target(), pointer = frameCorners(original.frame, original.parentToInstance)[1]
  const gesture = new LocalAuthorTransformGesture({ geometry: original, kind: 'image', mode: 'resize', handle: 'e',
    rootToSurface: IDENTITY_MATRIX, pointer, surfaceToPointer: IDENTITY_MATRIX })
  gesture.update({ x: pointer.x + 20, y: pointer.y })
  const edit = gesture.update({ x: pointer.x + 200, y: pointer.y })
  expect(edit.frame.width).toBe(200)
  expect(edit.frame.height).toBe(100)
  expect(edit.frame.transform.slice(0, 4)).toEqual([1.5, 0, 0, 1.5])
})

it('compiles border-box width and parent-scaled movement into existing content-box and author increments', () => {
  const geometry = { frame: { width: 240, height: 80, transform: [1, 0, 0, 1, 40, 30] as [number, number, number, number, number, number] },
    parentToInstance: [2, 0, 0, 2, 80, 50] as [number, number, number, number, number, number], author: { translateX: 12, width: 200 }, boxInsets: { width: 40, height: 20 } }
  const root = [0.5, 0, 0, 0.5, 0, 0] as const, pointer = transformPoint(root, frameCorners(geometry.frame, geometry.parentToInstance)[1])
  const resize = new LocalAuthorTransformGesture({ geometry, kind: 'text', mode: 'resize', handle: 'e', rootToSurface: root, surfaceToPointer: IDENTITY_MATRIX, pointer })
  expect(resize.update({ x: pointer.x + 60, y: pointer.y }).geometry).toEqual({ width: 260 })
  const drag = new LocalAuthorTransformGesture({ geometry, kind: 'text', mode: 'drag', rootToSurface: root, surfaceToPointer: IDENTITY_MATRIX, pointer })
  drag.update({ x: pointer.x + 10, y: pointer.y })
  expect(drag.update({ x: pointer.x + 50, y: pointer.y }).geometry).toEqual({ translateX: 62 })
  expect(geometry.author).toEqual({ translateX: 12, width: 200 })
})

it('keeps the intended handle frame when the source rotates around its center and that center changes with text width', () => {
  const source = rotationMatrix(Math.PI / 6), origin = { x: 100, y: 50 }, base = matrixAroundPoint(source, origin)
  const geometry = { frame: { width: 200, height: 100, transform: [...composeMatrices(translationMatrix(40, 60), base)] as [number, number, number, number, number, number] },
    parentToInstance: [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number], author: {}, boxInsets: { width: 0, height: 0 },
    sourceOffset: { current: { x: base[4], y: base[5] }, widthDelta: { x: (1 - source[0]) / 2, y: -source[1] / 2 },
      heightDelta: { x: -source[2] / 2, y: (1 - source[3]) / 2 } } }
  const parent = [0.7, 0, 0, 0.7, 80, 20] as const, at = (x: number, y: number) => transformPoint(parent, transformPoint(geometry.frame.transform, { x, y }))
  for (const kind of ['text', 'image'] as const) {
    const gesture = new LocalAuthorTransformGesture({ geometry, kind, mode: 'resize', handle: 'e', rootToSurface: parent,
      surfaceToPointer: IDENTITY_MATRIX, pointer: at(200, 50) })
    const update = gesture.update(at(250, 50)), patch = update.geometry
    const nextWidth = patch.width ?? 200, nextHeight = patch.height ?? 100
    const consumed = composeMatrices(translationMatrix(40, 60), translationMatrix(patch.translateX ?? 0, patch.translateY ?? 0),
      rotationMatrix((patch.rotation ?? 0) * Math.PI / 180), scaleMatrix(patch.scaleX ?? 1, patch.scaleY ?? patch.scaleX ?? 1),
      matrixAroundPoint(source, { x: nextWidth / 2, y: nextHeight / 2 }))
    update.frame.transform.forEach((expected, index) => expect(consumed[index]).toBeCloseTo(expected, 8))
    if (kind === 'text') expect(patch.width).toBeCloseTo(250)
    else expect(patch.scaleX).toBeCloseTo(1.25)
  }
})

async function editParagraph(source: string, change: Parameters<HtmlSourceEditService['edit']>[0]['change'], scriptCreated = false) {
  const identity = { documentId: 'draft', epoch: 'epoch', leaseId: 'lease', loadId: 'load', bindingVersion: 0 }
  const session = await DocumentSession.create({ documentId: identity.documentId, epoch: identity.epoch,
    model: { kind: 'text', source, resources: { assets: {}, components: {} } }, binding: { kind: 'untitled', suggestedName: 'draft.html' } },
  new TextDriver(), { async append() {}, async save() { throw new Error('Unexpected save') } })
  const service = new HtmlSourceEditService({ async readDocument() { return session.read() },
    execute: operation => session.execute(operation), withFileAccess() { throw new Error('Unexpected file access') } })
  const preview: HtmlPreviewEditContext = { lease: { ...identity, revision: 0, url: 'https://preview.invalid' },
    tabId: 'tab', rootRealPath: '', entryRealPath: '', bindingPath: '', snapshot: session.read() }
  const report = { handle: 'p', kind: 'text' as const, rawText: 'Original', sectionOrder: null, scriptCreated, bindingStatus: 'bound' as const,
    domPath: [{ name: 'html', index: 0 }, { name: 'body', index: 1 }, { name: 'p', index: 0 }],
    attributeName: null, rect: { x: 20, y: 10, width: 100, height: 30 },
    authoring: { authorKey: 'p', record: { kind: 'text' as const, overrides: {},
      binding: { kind: 'dom' as const, path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0 }], textIndex: 0, baseline: 'Original' } } } }
  await service.resolveTarget({ type: 'html-preview.resolve-target', leaseId: 'lease', loadId: 'load', revision: 0, targets: [report] }, preview)
  const result = await service.edit({ ...identity, type: 'html-preview.edit', target: 'p', baseRevision: 0,
    operationId: 'edit', change }, preview)
  expect(result).toMatchObject({ status: 'applied', revision: 1 })
  const { model } = session.read()
  if (model.kind !== 'text') throw new Error('Expected text source')
  expect(readHtmlAuthoringRecords(model.source)).toEqual({})
  await session.execute({ documentId: identity.documentId, epoch: identity.epoch, baseRevision: 1,
    operationId: 'undo', actor: 'human', mutation: { type: 'undo' } })
  expect(session.read().model).toEqual(preview.snapshot.model)
  return model.source
}

it('commits the completed local gesture once through canonical History and undoes the whole drag', async () => {
  const geometry = { frame: { width: 100, height: 30, transform: [1, 0, 0, 1, 20, 10] as [number, number, number, number, number, number] },
    parentToInstance: [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number], author: {}, boxInsets: { width: 0, height: 0 } }
  const gesture = new LocalAuthorTransformGesture({ geometry, kind: 'text', mode: 'drag', rootToSurface: IDENTITY_MATRIX, surfaceToPointer: IDENTITY_MATRIX, pointer: { x: 30, y: 20 } })
  gesture.update({ x: 50, y: 20 })
  const next = gesture.update({ x: 80, y: 40 })
  const source = '<html><body><p>Original</p><p>Neighbor</p></body></html>'
  const updated = await editParagraph(source, { kind: 'geometry', geometry: next.geometry })
  expect(updated).toContain('translate: 50px 20px')
  expect(updated).toContain('>Original</p><p>Neighbor</p>')
})

it('moves only the second identical object and resolves a fresh text address after cold serialization', async () => {
  const source = '<html><body><p>same</p><p>same</p></body></html>'
  const moved = patchHtmlAuthoringRecords(source, { second: { kind: 'text', binding: { kind: 'dom', textIndex: 0, baseline: 'same',
    path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 1 }] }, overrides: { geometry: { translateX: 42 } } } })
  const model = createGlxModel({ title: 'Twin paragraphs', files: { 'index.html': Buffer.from(moved) } })
  const reopened = modelToProjectData(await readGlxModel(await createGlxBytes(model))).files['index.html'] as string
  const edit = (from: number) => applyHtmlSourceEdit(reopened, { type: 'text', target: { kind: 'text', from, to: from + 4 }, text: 'Changed' })
  expect(edit(source.lastIndexOf('same')).ok).toBe(false)
  const result = edit(reopened.lastIndexOf('same'))
  if (!result.ok) throw new Error(result.message)
  const doc = new JSDOM(result.source).window.document
  expect([...doc.querySelectorAll('p')].map(p => [p.textContent, p.style.translate])).toEqual([['same', ''], ['Changed', '42px 0px']])
  expect(readHtmlAuthoringRecords(result.source)).toEqual({})
})

it('applies a frozen text reply after remount without overwriting newer geometry, manual text or another object', () => {
  const source = '<body><p id="title">Original</p><p>Neighbor</p></body>'
  const reply: ComponentAuthorRecord = { kind: 'text', binding: { kind: 'dom', textIndex: 0, baseline: 'Original',
    path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0, attributes: { id: 'title' } }] }, overrides: { text: 'Revised' } }
  const moved = patchHtmlAuthoringRecords(source, { title: { ...reply, overrides: { geometry: { translateY: 19 } } } })
  const current = moved.replace('Neighbor', 'Manual neighbor')
  const edited = patchHtmlAuthoringRecords(current, { title: structuredClone(reply) })
  expect(edited).toContain('translate: 0px 19px')
  expect(edited).toContain('>Revised</p><p>Manual neighbor</p>')
  expect(() => patchHtmlAuthoringRecords(current.replace('Original', 'Manual title'), { title: reply })).toThrow(UnresolvedHtmlAuthoringEdit)
})

it('edits the proven dynamic assignment as one undoable source change, preserving the live script', async () => {
  const source = '<html><body><p></p><script>document.querySelector("p").textContent="Original"</script></body></html>'
  const updated = await editParagraph(source, { kind: 'text', value: 'Revised' }, true)
  expect(updated).toBe(source.replace('Original', 'Revised'))
  const doc = new JSDOM(updated, { runScripts: 'dangerously' }).window.document
  expect(doc.querySelector('p')?.textContent).toBe('Revised')
})
