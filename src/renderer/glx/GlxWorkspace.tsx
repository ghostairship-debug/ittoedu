import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ComponentProps } from 'react'
import { ArrowLeft, ArrowRight, Check, FilePlus2, FileUp, Link2, PanelLeft, PanelRight, Play, Redo2, Save, Send, SquarePen, Undo2, X } from 'lucide-react'
import { modelToProjectData } from '../../core/v2/glxDocumentModel'
import type { ProjectData } from '../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import type { DocumentHostAPI } from '../../shared/workbench/desktop'
import type { DocumentSnapshot } from '../../shared/workbench/document'
import type { GlxDocumentScope, GlxImportSource } from '../../shared/workbench/glxDesktop'
import { isGlxImage } from '../../shared/workbench/glxImageDisplay'
import { editorShortcut } from '../../shared/editorShortcuts'
import { isEditorNativeHistoryEvent } from '../editing/inputFocus'
import type { DocumentTabsController, LessonDocumentEditorHandle } from '../lessonWorkspace/controller/useDocumentTabsController'
import { documentSaveLabel } from '../lessonWorkspace/view/WorkspaceDocumentStatus'
import { captureSelection, workbenchSelection } from '../workbench/SelectionContextController'
import { GlxDeliveryDialog } from './GlxDeliveryDialog'
import { GlxInspector } from './GlxInspector'
import { GlxImageEditor } from './GlxImageEditor'
import { GlxOfficeEditor } from './GlxOfficeEditor'
import { GlxPageRail } from './GlxPageRail'
import { GlxSurface, type GlxSurfaceProps } from './GlxSurface'
import { resolveGlxNavigation } from './glxNavigation'
import { GlxBindingsDialog } from './GlxBindingsDialog'
import { GlxSourceEditor } from './GlxSourceEditor'
import './glxWorkspace.css'

type Props = { documentId: string; active: boolean; workspaceDirectory?: string; api: DocumentHostAPI
  prepareSource?(source: GlxImportSource): Promise<GlxImportSource | undefined>
  reveal?: DocumentTabsController['glxTarget']
  onDirtyChange(dirty: boolean): void
}
type Hit = Parameters<GlxSurfaceProps['onOpen']>[1]
type Focus = { path: string; point?: Hit; blockId?: string }
type View = { snapshot: DocumentSnapshot; project: ProjectData }
type Frame = GlxDocumentScope & { path: string; pageId: string; blockId?: string }
const explain = (error: unknown) => error instanceof Error ? error.message : String(error)
const scopeOf = ({ documentId, epoch, revision }: DocumentSnapshot): GlxDocumentScope => ({ documentId, epoch, baseRevision: revision })

function usePreview({ documentId, epoch, baseRevision, pageId, blockId }: Frame, editing = false, enabled = true) {
  const [preview, setPreview] = useState<{url?: string; error?: string}>({})
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    const glx = window.desktopAPI!.glx!
    void glx({ type: 'preview', documentId, epoch, baseRevision, pageId, blockId, editing })
      .then(url => { if (!cancelled) setPreview({url}) }, error => { if (!cancelled) setPreview({error: explain(error)}) })
    return () => { cancelled = true }
  }, [documentId, epoch, baseRevision, pageId, blockId, editing, enabled])
  return preview
}

function Original(frame: Frame) {
  const { url, error } = usePreview(frame)
  return error ? <div className="glx-preview-error" role="alert">{error}</div>
    : url ? <iframe className="glx-frame" title={frame.path} sandbox="allow-scripts" src={url} />
    : <div className="glx-preparing">正在载入原件…</div>
}

function Source({ frame, ...props }: ComponentProps<typeof GlxSourceEditor> & { frame: Frame }) {
  const { url, error } = usePreview(frame, true, /\.html?$/i.test(frame.path))
  return <>{error && <p role="alert">{error}</p>}<GlxSourceEditor {...props} previewUrl={url} /></>
}

/** This tab only projects committed snapshots. The host owns History and pending saves. */
export const GlxWorkspace = forwardRef<LessonDocumentEditorHandle, Props>(function GlxWorkspace(
  { api, documentId, active, workspaceDirectory, prepareSource, reveal, onDirtyChange }, ref) {
  const glx = window.desktopAPI!.glx!
  const [view, show] = useState<View>()
  const latest = useRef<View | undefined>(undefined)
  const [error, setError] = useState('')
  const [locked, setLocked] = useState(false)
  const [autosave, setAutosave] = useState(false)
  const [suspended, suspend] = useState(false)
  const [preview, setPreview] = useState(false)
  const [previewRun, setPreviewRun] = useState(0)
  const [rail, setRail] = useState(true)
  const [inspector, setInspector] = useState(() => window.innerWidth >= 1080)
  const [dialog, setDialog] = useState<'deliver' | 'bindings'>()
  const [current, setPage] = useState('')
  const [selected, select] = useState<string[]>([])
  const [cameraId, camera] = useState<string>()
  const [stateId, scene] = useState<string>()
  const [focus, setFocus] = useState<Focus>()
  const [imageId, setImageId] = useState<string>()
  const [editing, showEditing] = useState(false)
  const dirtyInput = useRef(false)
  const setEditing = useCallback((dirty: boolean) => {
    dirtyInput.current = dirty
    showEditing(dirty)
  }, [])
  const editor = useRef<{flush(): Promise<boolean>}>(null)
  const root = useRef<HTMLDivElement>(null)
  const listeners = useRef(new Set<() => void>())
  const pending = useRef(new Set<Promise<unknown>>())
  const dirtyCallback = useRef(onDirtyChange)
  dirtyCallback.current = onDirtyChange
  const report = useCallback((error: unknown) => setError(explain(error)), [])
  const receive = useCallback((snapshot: DocumentSnapshot) => {
    const old = latest.current
    if (snapshot.documentId !== documentId || old && (old.snapshot.epoch !== snapshot.epoch ||
      (old.snapshot.sequence ?? old.snapshot.revision) > (snapshot.sequence ?? snapshot.revision))) return
    const project = old && snapshot.revision === old.snapshot.revision ? old.project : modelToProjectData(snapshot.model)
    latest.current = { snapshot, project }
    show(latest.current)
    for (const listener of listeners.current) listener()
  }, [documentId])
  const refresh = useCallback(async () => {
    const snapshot = await api.read(documentId)
    receive(snapshot)
    return snapshot
  }, [api, documentId, receive])
  const track = useCallback(async <T,>(task: Promise<T>) => {
    pending.current.add(task)
    try { return await task } finally { pending.current.delete(task) }
  }, [])
  const drain = useCallback(async () => {
    try {
      if (editor.current && !await editor.current.flush()) return false
      await Promise.all([...pending.current])
      await refresh()
      // A fresh keystroke can arrive while the host reads back the applied draft.
      if (dirtyInput.current) {
        setError('准备期间又有新输入，已保留在原件编辑器中。请确认后重试。')
        return false
      }
      return true
    } catch (e) { report(e); return false }
  }, [refresh, report])
  const save = useCallback(async (saveAs = false) => {
    try {
      if (!await drain()) return false
      const result = await api.saveWithDialog(documentId, saveAs)
      if (!result) return false
      receive(result)
      setError('')
      return true
    } catch (e) { report(e); return false }
  }, [api, documentId, drain, report, receive])
  const history = useCallback(async (type: 'undo' | 'redo', fromEditor = false) => {
    // Native Office already flushed before requesting history. A second
    // drain would wait on the same history operation.
    if (!fromEditor && !await drain()) return
    const { snapshot } = latest.current!
    const result = await track(api.dispatch({ ...scopeOf(snapshot), actor: 'human', operationId: crypto.randomUUID(), mutation: {type} }))
    if ('code' in result) throw new Error(result.message)
    await refresh()
  }, [api, track, drain, refresh])
  const session = useMemo(() => ({
    documentId,
    get committedDocument() { return latest.current?.snapshot },
    getSnapshot: () => ({ dirty: !!latest.current?.snapshot.dirty || dirtyInput.current }),
    subscribe: (fn: () => void) => { listeners.current.add(fn); return () => { listeners.current.delete(fn) } },
    drain,
    suspendForClose: () => suspend(true),
    resumeAfterCloseCancelled: () => suspend(false),
    dispose: () => { listeners.current.clear() },
  }), [documentId, drain])
  const insertGlx = useCallback(async (prepare: () => Promise<GlxImportSource | undefined>) => {
    const before = latest.current
    if (!before || focus || preview || dialog || suspended || before.snapshot.humanEditingBlocked)
      throw new Error('请先返回可编辑的工程画布。')
    const pageId = before.project.deck.pages.find(p => p.id === current)?.id ?? before.project.deck.pages[0]?.id
    if (!pageId) throw new Error('请先选择放入原件的页面。')
    const source = await prepare()
    if (!source || root.current?.dataset.active !== 'true') return
    const blocks = before.project.canvas.blocks
    const ids = selected.filter(id => blocks.some(b => b.id === id && b.pageId === pageId))
    const result = await track(glx({ type: 'insert', ...scopeOf(before.snapshot), source, pageId,
      blockId: ids.length === 1 ? ids[0] : undefined }))
    if (!result) return
    receive(result)
    // Adding a WebVTT track edits the selected player in place.
    const added = latest.current!.project.canvas.blocks.filter(b => b.pageId === pageId && !blocks.some(prior => prior.id === b.id))
    if (added.length) select(added.map(b => b.id))
  }, [current, selected, focus, preview, dialog, suspended, glx, receive, track])
  useImperativeHandle(ref, () => ({
    insertGlx,
    glxSelection() {
      const data = latest.current?.project
      const pageId = data?.deck.pages.find(p => p.id === current)?.id ?? data?.deck.pages[0]?.id
      if (!data || !pageId) return
      const blockIds = (focus?.blockId ? [focus.blockId] : selected)
        .filter(id => data.canvas.blocks.some(b => b.pageId === pageId && b.id === id))
      return { pageId, blockIds }
    },
    session, getContextualEditTarget: () => null, flush: () => save(), saveAs: () => save(true),
    async close() {
      if (!await drain()) return false
      try { return await api.closeWithDialog(documentId) }
      catch (e) { report(e); return false }
    },
    preserveDraft: () => drain(), preserveAndClose: () => drain(),
  }), [insertGlx, session, save, api, drain, documentId, report, current, selected, focus])
  const onPage = useCallback((id: string) => {
    setPage(id); select([]); scene(undefined); camera(undefined)
  }, [])
  useEffect(() => {
    if (!active || !reveal || suspended) return
    let live = true
    const locate = async () => {
      if (!await drain() || !live) return
      const { target } = reveal
      const { project, snapshot } = latest.current!
      const destination = 'cell' in target ? target.embedded : target
      if (!destination || destination.projectId !== project.manifest.projectId)
        throw new Error('工程已更换，请重新查看文件关联。')
      const block = project.canvas.blocks.find(item => 'instanceId' in destination
        ? item.id === destination.instanceId : item.path === destination.assetId)
      const page = project.deck.pages.find(item => block ? item.id === block.pageId
        : 'instanceId' in destination ? item.id === destination.instanceId : item.path === destination.assetId)
      let source: Focus | undefined
      if ('cell' in target && target.embedded) {
        const path = target.embedded.assetId
        const data = await glx({ type: 'office', ...scopeOf(snapshot), action: 'office.inspect', input: { path } })
        if (!live) return
        if (data.binding.fileVersion !== target.version || data.inspection?.format !== 'xlsx')
          throw new Error('工作簿已变化，请重新查看文件关联。')
        const index = data.inspection.sheets.filter(sheet => !sheet.state).findIndex(sheet => sheet.name === target.sheet)
        if (index < 0) throw new Error('当前工作簿中找不到可见的来源工作表。')
        source = { path, blockId: block?.id, point: { x: 0, y: 0, page: index, cell: target.cell } }
      }
      if (!page && !source) throw new Error('当前稿中找不到原来的位置，请核对工程中的修改。')
      if (dirtyInput.current || latest.current?.snapshot.revision !== snapshot.revision)
        throw new Error('编辑内容已改变，请确认当前稿后重新定位。')
      setPreview(false)
      if (page) onPage(page.id)
      if (block) select([block.id])
      setEditing(false)
      setFocus(source)
    }
    void locate().catch(reason => { if (live) report(reason) }).finally(() => { if (live) reveal.handled() })
    return () => { live = false }
  }, [active, reveal, suspended, drain, glx, onPage, report])
  useEffect(() => {
    const owner = crypto.randomUUID()
    let attached = true
    const stop = api.subscribe(event => {
      if (event.type === 'closed') return
      const header = event.type === 'changed' ? event.snapshot : event.head
      if (header.documentId !== documentId) return
      if (event.type === 'changed') receive(event.snapshot)
      else void refresh().catch(e => { if (attached) report(e) })
    })
    const flush = async () => {
      if (!await drain()) throw new Error('请先处理正在编辑的原件。')
    }
    const unregister = workbenchSelection.register(documentId, async () => { await flush(); return latest.current!.snapshot }, flush)
    void api.setInputOwner?.(documentId, owner, true).catch(report)
    void refresh().catch(report)
    return () => {
      attached = false
      stop()
      unregister()
      void api.setInputOwner?.(documentId, owner, false).catch(() => {})
    }
  }, [api, documentId, receive, refresh, report, drain])
  const snapshot = view?.snapshot, project = view?.project
  const dirty = !!snapshot?.dirty || editing
  useEffect(() => { dirtyCallback.current(dirty) }, [dirty])
  useEffect(() => {
    if (!snapshot || !autosave || suspended || !snapshot.dirty || snapshot.saving || snapshot.saveError
      || snapshot.binding.kind !== 'file' || editing || error) return
    const timer = setTimeout(() => { void save() }, 900)
    return () => clearTimeout(timer)
  }, [autosave, suspended, snapshot, error, editing, save])
  const pages = project?.deck.pages
  const page = pages?.find(p => p.id === current) ?? pages?.[0]
  const pageId = page?.id
  const visibleBlocks = project?.canvas.states.find(s => s.pageId === pageId && s.id === stateId)?.visibleBlockIds
  const imageBlock = active && !suspended && !preview && !dialog && !focus && !snapshot?.humanEditingBlocked
    && imageId && selected.length === 1 && selected[0] === imageId && (!visibleBlocks || visibleBlocks.includes(imageId))
    ? project?.canvas.blocks.find(b => b.id === imageId && b.pageId === pageId && isGlxImage(b.path)) : undefined
  useEffect(() => {
    if (imageId && !imageBlock) setImageId(undefined)
  }, [imageId, imageBlock])
  useEffect(() => {
    if (active && !suspended && pageId) workbenchSelection.glxFocusChanged()
  }, [active, suspended, documentId, snapshot?.epoch, snapshot?.revision, pageId, selected, focus?.blockId])
  useEffect(() => {
    if (!active || suspended) return
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || dialog || focus || !root.current) return
      if (event.key === 'Escape' && preview) { setPreview(false); return }
      if (event.target instanceof Element && event.target !== document.body && !root.current.contains(event.target) &&
          !(imageBlock && event.target.closest('.image-edit-panel--floating'))) return
      const shortcut = editorShortcut(event)
      if (shortcut === 'undo' || shortcut === 'redo') {
        if (isEditorNativeHistoryEvent(event)) return
        event.preventDefault()
        if (latest.current?.snapshot.humanEditingBlocked) return
        void history(shortcut).catch(report)
      } else if (!event.ctrlKey && !event.metaKey && preview && pages && page && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
        if (event.target instanceof Element && event.target.closest('input, textarea, [contenteditable=true]')) return
        const next = pages[pages.indexOf(page) + (event.key === 'ArrowRight' ? 1 : -1)]
        if (next) onPage(next.id)
      }
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [active, suspended, dialog, preview, history, focus, imageBlock, pages, page, onPage, report])
  useEffect(() => {
    if (!active || !preview || !pages || !page || !project) return
    const onNavigate = (event: MessageEvent) => {
      const value = event.data
      if (value?.type !== 'glx.navigate' || !Array.from(root.current?.querySelectorAll<HTMLIFrameElement>('.glx-frame') ?? [])
        .some(frame => frame.contentWindow === event.source && !frame.closest('[hidden]'))) return
      const destination = resolveGlxNavigation(project, page.id, stateId, value)
      if (!destination) return
      if (destination.restart) setPreviewRun(run => run + 1)
      if (destination.reset) onPage(destination.pageId)
      if (destination.stateId) scene(destination.stateId)
      if (destination.cameraId) camera(destination.cameraId)
    }
    window.addEventListener('message', onNavigate)
    return () => window.removeEventListener('message', onNavigate)
  }, [active, page, pages, project, preview, onPage, stateId])

  if (!view || !project || !page || !pageId || !pages || !snapshot)
    return <div className="glx-loading" role={error ? 'alert' : 'status'}>{error || '正在打开工程…'}</div>
  const scope = scopeOf(snapshot)
  const index = pages.indexOf(page)
  const ids = selected.filter(id => project.canvas.blocks.some(b => b.id === id && b.pageId === pageId))
  const onEdit = async (operations: ProjectEditInput['operations']) => {
    receive(await track(glx({ type: 'project', ...scope, operations })))
  }
  async function insert(mode: 'insert' | 'new' | 'import') {
    if (mode === 'insert' && prepareSource) return insertGlx(async () => {
      const path = await glx({ type: 'pick-original', includeCaptions: true })
      return path ? prepareSource({ path }) : undefined
    })
    const result = await track(mode === 'insert' ? glx({ type: 'insert', ...scope, pageId: pageId!, blockId: ids.length === 1 ? ids[0] : undefined })
      : glx({ type: 'add-page', ...scope, pageId: pageId!, importFile: mode === 'import' }))
    if (!result) return
    receive(result)
    const after = latest.current!.project
    const added = after.deck.pages.find(p => !pages!.some(prior => prior.id === p.id))
    if (added) onPage(added.id)
    else {
      const placed = after.canvas.blocks.filter(b => !project!.canvas.blocks.some(prior => prior.id === b.id))
      if (placed.length) select(placed.map(b => b.id))
    }
  }
  const blocked = suspended || snapshot.humanEditingBlocked
  const onOpen = (path: string, point?: Hit) => {
    if (blocked) return
    const matches = project.canvas.blocks.filter(b => b.pageId === pageId && b.path === path)
    const candidates = point?.blockId ? matches.filter(b => b.id === point.blockId) : matches.filter(b => ids.includes(b.id))
    const block = candidates.length === 1 ? candidates[0] : !point?.blockId && matches.length === 1 ? matches[0] : undefined
    if (isGlxImage(path) && Object.hasOwn(project.files, path) && matches.length) {
      if (!block) { setError('请在画布上双击要编辑的图片。'); return }
      setError('')
      select([block.id])
      setImageId(block.id)
      return
    }
    if (typeof project.files[path] !== 'string' && !/\.(xlsx|docx|pptx)$/i.test(path)) {
      setError('此原件可在预览中查看或播放，也可以从交付中提取。')
      return
    }
    setFocus({path, point, blockId: block?.id})
  }
  const inspect = (input: unknown) => glx({ type: 'office', ...scope, action: 'office.inspect', input })
  const edit = async (input: unknown, expectedRevision: number) => {
    const data = await track(glx({ type: 'office', ...scope, baseRevision: expectedRevision, action: 'office.edit', input }))
    await refresh()
    const current = latest.current
    const bytes = current?.snapshot.revision === data.revision && current.project.files[data.binding.path]
    return bytes instanceof Uint8Array ? { ...data, bytes } : data
  }
  const onBindings = async (bindings: ProjectData['bindings'], change?: {path:string; before:string; after:string}) => {
    receive(await track(glx({ type: 'bindings', ...scope, bindings, change })))
  }
  const closeEditor = () => { setEditing(false); setFocus(undefined) }
  const viewProps = { project, pageId, readOnly: blocked, selected: ids, onSelect: select, onEdit, onOpen, cameraId, stateId, onError: setError }
  const saveLabel = editing ? '正在编辑' : documentSaveLabel(snapshot)
  const next = pages[index + 1], previous = pages[index - 1]
  const file = focus && project.files[focus.path]
  return <div className="glx-workspace" ref={root} data-preview={preview} data-active={active} inert={suspended || undefined}
    data-document-id={snapshot.documentId} data-revision={snapshot.revision} data-active-page={pageId} data-page-index={index}
    data-state-id={stateId ?? (preview ? project.canvas.states.find(s => s.pageId === pageId && s.initial)?.id : undefined)}>
    <header className="glx-actions">
      {!preview ? <>
        <button title="页面与章节" aria-pressed={rail} onClick={() => setRail(!rail)}><PanelLeft /></button>
        <button title="撤销" disabled={blocked || !snapshot.undoDepth} onClick={() => void history('undo').catch(report)}><Undo2 /></button>
        <button title="重做" disabled={blocked || !snapshot.redoDepth} onClick={() => void history('redo').catch(report)}><Redo2 /></button>
        <span className="glx-divider" />
        <button disabled={blocked} title="放入 Office、网页、图片、音视频或为选中媒体添加字幕" onClick={() => void insert('insert').catch(report)}><FileUp />插入原件</button>
        <button disabled={blocked} title="导入网页为新页" onClick={() => void insert('import').catch(report)}><FilePlus2 />导入网页</button>
        <button disabled={blocked} onClick={() => onOpen(page.path)}><SquarePen />编辑本页</button>
        <button disabled={blocked} onClick={() => setDialog('bindings')}><Link2 />数据联动</button>
        <span className="glx-spacer" />
        <button disabled={snapshot.saving} title={saveLabel + ' · Ctrl+S'} onClick={() => void save()}><Save />{saveLabel === '已保存' ? '已保存' : '保存'}</button>
        <label className="glx-auto"><input type="checkbox" checked={autosave} disabled={snapshot.binding.kind !== 'file'}
          onChange={event => setAutosave(event.target.checked)} />自动保存</label>
        <button onClick={() => setPreview(true)}><Play />预览</button>
        <button className="glx-primary" onClick={() => void glx({ type: 'protection', ...scope })
          .then(value => { setLocked(value); setDialog('deliver') }).catch(report)}><Send />交付</button>
        <button title="原件与镜头" aria-pressed={inspector} onClick={() => setInspector(!inspector)}><PanelRight /></button>
      </> : <>
        <button disabled={!previous} onClick={() => onPage(previous.id)}><ArrowLeft />上一页</button>
        <span className="glx-count">{index + 1} / {pages.length}　{page.title}</span>
        <button disabled={!next} onClick={() => onPage(next.id)}>下一页<ArrowRight /></button>
        {page.nextPageId && <button onClick={() => onPage(page.nextPageId!)}>固定跳转</button>}
        <span className="glx-spacer" />
        <button className="glx-primary" onClick={() => setPreview(false)}><Check />返回编辑</button>
      </>}
    </header>
    {error && <div className="glx-banner" role="alert">{error}<button title="关闭提示" onClick={() => setError('')}><X /></button></div>}
    <div className="glx-stage">
      {!preview && rail && <GlxPageRail project={project} pageId={pageId} readOnly={blocked} onPage={onPage} onEdit={onEdit} onError={setError} onAdd={() => insert('new')} />}
      <div className="glx-sheet"><GlxSurface {...viewProps} preview={preview} renderFile={(path, blockId) =>
        <Original key={JSON.stringify([previewRun, pageId, blockId, path])} {...scope} pageId={pageId} path={path} blockId={blockId} />} /></div>
      {!preview && inspector && <GlxInspector {...viewProps} onCamera={camera} onState={scene} />}
    </div>
    {imageBlock && project.files[imageBlock.path] !== undefined && <GlxImageEditor key={imageBlock.id}
      root={root} block={imageBlock} file={project.files[imageBlock.path]} revision={snapshot.revision} directory={workspaceDirectory}
      onChange={async change => receive(await track(glx({ type: 'image', ...scope, pageId, blockId: imageBlock.id, change })))}
      onClose={() => setImageId(undefined)} onSource={() => setFocus({ path: imageBlock.path, blockId: imageBlock.id })} />}
    {dialog === 'deliver' && <GlxDeliveryDialog files={[...Object.keys(project.files), ...project.manifest.media ?? []]}
      documentId={documentId} epoch={snapshot.epoch} revision={snapshot.revision} workspaceDirectory={workspaceDirectory}
      protectedByPassword={locked} onClose={() => setDialog(undefined)}
      deliver={request => glx({ type: 'deliver', ...scope, request })} />}
    {dialog === 'bindings' && <GlxBindingsDialog project={project} onEdit={onEdit} onBindings={onBindings}
      inspect={inspect} edit={edit} onClose={() => setDialog(undefined)} />}
    {focus && <section className="glx-deep" role="region" aria-label="原件编辑"
      style={snapshot.humanEditingBlocked ? { display: 'none' } : undefined}>
      {typeof file === 'string' ? <Source key={focus.path} ref={editor} frame={{...scope, pageId, path: focus.path, blockId: focus.blockId}}
        path={focus.path} source={file} revision={snapshot.revision} point={focus.point} onClose={closeEditor} onDirtyChange={setEditing}
        onOrganize={async picked => {
          const target = focus.blockId
            ? { kind: 'course-instance' as const, surfaceId: pageId, instanceId: focus.blockId }
            : { kind: 'course-surface' as const, surfaceId: pageId }
          const selection = captureSelection(snapshot, [target], focus.path)
          const focusText = picked
            ? `请优先处理我在预览中点选的文字，文字片段为 ${JSON.stringify(picked.text)}，画面中的位置为 ${JSON.stringify(picked.location)}。`
            : ''
          await workbenchSelection.addToDraft(selection,
            `请只整理当前工程的网页原件 ${JSON.stringify(focus.path)}，让重复文案和动态文字能在画布上逐项点选修改。${focusText}保留原有外观、交互、链接、数据与人工修改。直接整理标准源码，避免靠运行时覆盖文字。请说明可断开 AI 后复验的改字位置。`)
        }}
        onCommit={async (source, expectedRevision) => receive(await track(glx({ type: 'source', ...scope, baseRevision: expectedRevision, path: focus.path, source })))} />
        : <GlxOfficeEditor ref={editor} key={JSON.stringify([focus.path, focus.point?.page, focus.point?.cell])} bytes={file} path={focus.path} point={focus.point}
          revision={snapshot.revision} inspect={inspect} edit={edit} onClose={closeEditor} onDirtyChange={setEditing}
          onSave={() => save()} draftDirty={snapshot.dirty} active={active}
          canUndo={snapshot.undoDepth > 0} canRedo={snapshot.redoDepth > 0} onUndo={() => history('undo', true)} onRedo={() => history('redo', true)} />}
    </section>}
  </div>
})
