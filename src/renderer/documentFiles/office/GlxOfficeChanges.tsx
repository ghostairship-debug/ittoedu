import { memo } from 'react'
import type { OfficeFieldParagraph } from '../../../shared/workbench/officeFields'
import type { OfficeContentInspection } from '../../../shared/workbench/officeFiles'
import { changedOfficeParagraphs, OfficeChanges } from '../../lessonWorkspace/view/WorkspaceOfficeDiff'
import { changedWorkbookCells, WorkbookChanges } from '../../lessonWorkspace/view/WorkspaceWorkbookDiff'

function paragraphs(doc: Exclude<OfficeContentInspection, { format: 'xlsx' }>): OfficeFieldParagraph[] {
  if (doc.format === 'docx') return [
    ...doc.paragraphs.map(({ index, text }) => ({
      id: 'p' + index, label: '第 ' + (index + 1) + ' 段', paragraph: index, text,
    })),
    ...(doc.comments ?? []).map(({ id, index, text }) => ({
      id: 'comment-' + id, label: index === undefined ? '批注' : '第 ' + (index + 1) + ' 段 · 批注', paragraph: index ?? 0, text,
    })),
  ]
  return doc.slides.flatMap(slide => {
    const page = '第 ' + ((slide.sourceIndex ?? slide.index) + 1) + ' 页'
    const items = slide.shapes.flatMap((shape, index) => {
      const label = page + ' · ' + (shape.name || '对象 ' + shape.shapeId)
      const body = shape.cells?.map(row => row.join(' | ')) ?? shape.paragraphs
      return body.map((text, paragraph) => ({
        id: [slide.part, index, paragraph].join(':'), label, paragraph, text,
      }))
    })
    if (slide.notes) items.push({ id: slide.part + ':notes', label: page + ' · 备注', paragraph: 0, text: slide.notes })
    return items
  })
}

/** Read acknowledged snapshots only, without touching the disk or the active editor. */
export const GlxOfficeChanges = memo(function GlxOfficeChanges({ path, initial, current }: {
  path: string; initial: OfficeContentInspection; current: OfficeContentInspection
}) {
  const labels = { before: '打开时', after: '当前工程' }
  if (initial.format === 'xlsx' && current.format === 'xlsx')
    return <WorkbookChanges {...labels} changes={changedWorkbookCells(initial.sheets, current.sheets)} />
  if (initial.format === 'xlsx' || current.format === 'xlsx' || current.format !== initial.format) return null
  return <OfficeChanges {...labels} path={path} changes={changedOfficeParagraphs(paragraphs(initial), paragraphs(current))} />
})
