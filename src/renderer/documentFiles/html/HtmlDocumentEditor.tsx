import { DismissibleError } from '../../ui/DismissibleError'
import { VideoExportButton, VideoExportDialog } from '../../ui/VideoExportDialog'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useReducer, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import { htmlPreviewBindingVersion, type HtmlDevelopmentStatus, type HtmlPreviewLease } from '../../../shared/workbench/htmlPreview'
import { PlainTextDocumentEditor, type PlainTextDocumentEditorHandle, type PlainTextSourceRange } from '../PlainTextDocumentEditor'
import { HtmlPreviewPane } from './HtmlPreviewPane'
import type { TimelineFlushResult } from './HtmlTimelineBar'
import type { InlineTextHistory } from '../../ui/CanvasPlainTextEditor'
import { useHtmlDevelopmentService } from './HtmlDevelopmentService'
import { useHtmlPortableExport } from './HtmlPortableExport'
import { HtmlTableChart } from './HtmlTableChart'
import { hasAnimationControls, hasAnimationStyles, setAnimationControls } from './htmlAnimationControls'
import { commitHtmlSource, currentScript, type EditedModule, type OpenScript } from './commitHtmlSource'
import { HtmlTextDrafts } from './htmlTextDrafts'
import { htmlTargetNode, type HtmlEditingTarget, type HtmlSourceSelection } from './htmlEditingTarget'
import { HtmlSourceAnalysis } from './htmlSourceAnalysis'
import type { DocumentHostAPI } from '../../../shared/workbench/desktop'
import { HtmlTextDraftRecovery } from './htmlTextDraftRecovery'
import { ListVideo } from 'lucide-react'

type EditorTarget = HtmlEditingTarget & { backward?: boolean }

export interface HtmlDocumentEditorProps {
  tabId: string
  active?: boolean
  committed: DocumentSnapshot
  source: string
  onDraft(source: string): void
  onUndo(): void
  onRedo(): void
  onSave?(): void
  onPendingDraftChange?(dirty: boolean): void
  onInlineHistoryChange?(history: InlineTextHistory | null): void
  onPendingScriptsChange?(names: string[]): void
  documentActions?: ReactNode
  onTargetSource?(target: HtmlSourceSelection | null): void
  documents?: DocumentHostAPI
  onOpenDocument?(path: string): Promise<void>
  onOpenModel?(path: string): Promise<void>
}

export interface HtmlDocumentEditorHandle extends PlainTextDocumentEditorHandle {
  saveScripts(): Promise<boolean>
  flush(): { ready: boolean; source: string; sourceChangeHints?: Array<{ from: number; to: number; inserted: number }> }
  prepare(): Promise<{ ready: boolean; source: string; issue?: string; sourceChangeHints?: Array<{ from: number; to: number; inserted: number }> }>
}

/** HTML is still one canonical text document. The preview lease is a view of its committed source. */
export const HtmlDocumentEditor = forwardRef<HtmlDocumentEditorHandle, HtmlDocumentEditorProps>(function HtmlDocumentEditor({ tabId, active = true, committed, source, onDraft, onUndo, onRedo, onSave, onPendingDraftChange, onInlineHistoryChange, onPendingScriptsChange, documentActions, onTargetSource, documents, onOpenDocument, onOpenModel }, ref) {
  const committedSource = committed.model.kind === 'text' ? committed.model.source : ''
  const latestSource = useRef(source); latestSource.current = source
  const latestCommittedSource = useRef(committedSource); latestCommittedSource.current = committedSource
  // A new, empty page has no preview element to type into. Once editing has
  // begun the author owns the view, including after undo or deleting all text.
  const [mode, setMode] = useState<'preview' | 'source'>(() =>
    committed.binding.kind === 'untitled' && !source && !committedSource ? 'source' : 'preview')
  const [previewLease, setLease] = useState<HtmlPreviewLease | null>(null)
  // A development frame can disappear before the user clicks Save. Track
  // only modules edited on this page, not every draft in the Vite project.
  const modules = useMemo(() => new Map<string, EditedModule>(), [committed.documentId, committed.epoch])
  const pendingScripts = useCallback(() => {
    const local = previewLease?.openScripts?.filter(s => s.dirty && !modules.has(s.documentId)) ?? []
    return [...local, ...modules.values()]
  }, [previewLease?.openScripts, modules])
  // Save events can refresh the lease before saveScripts resolves. Publish
  // from the current render only, never from the lease captured before await.
  const [moduleVersion, modulesChanged] = useReducer((version: number) => version + 1, 0)
  useEffect(() => onPendingScriptsChange?.(pendingScripts().map(s => s.name)),
    [onPendingScriptsChange, pendingScripts, moduleVersion])
  useEffect(() => {
    return (documents ?? window.desktopAPI?.documents)?.subscribe?.(event => {
      const head = event.type === 'closed' ? event : event.type === 'changed' ? event.snapshot : event.head
      const edited = modules.get(head.documentId)
      if (edited?.epoch === head.epoch && (!('dirty' in head) || !head.dirty && !head.saving && !head.saveError && head.revision >= edited.revision)) {
        modules.delete(head.documentId)
        modulesChanged()
      }
    })
  }, [documents, modules])
  const updateScript = useCallback((before: OpenScript, after: OpenScript) => {
    setLease(existing => existing?.openScripts?.includes(before)
      ? { ...existing, openScripts: existing.openScripts.map(script => script === before ? after : script) }
      : existing)
  }, [])
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [viewIssue, setViewIssue] = useState<string | null>(null)
  const [recoveryIssue, setRecoveryIssue] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  const sourceEditor = useRef<PlainTextDocumentEditorHandle>(null)
  const programInput = useRef<(() => Promise<boolean>) | null>(null)
  const timelineInput = useRef<(() => Promise<TimelineFlushResult>) | null>(null)
  const composing = useRef(false)
  const latestRevision = useRef(committed.revision); latestRevision.current = committed.revision
  const [target, setTarget] = useState<EditorTarget | null>(null)
  const pendingSourceRange = useRef<{ text: string; target: EditorTarget } | null>(null)
  const selectTarget = (value: EditorTarget | null) => {
    pendingSourceRange.current = null
    setTarget(value)
    onTargetSource?.(value?.source && source === committedSource && value.revision === committed.revision
      ? { revision: value.revision, from: value.source.from, to: value.source.to } : null)
  }
  // CodeMirror reports the new caret in the same update as onDraft, before
  // the document session publishes that revision. Never use it on older text.
  const selectSourceRange = (range: PlainTextSourceRange | null) => {
    const text = sourceEditor.current?.flush().source
    if (!range || text === undefined) return selectTarget(null)
    const next: EditorTarget = { revision: range.revision, backward: range.backward,
      source: { kind: 'text', from: range.from, to: range.to } }
    if (text === source && source === committedSource) return selectTarget(next)
    selectTarget(null)
    pendingSourceRange.current = { text, target: next }
  }
  useEffect(() => { selectTarget(null) }, [committed.documentId, committed.epoch])
  useEffect(() => {
    const pending = pendingSourceRange.current
    if (!pending) return
    if (pending.text !== source) pendingSourceRange.current = null
    else if (source === committedSource) selectTarget({ ...pending.target, revision: committed.revision })
  }, [source, committedSource, committed.revision])
  const textDrafts = useMemo(() => new HtmlTextDrafts(), [committed.documentId, committed.epoch])
  const inputOwner = useRef({ documentId: committed.documentId, epoch: committed.epoch, drafts: textDrafts })
  inputOwner.current = { documentId: committed.documentId, epoch: committed.epoch, drafts: textDrafts }
  const retained = useSyncExternalStore(textDrafts.subscribe, textDrafts.read)
  const [inlineDraftId, setInlineDraftId] = useState<number>()
  // The input already shows this draft. A second copy above the preview would
  // move the page under the caret and resize the running program as we type.
  const otherDrafts = retained.filter(draft => draft.issue || draft.id !== inlineDraftId)
  const recovery = useMemo(() => new HtmlTextDraftRecovery(textDrafts, { documentId: committed.documentId, epoch: committed.epoch },
    documents ?? window.desktopAPI?.documents, setRecoveryIssue), [textDrafts, documents])
  useEffect(() => recovery.mount(), [recovery])
  const leaseQueue = useRef<Promise<void>>(Promise.resolve())
  const reloadPreview = useRef<(() => void) | null>(null)
  const analysis = useMemo(() => new HtmlSourceAnalysis(committedSource), [committedSource, committed.documentId, committed.epoch])
  textDrafts.setAnalysis(analysis)
  const sourceAddress = useMemo(() => mode === 'source' && source === committedSource && target?.revision === committed.revision
    ? target.source ?? htmlTargetNode(target, analysis.nodes, committed.revision)?.address : undefined, [mode, source, committedSource, target, analysis, committed.revision])
  useEffect(() => {
    if (mode === 'source' && active && sourceAddress) sourceEditor.current?.revealRange({
      revision: committed.revision, from: sourceAddress.from, to: sourceAddress.to, backward: target?.backward,
    })
  }, [mode, active, committed.revision, analysis])
  useEffect(() => { if (source !== committedSource && target) selectTarget(null) }, [source, committedSource, target])
  useEffect(() => { textDrafts.reconcile(committedSource) }, [textDrafts, retained, committedSource, committed.revision])
  useEffect(() => { onPendingDraftChange?.(retained.length > 0) }, [retained.length, onPendingDraftChange])
  const pendingSource = () => sourceEditor.current?.flush() ?? { ready: true, source: latestSource.current }
  const prepare = async () => {
    const captured = inputOwner.current
    if (programInput.current && !await programInput.current())
      return { ready: false, source: latestSource.current, issue: '程序数据尚未应用，已保留输入。' }
    if (timelineInput.current) {
      const flushed = await timelineInput.current()
      if (!flushed.ok) return { ready: false, source: latestSource.current, issue: flushed.issue }
      if (flushed.source !== undefined) {
        latestSource.current = flushed.source
        latestCommittedSource.current = flushed.source
      }
    }
    for (;;) {
      if (composing.current) return { ready: false, source: latestSource.current, issue: '请先完成当前文字输入。' }
      const current = pendingSource(), drafts = textDrafts.read(), revision = latestRevision.current
      if (!current.ready) return current
      const sourceChangeHints: Array<{ from: number; to: number; inserted: number }> = []
      const prepared = await recovery.prepare(current.source, sourceChangeHints, latestCommittedSource.current)
      const owner = inputOwner.current
      if (owner.documentId !== captured.documentId || owner.epoch !== captured.epoch || owner.drafts !== captured.drafts)
        return { ready: false, source: latestSource.current, issue: '编辑位置已切换，原文字稿已保留。请在对应文档继续。' }
      if (!prepared.ready) return prepared
      const latest = pendingSource(), nextDrafts = textDrafts.read()
      // The recovery ACK does not freeze an editable view. Re-prepare its latest
      // raw input rather than returning a captured source over newer typing.
      if (current.source !== latest.source || revision !== latestRevision.current || drafts.length !== nextDrafts.length
        || drafts.some((draft, index) => draft.id !== nextDrafts[index]?.id || draft.value !== nextDrafts[index]?.value)) continue
      if (composing.current || !latest.ready) return { ready: false, source: latest.source, issue: '请先完成当前文字输入。' }
      return sourceChangeHints.length ? { ...prepared, sourceChangeHints } : prepared
    }
  }
  useImperativeHandle(ref, () => ({ prepare, flush: () => {
    if (composing.current) return { ready: false, source }
    const current = pendingSource()
    if (!current.ready) return current
    const sourceChangeHints: Array<{ from: number; to: number; inserted: number }> = []
    const prepared = textDrafts.prepare(current.source, sourceChangeHints)
    return prepared.ready && sourceChangeHints.length ? { ...prepared, sourceChangeHints } : prepared
  }, saveScripts: async () => {
    const pending = pendingScripts()
    if (!pending.length) return true
    setViewIssue(null)
    try {
      for (const script of pending) {
        if ((await currentScript(previewLease, script)).dirty) {
          const saved = await (documents ?? window.desktopAPI.documents!).save(script.documentId)
          if (saved.dirty) throw new Error(script.name + ' 仍有未保存的修改。')
        }
        if (modules.get(script.documentId) === script) {
          modules.delete(script.documentId)
          modulesChanged()
        }
      }
      return true
    } catch (error) { setViewIssue(error instanceof Error ? error.message : String(error)); return false }
  }, clearSelection: () => { sourceEditor.current?.clearSelection(); window.getSelection()?.removeAllRanges(); selectTarget(null) },
    revealRange: range => {
      if (range.revision !== committed.revision || source !== committedSource) return false
      selectTarget({ revision: range.revision, source: { kind: 'text', from: range.from, to: range.to } })
      setMode('source')
      sourceEditor.current?.revealRange(range)
      return true
    } }), [source, textDrafts, recovery, committed.revision, onTargetSource, previewLease, documents, pendingScripts, modules])

  const binding = committed.binding
  const documentId = committed.documentId
  const epoch = committed.epoch
  const revision = committed.revision
  const bindingVersion = htmlPreviewBindingVersion(binding)
  const filename = binding.kind === 'file' ? binding.path : binding.suggestedName
  const lease = previewLease?.documentId === documentId && previewLease.epoch === epoch
    && (previewLease.bindingVersion === bindingVersion || previewLease.bindingVersion === 0 && binding.kind === 'file')
    ? previewLease : null
  const deferredReload = useRef<string | null>(null)
  const serviceChanged = useCallback((development: HtmlDevelopmentStatus) => {
    if (!lease) return
    setLease(current => current?.leaseId === lease.leaseId ? { ...current, development } : current)
    if (!lease.development && !development.running) return
    // An unexpected exit can arrive during IME composition. Keep the live editor until its final input.
    if (composing.current) deferredReload.current = lease.leaseId
    else reloadPreview.current?.()
  }, [lease])
  const service = useHtmlDevelopmentService(lease, tabId, active, composing, serviceChanged, committedSource, revision, documents)
  // The tab owns the live frame across first save. Main replaces obsolete loads on open.
  const openedLease = useRef<HtmlPreviewLease | null>(null)
  const liveDraft = useRef<{ loadId: string; revision: number } | null>(null)
  useEffect(() => () => {
    const opened = openedLease.current
    const files = window.desktopAPI?.workspaceFiles
    openedLease.current = null
    if (opened && files) leaseQueue.current = leaseQueue.current.then(async () => {
      await files({ type: 'html-preview.release', leaseId: opened.leaseId, tabId }).catch(() => {})
    })
  }, [documentId, epoch, tabId])
  const viewPosition = useMemo(() => ({ current: { index: 0, scroll: 0 } }), [documentId, epoch])
  const [insertedFigure, setInsertedFigure] = useState<{ revision: number; from: number }>()
  useEffect(() => {
    const files = window.desktopAPI?.workspaceFiles
    if (!files) { setLease(null); setPreviewError('HTML 预览服务尚未就绪，可切换到源码继续编辑。'); return }
    let live = true
    let opening = false
    let requestedRevision: number | null = null
    setPreviewError(null)
    // A source reload creates a real new lease through the same owner. Keep the
    // mounted pane and its view/drafts while Main replaces only this tab's lease.
    const open = () => {
      if (!live) return
      setPreviewError(null)
      requestedRevision = latestRevision.current
      if (opening) return
      opening = true
      leaseQueue.current = leaseQueue.current.catch(() => {}).then(async () => {
        while (live && requestedRevision !== null) {
          const openingRevision = requestedRevision
          requestedRevision = null
          try {
            const draft = bindingVersion && openedLease.current?.bindingVersion === 0 ? liveDraft.current : null
            const value = await files({ type: 'html-preview.open', documentId, epoch, expectedBindingVersion: bindingVersion, tabId,
              ...(draft && { liveDraft: draft }) })
            if (live) {
              openedLease.current = value
              setPreviewError(null)
              setLease(value)
              if (requestedRevision !== null && requestedRevision <= value.revision) requestedRevision = null
            } else await files({ type: 'html-preview.release', leaseId: value.leaseId, tabId })
          } catch (reason) {
            // Source edits can overtake resource collection. Report a failure
            // only for the current request, never for a superseded revision.
            if (!live) return
            if (latestRevision.current > openingRevision) requestedRevision = latestRevision.current
            else if (requestedRevision === null) setPreviewError(reason instanceof Error ? reason.message : String(reason))
          }
        }
      }).finally(() => { opening = false; if (live && requestedRevision !== null) open() })
    }
    reloadPreview.current = open
    open()
    return () => {
      live = false
      requestedRevision = null
      if (reloadPreview.current === open) reloadPreview.current = null
    }
  }, [filename, documentId, epoch, bindingVersion, tabId, retry])

  const showPreview = () => {
    if (mode === 'source') {
      const draft = sourceEditor.current?.flush()
      if (composing.current || draft?.ready === false) { setViewIssue('请先完成当前输入，再切换预览。'); return }
      if (draft && draft.source !== source) onDraft(draft.source)
    }
    setViewIssue(null)
    setMode('preview')
  }
  const [changingBar, setChangingBar] = useState(false)
  const playback = useMemo(() => hasAnimationControls(committedSource, analysis.scan.tokens), [committedSource, analysis])
  const offerPlayback = useMemo(() => playback || hasAnimationStyles(committedSource, analysis.scan.tokens),
    [committedSource, analysis, playback])
  async function togglePlayback() {
    if (changingBar) return
    setChangingBar(true)
    setViewIssue(null)
    try { await commitHtmlSource(committed, setAnimationControls(committedSource, !playback), documents) }
    catch (error) { setViewIssue(error instanceof Error ? error.message : String(error)) }
    finally { setChangingBar(false) }
  }
  const portable = useHtmlPortableExport(committed)
  const [videoOpen, setVideoOpen] = useState(false)
  const [selectedModel, setSelectedModel] = useState('')
  const models = (lease?.development?.running ? service?.models : lease?.localModels) ?? []
  const model = models.find(item => item.path === selectedModel) ?? models[0]
  async function openModel() {
    if (!onOpenModel || !model) return
    setViewIssue(null)
    try { await onOpenModel(model.path) }
    catch (error) { setViewIssue(error instanceof Error ? error.message : '无法打开引用的模型。') }
  }
  const viewControls = <>
    <div className="html-document-editor__views" role="group" aria-label="HTML 视图">
      <button type="button" aria-pressed={mode === 'preview'} onClick={showPreview}>预览</button>
      <button type="button" aria-pressed={mode === 'source'} onClick={() => { setViewIssue(null); setMode('source') }}>源码</button>
    </div>
    {documentActions}
    {service?.button}
    {onOpenModel && model && <>
      {models.length > 1 && <select aria-label="网页引用的模型" style={{ maxWidth: '14em' }}
        value={model.path} onChange={event => setSelectedModel(event.target.value)}>
        {models.map(item => <option key={item.path} value={item.path}>{item.name}</option>)}
      </select>}
      <button type="button" onClick={() => void openModel()}
        title={`打开 ${model.name}。保存模型后，可在“更多”中重新加载预览。`}>编辑模型</button>
    </>}
    <div className="html-document-editor__utilities">
      <div className="html-document-editor__insert" role="group" aria-label="网页工具">
        <HtmlTableChart key={epoch} committed={committed} analysis={analysis} documents={documents}
          onInserted={mode === 'preview' ? setInsertedFigure : undefined} />
        {offerPlayback && <button type="button" disabled={changingBar} onClick={() => void togglePlayback()}
            aria-label={playback ? '移除播放条' : '添加播放条'}
            title={playback ? '移除播放条，保留网页原有动画' : '添加播放条，控制开场 CSS 动画的暂停、拖看与倒放。只有循环动画时可拖看完整一轮。'}>
          <ListVideo size={16} /><span>{playback ? '移除播放条' : '添加播放条'}</span>
        </button>}
      </div>
      <div className="html-document-editor__export" role="group" aria-label="网页导出">
        {portable.button}
        <VideoExportButton html onClick={() => setVideoOpen(true)} />
      </div>
    </div>
  </>
  return <div className="html-document-editor" onCompositionStartCapture={() => { composing.current = true }}
    onCompositionEndCapture={() => {
      composing.current = false; setViewIssue(null)
      if (deferredReload.current === lease?.leaseId) reloadPreview.current?.()
      deferredReload.current = null
    }}>
    {(mode === 'source' || !lease) && <div role="toolbar" aria-label="HTML 文档工具" className="document-toolbar html-document-editor__toolbar">{viewControls}</div>}
    {portable.notice}
    {videoOpen && <VideoExportDialog snapshot={committed} onClose={() => setVideoOpen(false)} />}
    <DismissibleError message={viewIssue} onDismiss={() => setViewIssue(null)} />
    <DismissibleError className="html-preview-pane__notice" message={service?.issue} />
    <DismissibleError message={recoveryIssue}><button type="button" onClick={() => { void recovery.persist().catch(() => {}) }}>重试保全原稿</button></DismissibleError>
    {otherDrafts.length > 0 && <details open={otherDrafts.some(draft => Boolean(draft.issue))} style={{ flex: '0 0 auto', maxHeight: '35%', overflow: 'auto' }}>
      <summary>{otherDrafts.length} 处文字稿尚未应用；当前内容可继续编辑{otherDrafts.some(draft => Boolean(draft.issue)) ? '，原稿单独保留' : '，保存时可合并的输入一并应用'}</summary>
      {otherDrafts.map(draft => <label key={draft.id} style={{ display: 'block', padding: 8 }}>
        原文：{draft.original}
        <textarea aria-label={`保留的 HTML 文字草稿：${draft.original}`} value={draft.value}
          onChange={event => textDrafts.changeRetained(draft.id, event.target.value)} style={{ display: 'block', width: '100%' }} />
        {draft.issue && <p role="alert">{draft.issue}</p>}
        <button type="button" onClick={() => textDrafts.discard(draft.id)}>放弃这份草稿</button>
      </label>)}
    </details>}
    <div className="html-document-editor__preview" hidden={mode !== 'preview'}>
      {lease ? <HtmlPreviewPane onOpenDocument={onOpenDocument} lease={lease} liveDraft={liveDraft} committed={committed} analysis={analysis} tabId={tabId} textDrafts={textDrafts} active={active && mode === 'preview'} viewPosition={viewPosition}
        documents={documents} target={target} insertedFigure={insertedFigure} onTargetChange={mode === 'preview' ? selectTarget : undefined}
        onInlineDraftChange={setInlineDraftId} onInlineHistoryChange={onInlineHistoryChange} programInput={programInput} timelineInput={timelineInput}
        sourceOpen={active && mode === 'source'}
        onModuleEdit={edited => { modules.set(edited.documentId, edited); modulesChanged() }}
        onScriptUpdate={updateScript}
        onRevealSource={address => { selectTarget({ revision, source: address }); setViewIssue(null); setMode('source') }}
        onUndo={onUndo} onRedo={onRedo} onSave={onSave} toolbarLeading={viewControls}
        pendingSourceDraft={source !== committedSource} onReloadRequest={() => reloadPreview.current?.()}
        preserveTextDrafts={async () => { try { await recovery.persist(); return true } catch { return false } }}
        reloadIssue={previewError} entryUpdate={service?.entryUpdate} />
        : previewError ? <div className="html-preview-pane__notice">
          <DismissibleError message={previewError} />
          <button type="button" onClick={() => setRetry(value => value + 1)}>重试预览</button>
        </div> : <p role="status">正在准备 HTML 预览…</p>}
    </div>
    {mode === 'source' && <div className="html-document-editor__source">
      {target?.authorKey && !sourceAddress && <p role="status">当前作者字段在这版源码中没有唯一的静态位置；可继续修改实现源码。</p>}
      <PlainTextDocumentEditor snapshot={committed} documentEpoch={committed.epoch} documentId={committed.documentId} active={active} ref={sourceEditor} source={source} revision={revision} onDraft={onDraft} onUndo={onUndo} onRedo={onRedo}
        placeholder="输入文字或粘贴 HTML，点「预览」查看网页。"
        focusOnMount={!sourceAddress} onSelectionRange={selectSourceRange} />
    </div>}
  </div>
})
