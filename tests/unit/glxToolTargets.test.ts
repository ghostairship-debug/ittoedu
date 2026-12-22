// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { childTargets, containsTarget, planTextSelectionReplacement, readTarget, targetFootprint, textSelectionTarget } from '../../src/core/tools/ToolTargets'
import { mapAcknowledgedRange } from '../../src/core/tools/ToolReadCoverage'
import type { DocumentModel } from '../../src/shared/workbench/document'
import { executionContentOutputSchema, executionDocumentReferenceSchema, glxPageSelections } from '../../src/shared/workbench/executionDesktop'

const document = { kind: 'document' } as const
const first = { kind: 'course-surface', surfaceId: 'one' } as const
const selected = { ...first, stateId: 'reveal' }
const image = { kind: 'course-instance', surfaceId: 'one', instanceId: 'cover' } as const
const original = { kind: 'course-asset', assetId: 'library.png' } as const
const json = (value: unknown) => Buffer.from(JSON.stringify(value))
function fixture() {
  const frame = { x: 40, y: 20, w: 320, h: 200, z: 1 }
  return createGlxModel({ title: '图片编辑', entry: 'one.html', files: {
    'two.html': Buffer.from('<p>第二页</p>'),
    'cover.jpg': Buffer.of(1, 2),
    'library.png': Buffer.of(3, 4),
    '.guoling/deck.json': json({
      pages: ['one', 'two'].map(id => ({ id, title: id, path: id + '.html', width: 1280, height: 720 })),
      toc: [{ pageIds: ['one', 'two'] }],
    }),
    '.guoling/canvas.json': json({
      blocks: [{ id: 'cover', pageId: 'one', path: 'cover.jpg', frame }, { id: 'copy', pageId: 'two', path: 'cover.jpg', frame }],
      states: [{ id: 'reveal', name: '显示封面', pageId: 'one', visibleBlockIds: ['cover'] },
        { id: 'other', name: '另一页', pageId: 'two' }], cameras: [],
    }),
  } })
}

describe('GLX v2 tool addresses', () => {
  it('enumerates the actual page, visible blocks and independent originals without offering a manifest range', () => {
    const model = fixture()
    const children = childTargets(model, document).map(child => child.target)
    expect(children).toContainEqual(first)
    expect(children).toContainEqual(original)
    expect(children.some(child => child.kind === 'markdown-range')).toBe(false)
    expect(readTarget(model, selected)).toMatchObject({ id: 'one', path: 'one.html' })
    expect(childTargets(model, selected)).toEqual([{ label: 'cover.jpg', target: { ...image, stateId: 'reveal' } }])
    expect(readTarget(model, image)).toMatchObject({ id: 'cover', pageId: 'one', path: 'cover.jpg' })
    expect(readTarget(model, original)).toEqual({ id: 'library.png', path: 'library.png', size: 2, mimeType: 'image/png' })
    for (const bad of [{ ...original, assetId: 'one.html' }, { kind: 'source-asset', path: 'missing.html' } as const,
      { kind: 'markdown-range', from: 0, to: 1 } as const]) {
      expect(() => readTarget(model, bad)).toThrow()
      expect(containsTarget(document, bad, model)).toBe(false)
    }
  })

  it('reads a current unplaced text original without granting asset writes, binary or private metadata access', () => {
    const model = fixture()
    const target = { kind: 'source-asset', path: '原件/未放置.html' } as const
    const input = { documentId: 'doc', epoch: 'e', revision: 2, writable: [], selection: [target] }
    expect(glxPageSelections(executionDocumentReferenceSchema.parse(input))).toEqual([])
    expect(executionDocumentReferenceSchema.safeParse({ ...input, writable: [target] }).success).toBe(false)
    expect(executionContentOutputSchema.safeParse({ kind: 'content', documentId: input.documentId, target }).success).toBe(false)
    model.resources.assets[target.path] = Buffer.from('修改前')
    const before = targetFootprint(model, target)
    model.resources.assets[target.path] = Buffer.from('人工稿')
    expect(readTarget(model, target)).toBe('人工稿')
    expect(targetFootprint(model, target)).not.toBe(before)
    for (const scope of [document, first, image, target]) expect(containsTarget(scope, target, model)).toBe(false)
    for (const path of ['library.png', '.guoling/deck.json', '../one.html', '未放置.html', 'constructor'])
      expect(() => readTarget(model, { ...target, path })).toThrow()
    delete model.resources.assets[target.path]
    expect(() => readTarget(model, target)).toThrow()
  })

  it('confines block grants to the owning page and state, including reused originals', () => {
    const model = fixture()
    const revealed = { ...image, stateId: 'reveal' }
    const copy = { ...image, surfaceId: 'two', instanceId: 'copy' }
    for (const target of [first, selected, image, revealed, copy, original]) expect(containsTarget(document, target, model)).toBe(true)
    expect(containsTarget(first, revealed, model)).toBe(true)
    expect(containsTarget({ ...first, stateId: null }, revealed, model)).toBe(false)
    expect(containsTarget(selected, revealed, model)).toBe(true)
    expect(containsTarget(selected, image, model)).toBe(false)
    expect(containsTarget(image, revealed, model)).toBe(false)
    expect(containsTarget(image, first, model)).toBe(false)
    expect(containsTarget(first, copy, model)).toBe(false)
    expect(containsTarget(first, { ...original, assetId: 'cover.jpg' }, model)).toBe(false)
    for (const bad of [{ ...image, instanceId: 'copy' }, { ...selected, stateId: 'other' }, { ...image, stateId: 'other' }]) {
      expect(() => readTarget(model, bad)).toThrow()
      expect(containsTarget(first, bad, model)).toBe(false)
    }
  })

  it('detects replacement at an unchanged path and length without invalidating unrelated originals', () => {
    const model = fixture()
    const before = targetFootprint(model, image), other = targetFootprint(model, original)
    model.resources.assets['cover.jpg'] = Buffer.of(8, 9)
    expect(targetFootprint(model, image)).not.toEqual(before)
    expect(targetFootprint(model, original)).toEqual(other)
  })
})

it('preserves the gaps in Markdown selections and the scope of an HTML source member', () => {
  const model: DocumentModel = { kind: 'markdown', source: 'abc\n\nxyz', resources: { assets: {}, components: {} } }
  const a = { kind: 'markdown-range', from: 0, to: 3 } as const
  const b = { ...a, from: 5, to: 8 }
  const selection = textSelectionTarget(model, [a, b])
  if (selection.kind !== 'text-selection') throw new Error('missing selection')
  expect(containsTarget(document, selection, model)).toBe(true)
  expect(containsTarget(a, selection, model)).toBe(false)
  expect(containsTarget(selection, b, model)).toBe(true)
  expect(readTarget(model, selection)).toEqual('abc\n\nxyz')
  expect(planTextSelectionReplacement(model, selection, 'ABC\n\nxyz').map(part => part.content)).toEqual(['ABC', 'xyz'])
  expect(mapAcknowledgedRange(b, [{ from: 0, to: 3, inserted: 4 }])).toMatchObject({ from: 6, to: 9 })
  const html: DocumentModel = { kind: 'text', source: '<script src="demo.js"></script>', resources: { assets: { 'demo.js': Buffer.from('test()') }, components: {} } }
  const source = { kind: 'source-asset', path: 'demo.js' } as const
  expect(containsTarget(document, source, html)).toBe(true)
  expect(containsTarget(a, source, html)).toBe(false)
  expect(readTarget(html, source)).toEqual('test()')
})
