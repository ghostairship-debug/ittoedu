import { expect, it, vi } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { buildEmbeddedOfficeHtml } from '../../src/renderer/composition/officePreview'
import type { OfficeDocumentSnapshot } from '../../src/shared/workbench/officeDocument'

function snapshot(inspection: OfficeDocumentSnapshot['inspection'], bytes: Uint8Array = new Uint8Array()): OfficeDocumentSnapshot {
  return { bytes, inspection, binding: { path: 'private-workspace', bindingVersion: 1, fileVersion: 'version' },
    history: { undoDepth: 0, redoDepth: 0, entries: [] } }
}

it('keeps the requested Word runs, inline image offsets, list numbers and table cells without the rest of the source', async () => {
  const style = { list: 'decimal' as const }
  const source = snapshot({ format: 'docx', paragraphs: [
    { index: 0, text: 'private', style },
    { index: 1, text: '甲乙丙', style, runs: [{ text: '甲', style: {} }, { text: '乙丙', style: { bold: true } }],
      images: [{ index: 0, name: '插图', width: 30, height: 15, offset: 2, dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }] },
    { index: 2, text: '报名' }, { index: 3, text: '23' },
    { index: 4, text: 'private' }, { index: 5, text: 'private' },
  ], body: [{ type: 'paragraph', index: 0 }, { type: 'paragraph', index: 1 },
    { type: 'table', simple: true, index: 0, rows: [[[2], [3]], [[4], [5]]], paragraphs: [2, 3, 4, 5],
      columnSizing: { editable: true, widths: [90, 30] } }], tables: [] })
  const html = await buildEmbeddedOfficeHtml(source, { format: 'docx', assetId: 'a', start: 2, end: 4 })
  expect(html).not.toContain('private')
  const body = new DOMParser().parseFromString(html, 'text/html').body
  expect(body.querySelector('[data-word-number="2"] strong')?.innerHTML).toMatch(/^乙<img .+>丙$/)
  expect(body.querySelector('img')?.style.width).toBe('30mm')
  expect(body.querySelector('col')?.style.width).toBe('75%')
  expect(body.querySelectorAll('tr')).toHaveLength(1)
  expect(body.querySelector('td:last-child')?.textContent).toBe('23')
})

it('publishes the specified PowerPoint part without its speaker notes or neighbouring slide', async ({ onTestFinished }) => {
  // jsdom has no text-measuring canvas. The core SVG serializer has a fallback.
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  onTestFinished(() => canvas.mockRestore())
  const { bytes } = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create',
    slides: [{ title: 'private title' }, { title: '公开说明', notes: 'private note' }] })
  const inspection = inspectOfficeContent(bytes, 'pptx')
  if (inspection.format !== 'pptx') throw new Error('missing slides')
  const source = snapshot(inspection, bytes)
  const html = await buildEmbeddedOfficeHtml(source, { format: 'pptx', assetId: 'b', slidePart: inspection.slides[1].part })
  expect(html).not.toMatch(/private|blob:/)
  expect(new DOMParser().parseFromString(html, 'text/html').querySelector('svg')?.textContent).toContain('公开说明')
  await expect(buildEmbeddedOfficeHtml(source, { format: 'pptx', assetId: 'b', slidePart: 'missing' })).rejects.toThrow('已不存在')
})
