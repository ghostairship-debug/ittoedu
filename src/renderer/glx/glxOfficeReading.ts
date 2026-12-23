import type { OfficeContentInspection, PptxObjectInspection } from '../../shared/workbench/officeFiles'
import type { GlxOfficeData } from '../../shared/workbench/glxOffice'
import { position } from '../../shared/workbench/xlsxCoordinates'
import type { OpenPoint } from './GlxSurface'

type Deck = Extract<OfficeContentInspection, { format: 'pptx' }>
export type OfficePoint = OpenPoint & { shapeKind?: 'shape' | 'table'; singlePage?: boolean; part?: string }

export function officePreviewPage(raw?: string) {
  return raw && /^\d+$/.test(raw) ? Number(raw) : undefined
}

// renderOffice puts a 36px page strip above multi-sheet and multi-slide previews.
export function pagePoint(hit: OfficePoint, count: number) {
  const top = !hit.singlePage && count > 1 && hit.height && hit.height > 36 ? 36 : 0
  const height = hit.height && hit.height - top
  return { ...hit, height, y: height && hit.height ? (hit.y * hit.height - top) / height : hit.y }
}

export function shapeAt(deck: Deck, shapes: PptxObjectInspection[], hit?: OfficePoint) {
  if (!hit) return
  if (hit.shapeId) {
    const kind = hit.cell ? 'table' : hit.shapeKind
    const matches = shapes.filter(shape => shape.shapeId === hit.shapeId && (!kind || shape.kind === kind))
    return matches.length === 1 ? matches[0] : undefined
  }
  const p = pagePoint(hit, deck.slides.length)
  const width = p.width || deck.width, height = p.height || deck.height
  const scale = Math.min(width / deck.width, height / deck.height)
  const x = (p.x - .5) * width / scale + deck.width / 2
  const y = (p.y - .5) * height / scale + deck.height / 2
  return [...shapes].reverse().find(({ frame, groupPath }) => {
    if (!frame || groupPath.length) return false
    const angle = frame.rotation * Math.PI / 180
    const dx = x - frame.x - frame.width / 2, dy = y - frame.y - frame.height / 2
    return Math.abs(dx * Math.cos(angle) + dy * Math.sin(angle)) <= frame.width / 2 &&
      Math.abs(dy * Math.cos(angle) - dx * Math.sin(angle)) <= frame.height / 2
  })
}

/** Match the same slide and shape as the native editor. Shape ids, paragraph
 * ids and embedded field ids are distinct namespaces. */
export function pptxReadingField(deck: Deck, links: NonNullable<GlxOfficeData['links']>, hit: OfficePoint) {
  const page = hit.page ?? (deck.slides.length === 1 ? 0 : undefined)
  const slide = hit.part ? deck.slides.find(s => s.part === hit.part) : page === undefined ? undefined : deck.slides[page]
  if (!slide || links.format !== 'pptx') return
  const shape = shapeAt(deck, slide.shapes, hit)
  if (!shape || slide.shapes.filter(s => s.shapeId === shape.shapeId).length !== 1) return
  const cell = hit.cell && position(hit.cell)
  if (shape.kind === 'table' && !cell) return
  const paragraphs = new Set(links.paragraphs.filter(p => p.slide === slide.index && p.shapeId === shape.shapeId &&
    (!hit.cell || cell && p.tableCell?.row === cell.row - 1 && p.tableCell.column === cell.column - 1)).map(p => p.id))
  const fields = links.fields.filter(f => paragraphs.has(f.paragraphId))
  if (fields.length === 1 && !fields[0].duplicateId) return fields[0].id
}
