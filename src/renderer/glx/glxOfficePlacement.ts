import { blocksForPage, type ProjectData } from '../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import type { OfficeContentInspection } from '../../shared/workbench/officeFiles'
import { parseXlsxSelectionRange } from '../../shared/workbench/xlsxSelection'

export type OfficePlacement = ProjectData['canvas']['blocks'][number]
export type OfficeRange = NonNullable<OfficePlacement['officeView']>
export type OfficeAction = 'replace' | 'add' | 'whole'
type Slides = Extract<OfficeContentInspection, { format: 'pptx' }>['slides']

export function selectedSlides(text: string, slides: Slides): OfficeRange[] {
  const pages = new Set<string>()
  const parts = new Map(slides.map(slide => [(slide.sourceIndex ?? slide.index) + 1, slide.part]))
  for (const token of text.trim().split(/[\s,，、]+/)) {
    const match = /^(\d+)(?:[-–至](\d+))?$/.exec(token)
    const first = Number(match?.[1]), last = Number(match?.[2] ?? first)
    if (!match || first < 1 || first > last || !parts.has(first) || !parts.has(last))
      throw new Error('请选择存在的幻灯片，例如 1、3-5。')
    for (let i = first; i <= last; i++) {
      const part = parts.get(i)
      if (!part) throw new Error('原件缺少第 ' + i + ' 页，请调整页码。')
      pages.add(part)
    }
  }
  return Array.from(pages, slidePart => ({ format: 'pptx', slidePart }))
}

function area(view: OfficeRange) {
  if (view.format === 'xlsx') {
    const { first, last } = parseXlsxSelectionRange(view.range)
    return { w: Math.max(124, 104 * (last.column - first.column + 1)), h: Math.max(44, 34 * (last.row - first.row + 1)) }
  }
  if (view.format === 'docx') return { w: 580, h: Math.max(96, (view.lastParagraph - view.firstParagraph + 1) * 60) }
  return { w: 640, h: 360 }
}

/** Existing placements retain their own geometry and links. New views refer back to the same Office file. */
export function officePlacement(project: ProjectData, path: string, originPageId: string, stateId: string | undefined,
  original: OfficePlacement | undefined, views: OfficeRange[], mode: OfficeAction) {
  // Opening a file from another page can resolve its only existing placement.
  // That placement owns an in-place change, never the destination of a new view.
  const pageId = mode === 'add' || original?.global ? originPageId : original?.pageId ?? originPageId
  const page = project.deck.pages.find(p => p.id === pageId)
  if (!page || !project.files[path]) throw new Error('原件或目标页已移除，请重新打开。')
  const operations: ProjectEditInput['operations'] = []
  if (mode !== 'add') {
    if (!original || original.path !== path || original.locked) throw new Error('请选择未锁定的原件放置。')
    if (mode === 'replace' && views.length !== 1) throw new Error('请选择单一区域，或另放多份引用。')
    operations.push({ op: 'block.update', blockId: original.id, patch: { officeView: mode === 'whole' ? null : views[0] } })
    return { operations, ids: [original.id], pageId }
  }
  if (!views.length) throw new Error('请先选择要放置的内容。')
  const owner = project.canvas.blocks.find(b => b.path === path && !b.shared)
  const z = blocksForPage(project, pageId).reduce((max, block) => Math.max(max, block.frame.z), 0)
  const columns = Math.ceil(Math.sqrt(views.length)), rows = Math.ceil(views.length / columns)
  const cellW = page.width / columns, cellH = page.height / rows
  const ids = views.map((view, i) => {
    const id = crypto.randomUUID()
    const natural = area(view)
    const scale = Math.min(1, cellW * .9 / natural.w, cellH * .9 / natural.h)
    const w = natural.w * scale, h = natural.h * scale
    const x = (i % columns + .5) * cellW - w / 2
    const y = (Math.floor(i / columns) + .5) * cellH - h / 2
    if (owner) {
      // A private copy's bytes cannot be linked to another block.
      operations.push({ op: 'block.duplicate', blockId: owner.id, newBlockId: id },
        { op: 'block.update', blockId: id, patch: { officeView: view, groupId: null, locked: null, hidden: null,
          initiallyHidden: null, onClick: null, ...(owner.global && { global: null, pageId }) } },
        { op: 'block.resize', blockId: id, w, h }, { op: 'block.move', blockId: id, pageId, x, y, z: z + i + 1 })
    } else operations.push({ op: 'block.place', block: { id, pageId, path, shared: true, officeView: view,
      frame: { x, y, w, h, z: z + i + 1 } } })
    return id
  })
  const state = project.canvas.states.find(item => item.pageId === pageId && (stateId ? stateId === item.id : item.initial))
  if (state?.visibleBlockIds) operations.push({ op: 'state.update', stateId: state.id,
    patch: { visibleBlockIds: [...state.visibleBlockIds, ...ids] } })
  return { operations, ids, pageId }
}
