import { DismissibleError } from '../../ui/DismissibleError'
import { useEffect, useState, type ReactNode } from 'react'
import { documentSourceEdits, sequenceSourceEditRanges } from '../../../shared/document/sourceMerge'
import type { OfficeFieldParagraph } from '../../../shared/workbench/officeFields'
import type { WorkspaceFilesAPI } from '../../../shared/workbench/workspaceFiles'
import type { WorkspaceVersion } from '../../../shared/workbench/workspaceVersions'
import './WorkspaceOfficeDiff.css'

// Paragraph ids only identify a location within one inspection. Anchor on the
// text so an inserted paragraph does not shift every later comparison.
export function changedOfficeParagraphs(before: OfficeFieldParagraph[], after: OfficeFieldParagraph[]) {
  return sequenceSourceEditRanges(before.map(item => item.text), after.map(item => item.text))
    .map(range => ({
      before: before.slice(range.from, range.to),
      after: after.slice(range.nextFrom, range.nextTo),
    }))
}

function highlights(before: string, after: string) {
  const left: ReactNode[] = [], right: ReactNode[] = []
  let cursor = 0
  for (const { from, to, text } of documentSourceEdits(before, after)) {
    const same = before.slice(cursor, from)
    left.push(same)
    right.push(same)
    if (from < to) left.push(<mark key={from}>{before.slice(from, to)}</mark>)
    if (text) right.push(<mark key={from}>{text}</mark>)
    cursor = to
  }
  left.push(before.slice(cursor))
  right.push(before.slice(cursor))
  return { left, right }
}

function paragraphs(items: OfficeFieldParagraph[], highlighted?: ReactNode[]) {
  if (!items.length) return <span aria-label="此处无对应文字">—</span>
  return items.map(item => <div key={item.id}>
    <small>{item.label}</small>
    {highlighted ?? item.text}
  </div>)
}

export function WorkspaceOfficeDiff({ files, workspaceId, path, before, after, diskBlob }: {
  files: WorkspaceFilesAPI
  workspaceId: string
  path: string
  before: WorkspaceVersion
  after: WorkspaceVersion
  diskBlob?: string
}) {
  const [changes, setChanges] = useState<ReturnType<typeof changedOfficeParagraphs>>()
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    setChanges(undefined); setError('')
    const text = (commit: string, diskBlob?: string) => files({ type: 'workspace-versions', workspaceId, request: { action: 'text', path, commit, ...(diskBlob && { diskBlob }) } })
    void Promise.all([text(before.commit), text(after.commit, diskBlob)])
      .then(([a, b]) => { if (current) setChanges(changedOfficeParagraphs(a, b)) })
      .catch(reason => { if (current) setError(reason instanceof Error ? reason.message : String(reason)) })
    return () => { current = false }
  }, [files, workspaceId, path, before.commit, after.commit, diskBlob])
  if (error) return <DismissibleError message={error} />
  if (!changes) return <p role="status">正在读取两版文字…</p>
  return <OfficeChanges changes={changes} before={before.name} after={after.name} path={path} />
}

export function OfficeChanges({ changes, before, after, path }: {
  changes: ReturnType<typeof changedOfficeParagraphs>
  before: string
  after: string
  path: string
}) {
  const [limit, setLimit] = useState(50)
  return <div className="workspace-office-diff">
    <p>{changes.length ? `${changes.length} 组文字差异` : '未发现文字变化'} · 仅比较{/\.pptx$/i.test(path) ? '幻灯片文字' : '正文文字'}，不含版式。序号只用于定位，同号可能是不同对象。</p>
    {!!changes.length && <table aria-label="文字变化">
      <thead><tr><th>{before}</th><th>{after}</th></tr></thead>
      <tbody>{changes.slice(0, limit).map((change, index) => {
        const marked = change.before.length === 1 && change.after.length === 1
          ? highlights(change.before[0].text, change.after[0].text) : undefined
        return <tr key={index}>
          <td>{paragraphs(change.before, marked?.left)}</td>
          <td>{paragraphs(change.after, marked?.right)}</td>
        </tr>
      })}</tbody>
    </table>}
    {limit < changes.length && <button type="button" onClick={() => setLimit(limit + 50)}>查看更多文字变化</button>}
  </div>
}
