import { DismissibleError } from '../../ui/DismissibleError'
import { useEffect, useState } from 'react'
import type { WorkspaceFilesAPI } from '../../../shared/workbench/workspaceFiles'
import type { WorkspaceVersion } from '../../../shared/workbench/workspaceVersions'
import { changedWorkbookCells } from '../../../shared/workbench/workspaceWorkbookDiff'
import './WorkspaceWorkbookDiff.css'

export { changedWorkbookCells }

export async function workbookSheets(bytes: Uint8Array, id: string, path: string) {
  const inspect = window.desktopAPI?.embeddedWorkbook
  if (!inspect) throw new Error('当前环境无法读取工作簿。')
  const { snapshot } = await inspect({ bytes, id, name: path.split('/').pop() })
  return snapshot.inspection.sheets
}

export function WorkspaceWorkbookDiff({ files, workspaceId, path, before, after, diskBlob }: {
  files: WorkspaceFilesAPI
  workspaceId: string
  path: string
  before: WorkspaceVersion
  after: WorkspaceVersion
  diskBlob?: string
}) {
  const [changes, setChanges] = useState<ReturnType<typeof changedWorkbookCells>>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    setChanges(undefined); setError('')
    const sheets = async (commit: string, diskBlob?: string) => {
      const { bytes } = await files({ type: 'workspace-versions', workspaceId, request: { action: 'read', path, commit, ...(diskBlob && { diskBlob }) } })
      return workbookSheets(bytes, diskBlob ?? commit, path)
    }
    void Promise.all([sheets(before.commit), sheets(after.commit, diskBlob)])
      .then(([a, b]) => { if (active) setChanges(changedWorkbookCells(a, b)) })
      .catch(reason => { if (active) setError(reason instanceof Error ? reason.message : String(reason)) })
    return () => { active = false }
  }, [files, workspaceId, path, before.commit, after.commit, diskBlob])
  if (error) return <DismissibleError message={error} />
  if (!changes) return <p role="status">正在读取两个工作簿…</p>
  return <WorkbookChanges changes={changes} before={before.name} after={after.name} />
}

export function WorkbookChanges({ changes, before, after }: {
  changes: ReturnType<typeof changedWorkbookCells>
  before: string
  after: string
}) {
  const [limit, setLimit] = useState(50)
  return <div className="workspace-cell-diff">
    <p>{changes.length ? changes.length + ' 个单元格有变化' : '未发现数值或公式变化'} · 按工作表名和地址对比，不含版式</p>
    {!!changes.length && <table aria-label="单元格变化"><thead><tr><th>单元格</th><th>{before}</th><th>{after}</th></tr></thead>
      <tbody>{changes.slice(0, limit).map(item => <tr key={item.address}>
        <th scope="row">{item.address}</th><td><div>{item.before}</div></td><td><div>{item.after}</div></td>
      </tr>)}</tbody></table>}
    {limit < changes.length && <button type="button" onClick={() => setLimit(limit + 50)}>查看更多单元格</button>}
  </div>
}
