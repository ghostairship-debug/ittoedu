import { Globe2 } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { CapturedCourseTarget } from '../documents/CourseV10DocumentBridge'
import { useWorkspaceMediaSource, type WorkspaceMediaSource } from '../lessonWorkspace/workspaceMediaSourceContext'
import { captureCourseInsertionTarget, mediaAuthoringError, type CourseInsertionOptions } from '../media/commitCourseMediaAuthoring'
import type { EditorStoreKernel } from '../store/editorStoreKernel'
import { insertWorkspaceProgram, workspaceProgramPlacement } from './embeddedProgram'
import { focusPathKey } from '../workbench/officeFocus'

const message = (reason: unknown) => reason instanceof Error ? reason.message : String(reason)

function openPages(workspace: WorkspaceMediaSource) {
  return workspace.workbookTabs?.tabs.flatMap(tab =>
    tab.kind === 'document' && tab.documentId && !tab.path && /\.html?$/i.test(tab.name)
      ? [{ documentId: tab.documentId, name: tab.name }] : []) ?? []
}

export function WorkspaceProgramDialog({ kernel, target, selected, placement, initialMode = 'live', close }: {
  kernel: EditorStoreKernel
  target: CapturedCourseTarget
  selected?: { workspaceId: string; path: string }
  placement?: CourseInsertionOptions
  initialMode?: 'embed' | 'live'
  close(): void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const workspace = useWorkspaceMediaSource()
  const { directory } = workspace
  const files = workspace.files ?? window.desktopAPI?.workspaceFiles
  const [list, setList] = useState<{ workspaceId: string; paths: string[] }>()
  const pages = initialMode === 'embed' && !selected ? openPages(workspace) : []
  const [path, select] = useState(selected?.path ?? '')
  const [mode, setMode] = useState<'live' | 'manual' | 'embed'>(initialMode)
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')

  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])

  useEffect(() => {
    if (!directory || !files) return
    if (selected) { setList({ workspaceId: selected.workspaceId, paths: [selected.path] }); return }
    let active = true
    void files({ type: 'root', directory }).then(async ({ workspaceId }) => {
      if (!active) return
      const paths = await files({ type: 'workspace-links', workspaceId, request: { action: 'sources', format: 'html' } })
      if (active) setList({ workspaceId, paths })
    }).catch(reason => { if (active) setIssue(message(reason)) })
    return () => { active = false }
  }, [directory, files, selected])

  const root = directory && focusPathKey(directory).replace(/\/$/, '') + '/'
  const canUseDrafts = mode === 'embed' && root && path && workspace.workbookTabs?.tabs.some(tab =>
    tab.kind === 'document' && tab.dirty && tab.path && focusPathKey(tab.path).startsWith(root))

  async function insert(includeDrafts = false, page?: typeof pages[number]) {
    if (busy || (!page && !path)) return
    setBusy(true)
    setIssue('')
    try {
      if (page) await insertWorkspaceProgram(kernel, target, { ...page, mode: 'embed', placement })
      else if (directory && list && path)
        await insertWorkspaceProgram(kernel, target, { directory, workspaceId: list.workspaceId, path, mode, placement, includeDrafts })
      else throw new Error('请重新选择网页。')
      close()
    } catch (reason) { setIssue(message(reason)); setBusy(false) }
  }

  const hint = pages.length ? '' : !directory ? '请先打开包含网页文件的工作空间，再来关联网页。'
    : !files ? '当前无法访问工作空间文件。请在果铃桌面端打开工作空间。'
    : !list ? (issue ? '' : '正在查找工作空间中的网页…')
    : !list.paths.length ? '工作空间中没有网页。请将 .html 或 .htm 文件保存到工作空间后再试。' : ''
  const title = initialMode === 'embed' ? '将网页放入当前 GLX' : '关联工作空间网页'
  return createPortal(<dialog className="modal" ref={dialog} aria-label={title}
    style={{ padding: 0, color: 'var(--text-primary)' }} onKeyDown={event => event.stopPropagation()}
    onCancel={event => { event.preventDefault(); if (!busy) close() }}>
    <div className="modal__body">
      <Globe2 size={25} color="var(--accent)" />
      <div>
        <h2 className="modal__title">{title}</h2>
        {hint && <p className="modal__message" role="status">{hint}</p>}
        {pages.length > 0 && <>
          <p className="modal__message">已打开，尚未另存。副本带上当前内容和附件，不会保存原稿。网页中的脚本会运行，请选择可信的内容。</p>
          {pages.map((page, index) => <p key={page.documentId}>
            <button type="button" className="primary-button" disabled={busy} onClick={() => void insert(false, page)}>
              插入当前稿副本 · {page.name}{pages.length > 1 ? '（从左数第 ' + (index + 1) + ' 个未存网页）' : ''}
            </button>
          </p>)}
        </>}
        {!!list?.paths.length && <>
          <label className="form-field">入口网页
            <select className="form-input" value={path} title={path} disabled={busy}
              onChange={event => { select(event.target.value); setIssue('') }}>
              <option value="" disabled>请选择 HTML 文件</option>
              {list.paths.map(item => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>
          <label className="form-field">关联方式
            <select className="form-input" value={mode} disabled={busy}
              onChange={event => setMode(event.target.value === 'embed' ? 'embed' : event.target.value === 'manual' ? 'manual' : 'live')}>
              <option value="live">实时跟随</option>
              <option value="manual">手动刷新</option>
              <option value="embed">仅嵌入副本</option>
            </select>
          </label>
          <p className="modal__message">{canUseDrafts
            ? '当前稿会带上入口和所用源码中尚未保存的修改，原文件保持不变。'
            : '工作空间文件只采用已保存的内容。'}网页中的脚本会运行，请选择可信的文件。</p>
          <p className="modal__message">工程会保留入口和实际读取的本地依赖，可在「工程原件与关联」取出采用时的源码。</p>
          <p className="modal__message">{mode === 'embed' ? '以后修改原文件不会影响这个副本。'
            : mode === 'live' ? '保存网页或依赖的修改会重新加载网页，投票、答题等进度可能重置。现场演示可选「手动刷新」。'
            : '外部保存不会打断当前互动。在属性中刷新后采用新版本，网页会重新加载。'}</p>
        </>}
        {issue && <p role="alert" style={{ overflowWrap: 'anywhere' }}>{issue}</p>}
      </div>
    </div>
    <div className="modal__actions">
      <button type="button" className="secondary-button" disabled={busy} onClick={close}>取消</button>
      {(pages.length === 0 || !!list?.paths.length) &&
        <button type="button" className={canUseDrafts ? 'secondary-button' : 'primary-button'} disabled={busy || !path} onClick={() => void insert()}>
          {busy ? '正在插入…' : canUseDrafts ? '插入已保存版' : mode === 'embed' ? '插入副本' : '插入并关联'}
        </button>}
      {canUseDrafts && <button type="button" className="primary-button" disabled={busy} onClick={() => void insert(true)}>
        插入当前稿副本
      </button>}
    </div>
  </dialog>, document.body)
}

export function useWorkspaceProgramInsertion(kernel: EditorStoreKernel, initialMode: 'embed' | 'live' = 'live') {
  const workspace = useWorkspaceMediaSource()
  const { directory } = workspace
  const [offer, setOffer] = useState<{ target: CapturedCourseTarget; placement: CourseInsertionOptions }>()
  function open() {
    try {
      const target = captureCourseInsertionTarget(kernel)
      setOffer({ target, placement: workspaceProgramPlacement(target) })
    }
    catch (reason) { mediaAuthoringError(kernel, reason) }
  }
  return { open, hasDrafts: initialMode === 'embed' && openPages(workspace).length > 0,
    dialog: offer && <WorkspaceProgramDialog key={directory} kernel={kernel} {...offer}
    initialMode={initialMode} close={() => setOffer(undefined)} /> }
}

export function InsertWorkspaceProgram({ kernel }: { kernel: EditorStoreKernel }) {
  const { open, dialog } = useWorkspaceProgramInsertion(kernel)
  return <>
    <button type="button" className="element-card element-card--primary element-card--workspace-page" aria-haspopup="dialog"
      title="选择工作空间中的 HTML 文件，实时跟随或手动刷新" onClick={open}>
      <span className="element-icon"><Globe2 size={20} /></span>
      关联网页
    </button>
    {dialog}
  </>
}
