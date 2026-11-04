import type { DocxSectionSettings } from '../../../shared/workbench/docxAdvancedEditing'
import type { OfficeContentInspection } from '../../../shared/workbench/officeFiles'

export type WordPaginationInspection = Extract<OfficeContentInspection, { format: 'docx' }>
export const wordPageGap = 24
const pixelsPerMillimeter = 96 / 25.4
export type WordPageGeometry = { width: number; height: number; top: number; bottom: number; left: number; right: number; contentWidth: number; contentHeight: number; gap: number }
export type WordPageBlock = { from: number; to: number; height: number; before: number; after: number; breakBefore?: boolean; keepNext?: boolean }
export type WordEditingPage = { index: number; from: number; to: number; top: number }
export type WordPageSpace = { pos: number; height: number; page: number }
export type WordPaginationLayout = { status: 'waiting' | 'continuous' | 'paginated'; reason?: string; version: string; pages: WordEditingPage[]; spaces: WordPageSpace[]; geometry?: WordPageGeometry; pending?: boolean }
export type WordPaginationSettings = { geometry: WordPageGeometry; section: DocxSectionSettings } | { reason: string }

/** These are editing pages measured in the existing HTML projection, not a new
 * source layout model or a claim that its page count matches native Word. */
export function wordPaginationSettings(inspection: WordPaginationInspection | null): WordPaginationSettings {
  if (!inspection?.sections?.length) return { reason: '原件页设置尚不完整，继续连续编辑；可使用版式预览。' }
  if (inspection.sections.length !== 1) return { reason: '当前文稿含分节设置，继续连续编辑；各节版式请查看版式预览。' }
  const section = inspection.sections[0]
  if (section.columns && (section.columns.count !== 1 || !section.columns.editable)) return { reason: '多栏或自定义栏设置继续连续编辑；分栏版式请查看版式预览。' }
  if (section.stories?.some(story => story.active && story.present && !story.editable)) return { reason: '页眉页脚含复杂原件结构，继续连续编辑；可使用版式预览。' }
  const values = [section.width, section.height, section.margins.top, section.margins.bottom, section.margins.left, section.margins.right]
  if (values.some(value => !Number.isFinite(value) || value < 0) || section.width <= section.margins.left + section.margins.right || section.height <= section.margins.top + section.margins.bottom) return { reason: '原件页边距不能形成有效正文区域，继续连续编辑。' }
  const [width, height, top, bottom, left, right] = values.map(value => value * pixelsPerMillimeter)
  return { section, geometry: { width, height, top, bottom, left, right, contentWidth: width - left - right, contentHeight: height - top - bottom, gap: wordPageGap } }
}

/** Measure only real block boxes and their computed margins. Gap widgets never
 * enter this plan, so a second measurement cannot count its own pagination. */
export function planWordPages(blocks: WordPageBlock[], geometry: WordPageGeometry, version: string): WordPaginationLayout {
  const continuous = (reason: string): WordPaginationLayout => ({ status: 'continuous', reason, version, pages: [], spaces: [] })
  if (!blocks.length) return continuous('添加正文后即可按整段分页。')
  if (blocks.some(block => ![block.height, block.before, block.after].every(value => Number.isFinite(value) && value >= 0))) return continuous('当前段落包含无法稳定测量的间距，继续连续编辑。')
  if (blocks.some(block => block.height + block.before + block.after > geometry.contentHeight + 0.5)) return continuous('有段落、图片或表格超过一页正文高度，继续连续编辑；可使用版式预览查看跨页结果。')
  const pages: WordEditingPage[] = [{ index: 0, from: blocks[0].from, to: blocks[0].to, top: 0 }], spaces: WordPageSpace[] = []
  let cursor = 0, previousAfter = 0
  for (let index = 0; index < blocks.length;) {
    let end = index
    while (end + 1 < blocks.length && blocks[end].keepNext && !blocks[end + 1].breakBefore) end++
    const groupEnd = (at: number, after: number) => {
      for (let item = index; item <= end; item++) { at += Math.max(after, blocks[item].before) + blocks[item].height; after = blocks[item].after }
      return at + after
    }
    if (groupEnd(0, 0) > geometry.contentHeight + 0.5) return continuous('需要保持同页的段落组超过一页，继续连续编辑；原件的同页设置保持不变。')
    if (index > 0 && (blocks[index].breakBefore || groupEnd(cursor, previousAfter) > geometry.contentHeight + 0.5)) {
      // The non-empty gap separates adjacent margins. Account for the preceding
      // bottom margin here; the next top margin belongs to the next page.
      const height = geometry.contentHeight - cursor - previousAfter + geometry.bottom + geometry.gap + geometry.top
      if (!Number.isFinite(height) || height < 0) return continuous('当前间距无法稳定分页，继续连续编辑。')
      const page = pages.length
      spaces.push({ pos: blocks[index].from, height, page })
      pages.push({ index: page, from: blocks[index].from, to: blocks[end].to, top: page * (geometry.height + geometry.gap) })
      cursor = 0; previousAfter = 0
    }
    for (; index <= end; index++) {
      cursor += Math.max(previousAfter, blocks[index].before) + blocks[index].height
      previousAfter = blocks[index].after
      pages[pages.length - 1].to = blocks[index].to
    }
  }
  return { status: 'paginated', version, pages, spaces, geometry }
}
