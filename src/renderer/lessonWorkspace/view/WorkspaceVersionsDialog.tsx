import { DismissibleError } from '../../ui/DismissibleError'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { File, FolderOpen, History, X } from 'lucide-react'
import type { WorkspaceFilesAPI } from '../../../shared/workbench/workspaceFiles'
import type { WorkspaceVersion, WorkspaceVersionRestore } from '../../../shared/workbench/workspaceVersions'
import { hasDocumentSources, isVersionPage, selectVersionSources } from './selectVersionSources'
import { WorkspaceVersionSourcesPanel } from './WorkspaceVersionSourcesPanel'
import { WorkspaceVersionsCompare } from './WorkspaceVersionsCompare'
import './WorkspaceVersionsDialog.css'

export type WorkspaceVersionTarget = { entryId: string; path: string }
const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'medium', hour12: false })
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const size = (n: number) => n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`

export function WorkspaceVersionsDialog({ workspaceId, files, targets, onClose, onReveal, onOpenCopy }: {
  workspaceId: string
  files: WorkspaceFilesAPI
  targets: WorkspaceVersionTarget[]
  onClose(): void
  onReveal(directory: string): void
  onOpenCopy?(entryId: string): void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState('')
  const [includeSources, setIncludeSources] = useState(false)
  const [selectedOnly, setSelectedOnly] = useState(targets.length > 0)
  const [versions, setVersions] = useState<WorkspaceVersion[]>()
  const [comparing, setComparing] = useState<false | 'history' | 'disk'>(false)
  const previousComparison = useRef<typeof comparing>(false)
  const diskButton = useRef<HTMLButtonElement>(null)
  const historyButton = useRef<HTMLButtonElement>(null)
  const [commit, setCommit] = useState<string>()
  const [pending, setPending] = useState<'create' | 'restore' | 'sources' | 'archive'>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [copies, setCopies] = useState<WorkspaceVersionRestore>()
  const [picked, setPicked] = useState<string[]>([])
  const active = versions?.find(item => item.commit === commit) ?? versions?.[0]
  const scope = { type: 'workspace-versions', workspaceId } as const
  const archiveScope = picked.length ? '本版勾选的 ' + picked.length + ' 个文件' : '本版全部 ' + active?.files.length + ' 个文件'
  const archiveTip = 'ZIP 仅含' + archiveScope + '，保留相对目录，不含 Git 历史。'

  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    node.querySelector('input')?.focus()
    return () => node.close()
  }, [])

  useLayoutEffect(() => {
    if (comparing) dialog.current?.querySelector('select')?.focus()
    else if (previousComparison.current) {
      const button = previousComparison.current === 'disk' ? diskButton : historyButton
      button.current?.focus()
    }
    previousComparison.current = comparing
  }, [comparing])

  useEffect(() => {
    let current = true
    setVersions(undefined); setCommit(undefined); setComparing(false); setError(''); setNotice(''); setCopies(undefined); setPicked([])
    void files({ type: 'workspace-versions', workspaceId,
      request: { action: 'list', ...(selectedOnly ? { entryIds: targets.map(item => item.entryId) } : {}) } })
      .then(result => { if (current) setVersions(result.versions) })
      .catch(reason => { if (current) { setVersions([]); setError(message(reason)) } })
    return () => { current = false }
  }, [files, workspaceId, targets, selectedOnly])

  const save = async () => {
    if (!name.trim() || !targets.length || pending || !versions) return
    setPending('create'); setError(''); setNotice(''); setCopies(undefined)
    try {
      const created = await files({ ...scope, request: { action: 'create', name: name.trim(),
        entryIds: targets.map(item => item.entryId), ...(includeSources ? { includeSources: true } : {}) } })
      setVersions([created, ...versions]); setCommit(created.commit); setName(''); setPicked([])
      setNotice(`已在本机保存「${created.name}」`)
    } catch (reason) { setError(message(reason)) }
    finally { setPending(undefined) }
  }
  const restore = async (paths?: string[]) => {
    if (!active || pending) return
    setPending('restore'); setError(''); setNotice(''); setCopies(undefined)
    try {
      const result = await files({ ...scope, request: { action: 'restore', commit: active.commit, ...(paths?.length ? { paths } : {}) } })
      if (result.paths.length) setCopies(result)
      setError(result.errors.join('\n'))
    } catch (reason) { setError(message(reason)) }
    finally { setPending(undefined) }
  }
  const archive = async () => {
    if (!active || pending) return
    setPending('archive')
    try {
      const { bytes, suggestedName } = await files({ ...scope, request: {
        action: 'archive', commit: active.commit, ...(picked.length ? { paths: picked } : {}),
      } })
      const saved = await window.desktopAPI.exportBinary({ extension: 'zip', suggestedName, bytes })
      if (!saved) return
      setError(''); setCopies(undefined)
      setNotice('已将' + archiveScope + '另存为「' + saved.path + '」。解压后，将解压目录作为工作空间打开。')
    } catch (reason) { setNotice(''); setError(message(reason)) }
    finally { setPending(undefined) }
  }
  const pickSources = async (path: string) => {
    if (!active || pending) return
    setPending('sources'); setError(''); setNotice(''); setCopies(undefined)
    try {
      const { paths, warnings } = await selectVersionSources(files, workspaceId, active, path)
      setPicked(previous => [...new Set([...previous, ...paths])])
      setError(warnings.join('\n'))
      setNotice('已选中「' + path + '」' + (paths.length > 1 ? '及本版中的 ' + (paths.length - 1) + ' 个关联文件' : '') + '。请确认后再取出副本或另存 ZIP。')
    } catch (reason) { setError(message(reason)) }
    finally { setPending(undefined) }
  }

  return createPortal(<dialog className="workspace-versions" ref={dialog} aria-label="本地版本" aria-modal="true"
    onKeyDown={event => event.stopPropagation()} onCancel={event => {
      event.preventDefault()
      if (comparing) setComparing(false)
      else if (!pending) onClose()
    }}>
    <header>
      <History aria-hidden="true" size={19} />
      <h2>{comparing ? '对比版本' : '本地版本'}</h2>
      {comparing ? <button type="button" onClick={() => setComparing(false)}>返回版本列表</button> : <>
        {active && <button type="button" ref={diskButton} disabled={!!pending} onClick={() => setComparing('disk')}>对比磁盘稿</button>}
        {versions && versions.length > 1 && <button type="button" ref={historyButton} disabled={!!pending} onClick={() => setComparing('history')}>对比版本</button>}
      </>}
      <button type="button" onClick={onClose} aria-label="关闭本地版本" disabled={!!pending}><X size={18} /></button>
    </header>
    {comparing && versions && active
      ? <WorkspaceVersionsCompare workspaceId={workspaceId} files={files} versions={versions} active={active} date={date} disk={comparing === 'disk'} />
      : <>
    {targets.length ? <form onSubmit={event => { event.preventDefault(); void save() }}>
      {targets.length === 1 ? <strong>{targets[0].path}</strong> : <details>
        <summary>已选 {targets.length} 个文件</summary>
        <ul>{targets.map(file => <li key={file.entryId}>{file.path}</li>)}</ul>
      </details>}
      <div>
        <input aria-label="版本名称" placeholder="为本次版本命名" maxLength={200} value={name}
          onChange={event => setName(event.target.value)} disabled={!!pending} />
        <button className="workspace-versions__save" disabled={!versions || !!pending || !name.trim()} type="submit">
          {pending === 'create' ? '正在保存…' : '保存本地版本'}
        </button>
      </div>
      {targets.some(file => hasDocumentSources(file.path) || isVersionPage(file.path)) &&
        <label><input type="checkbox" checked={includeSources} disabled={!!pending}
          onChange={event => setIncludeSources(event.target.checked)} />一并保存关联来源（含 Office 引用和网页使用的本地资源）</label>}
      <p>{includeSources ? '来源按当前磁盘稿保存，可能与已采用的版本不同。' +
        (targets.some(item => hasDocumentSources(item.path)) ? '引用 GLX 中的表时，会带上整份来源工程。' : '') + '固定版本保持原样。'
        : targets.some(item => isVersionPage(item.path)) ? '只保存已选文件，网页依赖的脚本、样式和图片不会自动收录。'
        : '仅记录选中文件的磁盘版本。'}未保存的编辑不会收录。</p>
    </form> : <p className="workspace-versions__tip">在文件树中选中文件，即可保存磁盘版本。按住 Ctrl 可选多个文件。</p>}
    <section className="workspace-versions__history" aria-label="版本历史">
      <header>
        <h3>版本历史</h3>
        {!!targets.length && <label>
          <input type="checkbox" checked={selectedOnly} disabled={!!pending}
            onChange={event => setSelectedOnly(event.target.checked)} />按所选文件的当前路径筛选
        </label>}
      </header>
      {!versions ? <p role="status">正在读取本地版本…</p>
        : !active ? !error && <p>{selectedOnly ? <>当前路径下没有版本记录。文件已改名或移动时，可按旧路径查看。
          <button type="button" onClick={() => setSelectedOnly(false)}>查看全部版本</button></> : '这个工作空间还没有本地版本。'}</p>
          : <div className="workspace-versions__panes">
            <div className="workspace-versions__list">
              {versions.map(item => <button key={item.commit} type="button" aria-pressed={item === active}
                disabled={!!pending} onClick={() => { setCommit(item.commit); setNotice(''); setCopies(undefined); setError(''); setPicked([]) }}>
                <strong>{item.name}</strong>
                <time dateTime={item.createdAt}>{date.format(new Date(item.createdAt))}</time>
              </button>)}
            </div>
            <section className="workspace-versions__files" aria-label="版本文件清单">
              <header>
                {picked.length > 0 ? <>
                  <button type="button" disabled={!!pending} onClick={() => { setPicked([]); setError(''); setNotice('') }}>取消选择</button>
                  <button type="button" disabled={!!pending} onClick={() => void restore(picked)}>取出所选 {picked.length} 份副本</button>
                </> : <>
                  <h3>文件清单 · {active.files.length}</h3>
                  {active.files.length > 1 && <button type="button" disabled={!!pending} onClick={() => void restore()}>全部取出为副本</button>}
                </>}
                <button type="button" disabled={!!pending} title={archiveTip} onClick={() => void archive()}>
                  {picked.length ? '另存所选 ZIP' : '另存整版 ZIP'}
                </button>
              </header>
              <ul>{active.files.map(file => <li key={file.path}>
                {active.files.length > 1 || picked.length > 0
                  ? <input type="checkbox" disabled={!!pending} aria-label={'选择取出 ' + file.path}
                      checked={picked.includes(file.path)} onChange={event => {
                        setCopies(undefined); setNotice(''); setError('')
                        const checked = event.currentTarget.checked
                        setPicked(previous => checked ? [...previous, file.path] : previous.filter(item => item !== file.path))
                      }} />
                  : <File size={16} aria-hidden="true" />}
                <span>{file.path}<small>{size(file.bytes)}</small>
                  {(hasDocumentSources(file.path) || isVersionPage(file.path)) && <button type="button" disabled={!!pending}
                    className="workspace-versions__select-sources" title={file.path} onClick={() => void pickSources(file.path)}>
                    {isVersionPage(file.path) ? '选中网页及资源' : '选中关联来源'}
                  </button>}
                </span>
                {!picked.length && <button type="button" disabled={!!pending} aria-label={`取出副本 ${file.path}`}
                  onClick={() => void restore([file.path])}>{isVersionPage(file.path) ? '仅取入口' : '取出副本'}</button>}
              </li>)}</ul>
            </section>
          </div>}
      {active?.files.some(file => hasDocumentSources(file.path)) &&
        <WorkspaceVersionSourcesPanel key={active.commit} workspaceId={workspaceId} files={files} commit={active.commit} />}
    </section>
    <footer>
      <DismissibleError message={error} onDismiss={() => setError('')} />
      {copies && <section role="status">
        <div>
          <span>已取出 {copies.paths.length} 个文件到「{copies.directory}」</span>
          <button type="button" onClick={() => onReveal(copies.directory)}><FolderOpen size={15} />在文件树定位</button>
          {onOpenCopy && <button type="button" onClick={() => onOpenCopy(copies.entryId)}>打开副本工作空间</button>}
        </div>
        <p>{active && copies.paths.length < active.files.length ? '已取出部分文件，缺少的关联来源不会从原目录补入。' :
          '副本已与当前工作空间的关联来源隔离。将该文件夹作为工作空间打开，可继续使用副本中的关联。'}</p>
      </section>}
      {pending === 'restore' ? <p role="status">正在取出副本…</p>
        : pending === 'sources' ? <p role="status">正在读取这个版本的关联来源…</p>
        : pending === 'archive' ? <p role="status">正在准备 ZIP…</p>
        : notice ? <p role="status">{notice}</p>
        : !error && !copies && <p>{picked.length ? '需要继续联动时，请同时选中关联的来源。' :
          '版本保存在本机。取出时会在工作空间中新建文件夹，原件保持不变。'}</p>}
      {active && !copies && !pending && <p>{archiveTip}</p>}
    </footer>
    </>}
  </dialog>, document.body)
}
