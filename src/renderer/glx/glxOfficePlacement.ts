import { blocksForPage, type ProjectData } from '../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import type { OfficeContentInspection } from '../../shared/workbench/officeFiles'
import { parseXlsxSelectionRange } from '../../shared/workbench/xlsxSelection'

export type OfficePlacement = ProjectData['canvas']['blocks'][number]
export type OfficeRange = NonNullable<OfficePlacement['officeView']>
export type OfficeAction = 'replace' | 'add' | 'whole'
type Slides = Extract<OfficeContentInspection, { format: 'pptx' }>['slides']
type Deck = Extract<OfficeContentInspection, { format: 'pptx' }>

export function canExpandPresentation(project: ProjectData, pageId: string, original?: OfficePlacement) {
  const page = project.deck.pages[0]
  if (!original || original.global || original.locked || !original.shared || original.officeView ||
      original.pageId !== pageId || project.deck.pages.length !== 1 || page.id !== pageId ||
      blocksForPage(project, pageId).length !== 1) return false
  const { x, y, w, h } = original.frame
  return x === 0 && y === 0 && w === page.width && h === page.height
}

/** Each page has an editable HTML background and a view of one slide part.
 * Keep one PPTX package, so native edits, themes and bindings remain shared. */
export function officeSlidePages(project: ProjectData, path: string, pageId: string, deck: Deck,
  views: OfficeRange[], original?: OfficePlacement) {
  const index = project.deck.pages.findIndex(page => page.id === pageId)
  if (index < 0 || !project.files[path]) throw new Error('原件或目标页已移除，请重新打开。')
  if (!views.length) throw new Error('请先选择要放置的幻灯片。')
  if (project.canvas.blocks.some(b => b.path === path && !b.shared))
    throw new Error('此处是独立副本。请从共享演示文稿插入页面，以保留各页与同一原件的关联。')
  const { width, height, chapter, chapterPath } = project.deck.pages[index]
  const ratio = Math.min(width / deck.width, height / deck.height)
  const w = deck.width * ratio, h = deck.height * ratio
  const slides = new Map(deck.slides.map(slide => [slide.part, slide]))
  const expand = original?.path === path && canExpandPresentation(project, pageId, original)
  const sources: { path: string; after: string }[] = []
  const operations: ProjectEditInput['operations'] = []
  let first: { pageId: string; ids: string[] } | undefined
  for (const view of views) {
    const slide = view.format === 'pptx' && slides.get(view.slidePart)
    if (!slide) throw new Error('请在更新后的原件中重新选择幻灯片。')
    const heading = slide.shapes.find(shape => shape.text.trim())?.text
      .replace(/[\x00-\x1f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 45)
    const title = '第 ' + ((slide.sourceIndex ?? slide.index) + 1) + ' 张' + (heading ? ' · ' + heading : '')
    if (expand && original && !first) {
      first = { pageId, ids: [original.id] }
      operations.push({ op: 'block.update', blockId: original.id, patch: { officeView: view } })
      continue
    }
    const next = crypto.randomUUID(), id = crypto.randomUUID()
    const file = 'pages/slide-' + next + '.html'
    operations.push({ op: 'page.add', index: index + 1 + sources.length,
      page: { id: next, title, path: file, width, height, chapter, chapterPath } })
    sources.push({ path: file, after: '<!doctype html><meta charset="utf-8">' })
    operations.push({ op: 'block.place', block: { id, path, pageId: next, name: title, shared: true, officeView: view,
      frame: { x: (width - w) / 2, y: (height - h) / 2, w, h, z: 1 } } })
    first ??= { pageId: next, ids: [id] }
  }
  // A standalone imported presentation has no cross-page controls. Keep
  // authored routes of existing multi-page decks and offer the new pages via the TOC.
  if (sources.length && project.deck.navigation === 'authored') {
    if (project.deck.pages.length === 1) operations.push({ op: 'page.update', pageId, patch: {}, navigation: 'linear' })
    else if (!project.deck.showToc) operations.push({ op: 'page.update', pageId, patch: {}, showToc: true })
  }
  return { operations, sources, ...first! }
}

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
