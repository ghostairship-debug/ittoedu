import { DismissibleError } from '../../ui/DismissibleError'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { documentSourceReplacement, sequenceSourceEditRanges } from '../../../shared/document/sourceMerge'
import { decodeHtmlSource } from '../../../shared/html/sourceEncoding'
import type { WorkspaceFilesAPI } from '../../../shared/workbench/workspaceFiles'
import type { WorkspaceVersion } from '../../../shared/workbench/workspaceVersions'
import './WorkspaceSourceDiff.css'

function source(bytes: Uint8Array | string, path: string) {
  const { text, notices } = typeof bytes === 'string' ? { text: bytes, notices: [] } : decodeHtmlSource(bytes, /\.html?$/i.test(path))
  if (text.includes('\0')) throw new Error('文件含有二进制数据，无法按源码比较。')
  const lines = text.split(/\r\n?|\n/)
  if (lines.at(-1) === '') lines.pop()
  return { lines, finalBreak: /[\r\n]$/.test(text), notices }
}

function compare(a: ReturnType<typeof source>, b: ReturnType<typeof source>, disk: boolean) {
  const ranges = sequenceSourceEditRanges(a.lines, b.lines)
  const removed = ranges.reduce((total, range) => total + range.to - range.from, 0)
  const added = ranges.reduce((total, range) => total + range.nextTo - range.nextFrom, 0)
  const notices = new Set([...a.notices, ...b.notices])
  if (a.finalBreak !== b.finalBreak) {
    notices.add((disk ? '磁盘稿' : '所选版本') + (b.finalBreak ? '在文件末尾添加了换行。' : '去掉了文件末尾的换行。'))
  }
  return { left: a.lines, right: b.lines, ranges, removed, added, notices: [...notices] }
}

// Compare complete lines before shortening the visible text. A small edit in
// the middle of a large inline asset or a minified bundle must stay visible.
function excerpt(text: string) {
  if (text.length <= 200) return text
  const head = text.charCodeAt(100) >= 0xdc00 && text.charCodeAt(100) <= 0xdfff ? 99 : 100
  const tail = text.length - 64 + (text.codePointAt(text.length - 65)! > 0xffff ? 1 : 0)
  return <>{text.slice(0, head)}<small>…省略 {tail - head} 字符…</small>{text.slice(tail)}</>
}

function marked(text: string, from: number, to: number) {
  return <>{excerpt(text.slice(0, from))}{to > from && <mark>{excerpt(text.slice(from, to))}</mark>}{excerpt(text.slice(to))}</>
}

function visibleRows({ left, right, ranges }: ReturnType<typeof compare>, limit: number) {
  const rows: ReactNode[] = []
  const line = (number: number, added: boolean, content: ReactNode) => (
    <tr key={`${added ? '+' : '-'}${number}`} data-added={added}>
      <td>{!added && number}</td><td>{added && number}</td>
      <td><span aria-label={added ? '新增' : '移除'}>{added ? '+' : '−'}</span><code>{content}</code></td>
    </tr>
  )
  for (const { from, to, nextFrom, nextTo } of ranges) {
    if (rows.length >= limit) break
    const edit = to === from + 1 && nextTo === nextFrom + 1
      ? documentSourceReplacement(left[from], right[nextFrom]) : undefined
    for (let i = from; i < to && rows.length < limit; i++)
      rows.push(line(i + 1, false, edit ? marked(left[i], edit.from, edit.to) : excerpt(left[i])))
    for (let i = nextFrom; i < nextTo && rows.length < limit; i++)
      rows.push(line(i + 1, true, edit ? marked(right[i], edit.from, edit.from + edit.text.length) : excerpt(right[i])))
  }
  return rows
}

export function WorkspaceSourceDiff({ files, workspaceId, path, before, after, diskBlob }: {
  files: WorkspaceFilesAPI
  workspaceId: string
  path: string
  before: WorkspaceVersion
  after: WorkspaceVersion
  diskBlob?: string
}) {
  const [result, setResult] = useState<[Uint8Array, Uint8Array]>()
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    setResult(undefined); setError('')
    const read = (commit: string, diskBlob?: string) => files({ type: 'workspace-versions', workspaceId, request: { action: 'read', path, commit, ...(diskBlob && { diskBlob }) } })
    void Promise.all([read(before.commit), read(after.commit, diskBlob)])
      .then(([a, b]) => { if (current) setResult([a.bytes, b.bytes]) })
      .catch(reason => { if (current) setError(reason instanceof Error ? reason.message : String(reason)) })
    return () => { current = false }
  }, [files, workspaceId, path, before.commit, after.commit, diskBlob])
  if (error) return <DismissibleError message={error} />
  if (!result) return <p role="status">正在对比两版源码…</p>
  return <SourceCodeDiff path={path} before={result[0]} after={result[1]} beforeName={before.name} afterName={after.name} disk={!!diskBlob} />
}

/** Compare a captured pair without reading the workspace or mounting the source. */
export function SourceCodeDiff({ path, before, after, beforeName, afterName, disk = false }: {
  path: string; before: Uint8Array | string; after: Uint8Array | string; beforeName: string; afterName: string; disk?: boolean
}) {
  const [limit, setLimit] = useState(80)
  const result = useMemo(() => {
    try { return compare(source(before, path), source(after, path), disk) }
    catch (reason) { return reason instanceof Error ? reason.message : String(reason) }
  }, [before, after, path, disk])
  if (typeof result === 'string') return <DismissibleError message={result} />
  return <div className="workspace-source-diff">
    <p>{result.ranges.length ? `基准版移除 ${result.removed} 行 · ${disk ? '磁盘稿' : '所选版'}新增 ${result.added} 行` : '未发现源码行内容变化。换行格式和编码差异不计入行数。'}</p>
    {result.notices.map(notice => <p key={notice}>{notice}</p>)}
    {!!result.ranges.length && <table aria-label="源码变化">
      <thead><tr><th title={beforeName}>基准行</th><th title={afterName}>{disk ? '磁盘行' : '所选行'}</th><th>源码</th></tr></thead>
      <tbody>{visibleRows(result, limit)}</tbody>
    </table>}
    {limit < result.removed + result.added && <button type="button" onClick={() => setLimit(limit + 80)}>查看更多源码变化</button>}
  </div>
}
