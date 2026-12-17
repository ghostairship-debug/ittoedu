import { useEffect, useState } from 'react'
import { compareWorkspaceDesigns } from '../../../shared/workbench/workspaceDesignDiff'
import type { WorkspaceSourceComparison } from '../../composition/workspaceSourceComparison'
import { CourseChanges } from './WorkspaceCourseDiff'
import { changedOfficeParagraphs, OfficeChanges } from './WorkspaceOfficeDiff'
import { changedWorkbookCells, WorkbookChanges, workbookSheets } from './WorkspaceWorkbookDiff'
import './OriginalDocumentDiff.css'

type DocumentComparison = Extract<WorkspaceSourceComparison, { current: Uint8Array }>
const labels = { before: '工程当前稿', after: '所选来源' }

// Both sides are captured by the properties panel. Reopening the file here
// could show a different revision from the one selected for adoption.
async function compare({ format, current, incoming, path }: DocumentComparison) {
  if (format === 'image') return null
  if (format === 'design.json') return { format, result: compareWorkspaceDesigns(current, incoming) } as const
  if (format === 'xlsx') {
    const [a, b] = await Promise.all([workbookSheets(current, 'current', path), workbookSheets(incoming, 'incoming', path)])
    return { format, changes: changedWorkbookCells(a, b) } as const
  }
  const inspect = window.desktopAPI?.embeddedOffice
  if (!inspect) throw new Error('当前环境无法读取文档。')
  const paragraphs = async (id: string, bytes: Uint8Array) => {
    const { fieldInfo } = await inspect({ id, format, bytes })
    if (!fieldInfo) throw new Error('未能读取文档文字。')
    return fieldInfo.paragraphs
  }
  const [a, b] = await Promise.all([paragraphs('current', current), paragraphs('incoming', incoming)])
  return { format, changes: changedOfficeParagraphs(a, b) } as const
}

export function OriginalDocumentDiff({ comparison }: { comparison: DocumentComparison }) {
  const [view, setView] = useState<{
    comparison: DocumentComparison
    diff?: Awaited<ReturnType<typeof compare>>
    error?: string
  }>()
  useEffect(() => {
    if (comparison.format === 'image') return
    let active = true
    void compare(comparison).then(diff => {
      if (active) setView({ comparison, diff })
    }).catch(reason => {
      if (active) setView({ comparison, error: reason instanceof Error ? reason.message : String(reason) })
    })
    return () => { active = false }
  }, [comparison])

  if (comparison.format === 'image') return null
  if (view?.comparison !== comparison) return <p role="status">正在比较工程当前稿和所选来源…</p>
  const { diff, error } = view
  if (!diff) return <p role="alert">{error}</p>
  return <div className="original-document-diff">
    {diff.format === 'design.json' ? <CourseChanges {...labels} kind="图层" result={diff.result} />
      : diff.format === 'xlsx' ? <WorkbookChanges {...labels} changes={diff.changes} />
      : <OfficeChanges {...labels} path={comparison.path} changes={diff.changes} />}
  </div>
}
