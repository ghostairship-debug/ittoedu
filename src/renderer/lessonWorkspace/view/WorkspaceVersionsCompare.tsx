import { DismissibleError } from '../../ui/DismissibleError'
import { useEffect, useState } from 'react'
import { ArrowRight, ChevronDown } from 'lucide-react'
import { WorkspaceEntryName } from './WorkspaceFileResults'
import type { WorkspaceFilesAPI } from '../../../shared/workbench/workspaceFiles'
import type { WorkspaceDiskVersion, WorkspaceVersion } from '../../../shared/workbench/workspaceVersions'
import { fileCapabilities } from '../../../shared/workbench/sourceFileKind'
import { WorkspaceWorkbookDiff } from './WorkspaceWorkbookDiff'
import { WorkspaceOfficeDiff } from './WorkspaceOfficeDiff'
import { WorkspaceCourseDiff } from './WorkspaceCourseDiff'
import { WorkspaceSourceDiff } from './WorkspaceSourceDiff'

function versionDetail(path: string) {
  if (/\.xlsx$/i.test(path)) return { Panel: WorkspaceWorkbookDiff, label: '单元格变化' }
  if (/\.(docx|pptx)$/i.test(path)) return { Panel: WorkspaceOfficeDiff, label: '文字变化' }
  if (/\.glx$/i.test(path)) return { Panel: WorkspaceCourseDiff, label: '工程变化' }
  if (/\.design\.json$/i.test(path)) return { Panel: WorkspaceCourseDiff, label: '图层变化' }
  const kind = fileCapabilities(path).sourceKind
  if (kind === 'text' || kind === 'markdown') return { Panel: WorkspaceSourceDiff, label: '源码变化' }
}

export function WorkspaceVersionsCompare({ workspaceId, files, versions, active, date, disk = false }: {
  workspaceId: string
  files: WorkspaceFilesAPI
  versions: WorkspaceVersion[]
  active: WorkspaceVersion
  date: Intl.DateTimeFormat
  disk?: boolean
}) {
  const [before, setBefore] = useState(disk ? active : versions[versions.indexOf(active) + 1] ?? versions[0])
  const [selected, setSelected] = useState(active)
  const [current, setCurrent] = useState<WorkspaceDiskVersion>()
  const [stale, setStale] = useState(false)
  const [error, setError] = useState('')
  const [generation, refresh] = useState(0)
  const [expanded, setExpanded] = useState<string>()
  useEffect(() => {
    if (!disk) return
    let cancelled = false
    setStale(false); setError(''); setCurrent(undefined)
    const paths = before.files.map(item => item.path.toLowerCase())
    const subscribe = window.desktopAPI?.onWorkspaceFilesChanged ?? files.subscribe
    const unsubscribe = subscribe?.(event => {
      if (event.workspaceId !== workspaceId) return
      if (!event.changedPaths?.length || event.changedPaths.some(item => {
        const relative = item.replaceAll('\\', '/').toLowerCase()
        return paths.some(path => path === relative || path.startsWith(relative + '/'))
      })) setStale(true)
    })
    void files({ type: 'workspace-versions', workspaceId, request: { action: 'disk', commit: before.commit } })
      .then(value => { if (!cancelled) setCurrent(value) })
      .catch(reason => { if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason)) })
    return () => { cancelled = true; unsubscribe?.() }
  }, [before, disk, files, generation, workspaceId])

  const after = disk ? { ...before, files: current?.files ?? [], name: '磁盘稿' } : selected
  const left = new Map(before.files.map(file => [file.path, file.blob]))
  const right = new Map(after.files.map(file => [file.path, file.blob]))
  const unavailable = new Map(current?.unavailable.map(item => [item.path, item.message]))
  const paths = new Set([...right.keys(), ...left.keys()])
  const differences = [...paths].filter(path => left.get(path) !== right.get(path))
  const oneSided = disk ? 0 : differences.filter(path => !left.has(path) || !right.has(path)).length
  const choose = (version: WorkspaceVersion, start: boolean) => {
    setExpanded(undefined)
    if (start) {
      if (!disk && version === selected) setSelected(before)
      if (disk) setCurrent(undefined)
      setBefore(version)
    } else {
      if (version === before) setBefore(after)
      setSelected(version)
    }
  }
  const versionLabel = (item: WorkspaceVersion) => `${item.name} · ${date.format(new Date(item.createdAt))}`
  const selector = (label: string, start: boolean) => {
    const version = start ? before : after
    return <label>
      <span className="workspace-versions__caption">{label}
        <time dateTime={version.createdAt}>{date.format(new Date(version.createdAt))}</time>
      </span>
      <span className="workspace-versions__selector">
        <select aria-label={label} title={versionLabel(version)} value={version.commit}
          onChange={event => choose(versions[event.target.selectedIndex], start)}>
          {versions.map(item => <option key={item.commit} value={item.commit}>{versionLabel(item)}</option>)}
        </select>
        <span className="workspace-versions__value" aria-hidden="true">
          <WorkspaceEntryName name={version.name} folder />
          <ChevronDown size={15} />
        </span>
      </span>
    </label>
  }

  return <section className="workspace-versions__compare" aria-label="版本差异">
    <div className="workspace-versions__pair">
      {selector('比较基准', true)}
      <ArrowRight size={17} aria-hidden="true" />
      {disk ? <div className="workspace-versions__disk">当前磁盘稿
        <button type="button" onClick={() => {
          setCurrent(undefined); setExpanded(undefined); refresh(value => value + 1)
        }}>刷新对比</button>
      </div> : selector('所选版本', false)}
    </div>
    {disk && <p>按这个版本的文件清单比较同一路径。未保存的修改不参与对比。</p>}
    {stale && <p role="status">相关文件可能已变化，请刷新对比。</p>}
    {error ? <DismissibleError message={error} /> : disk && !current ? <p role="status">正在读取磁盘稿…</p> : <>
    <h3>{stale && '上次对比时，'}{oneSided
      ? '内容变化 ' + (differences.length - oneSided) + ' 个 · 仅一版收录 ' + oneSided + ' 个'
      : (differences.length - unavailable.size) + ' 个文件有差异'} · {paths.size - differences.length} 个相同{unavailable.size > 0 && ' · ' + unavailable.size + ' 个无法读取'}</h3>
    {!disk && <p>仅比较两次保存的文件清单。只有一版收录的文件，可能仍在工作空间中。</p>}
    {differences.length ? <ul>{differences.map(path => {
      const both = left.has(path) && right.has(path)
      const open = path === expanded
      const detail = both ? versionDetail(path) : undefined
      return <li key={path}>
        <div className="workspace-versions__change">
          <strong data-changed={both}>{both ? '内容变化' : disk ? unavailable.has(path) ? '无法读取' : '磁盘缺失'
            : left.has(path) ? '仅基准版有' : '仅所选版有'}</strong>
          <span>{path}{unavailable.has(path) && ' · ' + unavailable.get(path)}</span>
          {detail && <button type="button" aria-expanded={open} title={path}
            onClick={() => setExpanded(open ? undefined : path)}>{open ? '收起' : '查看'}{detail.label}</button>}
        </div>
        {open && detail && <detail.Panel files={files} workspaceId={workspaceId} before={before} after={after}
          diskBlob={disk ? right.get(path) : undefined} path={path} />}
      </li>
    })}</ul> : !stale && <p>{disk ? '清单中的文件与当前磁盘稿相同。' : '这两个版本收录的文件路径和内容均相同。'}</p>}
    </>}
  </section>
}
