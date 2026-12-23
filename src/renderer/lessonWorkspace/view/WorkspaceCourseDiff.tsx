import { DismissibleError } from '../../ui/DismissibleError'
import { useEffect, useState } from 'react'
import type { WorkspaceCourseDiff as CourseDiff } from '../../../shared/workbench/workspaceCourseDiff'
import type { WorkspaceFilesAPI } from '../../../shared/workbench/workspaceFiles'
import type { WorkspaceVersion } from '../../../shared/workbench/workspaceVersions'
import './WorkspaceCourseDiff.css'

export function WorkspaceCourseDiff({ files, workspaceId, path, before, after, diskBlob }: {
  files: WorkspaceFilesAPI
  workspaceId: string
  path: string
  before: WorkspaceVersion
  after: WorkspaceVersion
  diskBlob?: string
}) {
  const [result, setResult] = useState<CourseDiff>()
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    setResult(undefined); setError('')
    void files({ type: 'workspace-versions', workspaceId,
      request: { action: 'course-diff', before: before.commit, after: diskBlob ? { diskBlob } : after.commit, path } })
      .then(value => { if (current) setResult(value) })
      .catch(reason => { if (current) setError(reason instanceof Error ? reason.message : String(reason)) })
    return () => { current = false }
  }, [files, workspaceId, path, before.commit, after.commit, diskBlob])

  const kind = /\.design\.json$/i.test(path) ? '图层' : '工程'
  if (error) return <DismissibleError message={error} />
  if (!result) return <p role="status">正在对比两版{kind}…</p>
  return <CourseChanges result={result} kind={kind} before={before.name} after={after.name} />
}

export function CourseChanges({ result, kind, before, after }: {
  result: CourseDiff
  kind: '图层' | '工程'
  before: string
  after: string
}) {
  if (!result.changes.length) return <p>未发现可识别的对象或来源变化。</p>
  return <div className="workspace-course-diff">
    <p>共 {result.total} 处{kind}变化{result.total > result.changes.length && `，显示前 ${result.changes.length} 处`}。</p>
    <table aria-label={kind + '变化'}>
      <thead><tr><th>对象与变化</th><th>{before}</th><th>{after}</th></tr></thead>
      <tbody>{result.changes.map((item, index) => <tr key={index}>
        <th scope="row">{item.object}<small>{item.change}</small></th>
        <td>{item.before}</td>
        <td>{item.after}</td>
      </tr>)}</tbody>
    </table>
  </div>
}
