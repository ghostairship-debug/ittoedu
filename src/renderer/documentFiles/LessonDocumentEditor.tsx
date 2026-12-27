import { DismissibleError } from '../ui/DismissibleError'
import type { InlineTextHistory } from '../ui/CanvasPlainTextEditor'
import { documentSaveLabel, draftSaveFailure } from '../lessonWorkspace/view/WorkspaceDocumentStatus'
import { editorShortcut } from '../../shared/editorShortcuts'
import { captureMarkdownSelection, capturePlainTextSelection, usePinnedSelection, workbenchSelection } from '../workbench/SelectionContextController'
import { ElementCardIndicator, documentCardNavigation } from '../workbench/elementCards/ElementCardIndicator'
import { TextAiButton, textCardLabel } from '../workbench/elementCards/ElementTextCards'
import { prepareDocumentTextEdit, requestDocumentSelection } from '../document/documentSelectionCommands'
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { SharedDocumentEditor, type SharedDocumentEditorHandle } from '../document/SharedDocumentEditor'
import type { ContextualEditTarget, DocumentContextSelection } from '../../shared/document/ports'
import { parseDocumentMarkdown, type MarkdownDocument, type MarkdownParseResult } from '../../shared/document/markdown'
import { documentRefLabel, type DocumentFileRef } from '../../shared/document/ports'
import { DocumentFileSession, type RecoverableDocumentFilePort } from './documentFileSession'
import { PlainTextDocumentEditor, type PlainTextDocumentEditorHandle } from './PlainTextDocumentEditor'
import { HtmlDocumentEditor, type HtmlDocumentEditorHandle } from './html/HtmlDocumentEditor'
import { type DocumentConflictHunk } from './documentSourceMerge'
import './documentFileEditor.css'
import { fileClipboardResourcePort, readFileClipboardContext, selectedFileClipboardContext, type FileClipboardContext } from './fileDocumentClipboard'
import type { FilePreparedDocumentResources } from '../document/fileDocumentResources'
import { walkDocument, type DocumentBlock } from '../../shared/document/content'
import { resolveFileDocumentImage } from '../../shared/document/fileImageReference'
import { cancelEditPreview, useEditPreviews } from '../workbench/EditPreviewProjection'
import { mapMarkdownRange } from '../../core/tools/ToolTargets'
import { Redo2, Save, SaveAll, Undo2 } from 'lucide-react'
import { FitRow } from '../ui/FitRow'
import './documentCanvas.css'
import { documentResourceReferences } from '../../shared/document/resources'
import { buildNativeChartSvg } from '../../shared/nativeChartSvg'

export interface LessonDocumentEditorHandle {
  session: DocumentFileSession
  getContextualEditTarget(): ContextualEditTarget | null
  flush(action?: 'shortcut'): Promise<boolean>
  saveAs(onNeedsAttention?: () => void): Promise<boolean>
  close(): Promise<boolean>
  preserveDraft(mode?: 'save' | 'preserve'): Promise<boolean>
  preserveAndClose(): Promise<boolean>
}
export interface LessonDocumentEditorProps {
  documentRef: DocumentFileRef
  documentId?: string
  sessionKey?: string
  active?: boolean
  port: RecoverableDocumentFilePort
  onDirtyChange?(dirty: boolean): void
  onClosed?(): void
  onOpenDocument?(path: string): Promise<void>
  onOpenModel?(path: string): Promise<void>
  onSelectionChange?(target: ContextualEditTarget | null): void
  onContextualCommand?(instruction: string, target: ContextualEditTarget): void
  onContextualDismiss?(target: ContextualEditTarget | null): void
}
const empty: MarkdownDocument = { content: { blocks: [] }, resources: { assets: [], components: [] } }
const lightFormatKey = (filename: string) => `workbench.textFormatting:${filename.replace(/\\/g, '/').toLowerCase()}`
function prefersLightFormat(filename: string) {
  try { return window.localStorage.getItem(lightFormatKey(filename)) === 'true' } catch { return false }
}
function rememberLightFormat(filename: string, enabled: boolean) {
  try {
    if (enabled) window.localStorage.setItem(lightFormatKey(filename), 'true')
    else window.localStorage.removeItem(lightFormatKey(filename))
  } catch { /* The current view remains usable. */ }
}
type PreparedFileInput = { ready: boolean; source: string; issue?: string; sourceChangeHints?: Array<{ from: number; to: number; inserted: number }> }
function ConflictHunk({ hunk, index, session }: { hunk: DocumentConflictHunk; index: number; session: DocumentFileSession }) {
  const state = session.getSnapshot()
  const draft = state.conflictDrafts[hunk.id]
  const merged = draft ?? hunk.local
  const sessionConflict = state.conflictOrigin === 'session'
  const localLabel = sessionConflict ? '本次输入' : '当前稿', remoteLabel = sessionConflict ? '当前稿' : state.conflictOrigin === 'earlier-disk' ? '先前磁盘稿' : '磁盘稿'
  const card = useRef<HTMLFieldSetElement>(null)
  function resolve(choice: 'local' | 'remote', text?: string) {
    const next = [card.current?.nextElementSibling, card.current?.previousElementSibling]
      .find(node => node instanceof HTMLFieldSetElement)
    const editor = card.current?.closest('section')
    void session.resolveConflictHunk(hunk.id, choice, text).then(() => {
      const result = session.getSnapshot()
      if (next || result.conflict || result.error || !editor?.isConnected || document.activeElement !== document.body) return
      editor.querySelector<HTMLElement>('.lesson-document-editor__text-body [contenteditable=true], .lesson-document-editor__markdown-body .ProseMirror[contenteditable=true]')?.focus({ preventScroll: true })
    })
    if (next instanceof HTMLFieldSetElement) {
      next.focus({ preventScroll: true })
      requestAnimationFrame(() => {
        if (document.activeElement !== next) return
        if (next.parentElement && !next.previousElementSibling?.matches('fieldset')) next.parentElement.scrollTop = 0
        else next.scrollIntoView({ block: 'nearest' })
      })
    }
  }
  // Neighbouring lines in the original context may themselves have been edited.
  const before = hunk.contextBefore.split(/\r?\n/).at(-1)
  const after = hunk.contextAfter.split(/\r?\n/)[0]
  function alternative(choice: 'local' | 'remote', action: string) {
    return <div>
      <pre>{before}<mark>{hunk[choice] || '（删除）'}</mark>{after}</pre>
      <button type="button" onClick={() => resolve(choice)}>{action}</button>
    </div>
  }
  return <fieldset className="document-conflict-hunk" ref={card} tabIndex={-1} aria-label={`冲突 ${index + 1}`} disabled={hunk.resolution !== null}>
    <legend>冲突 {index + 1}{hunk.label && ` · ${hunk.label}`}{index === 0 && <span>{hunk.resolution !== null ? '正在核对磁盘文件…' : '其余不冲突的修改已保留'}</span>}</legend>
    {!before?.trim() && !after?.trim() && !hunk.label && <small className="document-conflict-position">
      原文位置　{hunk.contextBefore}<strong>{hunk.base || '（插入）'}</strong>{hunk.contextAfter}
    </small>}
    <div className="document-conflict-alternatives">
      {alternative('local', `此处保留${localLabel}`)}
      {alternative('remote', `此处采用${remoteLabel}`)}
    </div>
    <details onToggle={event => {
      const panel = event.currentTarget
      if (!panel.open || !panel.matches(':focus-within')) return
      panel.querySelector('textarea')?.focus({ preventScroll: true })
      panel.scrollIntoView({ block: 'nearest' })
    }}>
      <summary>手动合并这一处{draft !== undefined && <span>有未应用的输入</span>}</summary>
      <label>合并内容<span aria-hidden="true">只替换标出的部分</span>
        <textarea aria-label="合并内容" value={merged} onChange={event => session.setConflictDraft(hunk.id, event.target.value)} />
      </label>
      <button type="button" onClick={() => resolve('local', merged)}>应用这一处合并</button>
    </details>
  </fieldset>
}

// Native scroll anchoring follows a visible page during a resize, but not a
// hidden tab. Remember its middle block only for the duration of that switch.
function useMarkdownReadingPosition(active: boolean) {
  const viewport = useRef<HTMLDivElement>(null)
  const reading = useRef<{ block: Element; offset: number; width: number; top: number } | null>(null)
  useLayoutEffect(() => {
    if (!active) return
    const pane = viewport.current, saved = reading.current
    reading.current = null
    // Restore synchronously. A new selection, navigation or document takes priority.
    if (pane && saved && pane.contains(saved.block) && pane.clientWidth !== saved.width &&
      pane.scrollTop === saved.top && !pane.matches(':focus-within')) {
      pane.scrollTop += saved.block.getBoundingClientRect().top - pane.getBoundingClientRect().top - saved.offset
    }
    return () => {
      const pane = viewport.current
      if (!pane?.scrollTop) return
      const blocks = pane.querySelector('.ProseMirror')?.children
      if (!blocks?.length) return
      const bounds = pane.getBoundingClientRect(), middle = bounds.top + bounds.height / 2
      let first = 0, last = blocks.length - 1
      while (first < last) {
        const mid = Math.floor((first + last) / 2)
        if (blocks[mid].getBoundingClientRect().bottom < middle) first = mid + 1
        else last = mid
      }
      const block = blocks[first]
      reading.current = { block, offset: block.getBoundingClientRect().top - bounds.top, width: pane.clientWidth, top: pane.scrollTop }
    }
  }, [active])
  return viewport
}

export const LessonDocumentEditor = forwardRef<LessonDocumentEditorHandle, LessonDocumentEditorProps>(function LessonDocumentEditor({ documentRef, documentId, sessionKey, active = true, port, onDirtyChange, onClosed, onOpenDocument, onOpenModel, onSelectionChange, onContextualCommand, onContextualDismiss }, ref) {
  const identity = sessionKey ?? JSON.stringify(documentRef)
  const session = useMemo(() => new DocumentFileSession(documentRef, port, documentId), [identity, port])
  const lifetime = useMemo(() => ({ leases: 0, opened: false }), [session])
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot)
  const markdownViewport = useMarkdownReadingPosition(active)
  const editor = useRef<SharedDocumentEditorHandle>(null)
  const textEditor = useRef<PlainTextDocumentEditorHandle>(null)
  const htmlEditor = useRef<HtmlDocumentEditorHandle>(null)
  const htmlTabId = useMemo(() => sessionKey ?? crypto.randomUUID(), [sessionKey])
  const [error, setError] = useState<string | null>(null)
  const [htmlPendingDraft, setHtmlPendingDraft] = useState(false)
  const [inlineHistory, setInlineHistory] = useState<InlineTextHistory | null>(null)
  const [pendingScripts, setPendingScripts] = useState<string[]>([])
  const draftError = useRef<string | null>(null)
  const pinned = usePinnedSelection(session.documentId)
  useEffect(() => {
    if (!session.documentId) return
    return workbenchSelection.registerSelectionClearer(session.documentId, targets => {
      editor.current?.clearSelection(targets); textEditor.current?.clearSelection(); htmlEditor.current?.clearSelection()
    })
  }, [session.documentId])
  useEffect(() => {
    const documentId = session.documentId
    if (!documentId) return
    const flushInput = async (refresh: boolean) => {
      const current = await activeDraft()
      if (current && !current.ready) throw new Error('请先完成当前输入。')
      if (!await (refresh ? session.drain() : session.preserveDraft('save'))) throw new Error('正文输入尚未确认。')
      const committed = session.committedDocument
      if (!committed || current && ((committed.model.kind !== 'markdown' && committed.model.kind !== 'text') || committed.model.source !== current.source)) throw new Error('正文输入尚未确认。')
      return committed
    }
    const unregister = workbenchSelection.register(documentId, () => flushInput(true), async () => {
      if (!session.getSnapshot().closeSuspended) await flushInput(false)
    })
    const ownerId = crypto.randomUUID()
    const registration = port.documents?.setInputOwner?.(documentId, ownerId, true)
    void registration?.catch(reason => setError(reason instanceof Error ? reason.message : '文档输入同步未能连接'))
    return () => {
      unregister()
      void port.documents?.setInputOwner?.(documentId, ownerId, false).catch(() => undefined)
    }
  }, [port.documents, session, session.documentId])
  const committed = session.committedDocument
  const generations = useEditPreviews(session.documentId, committed?.revision)
  const editPreviews = useMemo(() => generations.flatMap(generation => {
    if (generation.target.kind !== 'markdown-range' && generation.target.kind !== 'text-selection' || committed?.model.kind !== 'markdown' || generation.epoch !== committed.epoch
      || generation.status === 'active' && generation.revision !== committed.revision) return []
    try {
      const committedSource = committed.model.source
      const target = generation.target.kind === 'markdown-range' ? mapMarkdownRange(committedSource, state.source, generation.target)
        : { ...generation.target, fragments: generation.target.fragments.map(fragment => {
          if (fragment.target.kind !== 'markdown-range') throw new Error('当前文件选区已改变。')
          return { ...fragment, target: mapMarkdownRange(committedSource, state.source, fragment.target) }
        }) }
      return [{ editId: generation.editId, sequence: generation.sequence, target, value: generation.value, cancel: () => { void cancelEditPreview(generation).catch(reason => setError((reason as Error).message)) } }]
    } catch { return [] }
  }), [generations, committed?.epoch, committed?.revision, committed?.model.kind, committed?.model.kind === 'markdown' ? committed.model.source : undefined, state.source])
  const lastProjection = useMemo<{ current?: Extract<MarkdownParseResult, { status: 'valid' }> }>(() => ({}), [session])
  const [clipboard, setClipboard] = useState<FileClipboardContext | null>(null)
  const resourceContext = useRef<{ context: FileClipboardContext; versions: Map<string, string>; mappings: Map<string, string> } | null>(null)
  const operationGroup = useRef<string | undefined>(undefined)
  const draftTicket = useRef(0)
  const currentRef = session.ref
  const resolveImage = (href: string) => resolveFileDocumentImage(href)
  const isText = committed?.model.kind === 'text' && !committed.model.resources?.glx
  const isHtml = isText && /\.html?$/i.test(committed.binding.kind === 'file' ? committed.binding.path : committed.binding.suggestedName)
  const textPath = committed?.binding.kind === 'file' ? committed.binding.path : undefined
  const isTxt = isText && /\.txt$/i.test(textPath ?? (committed.binding.kind === 'untitled' ? committed.binding.suggestedName : ''))
  const [lightFormatChoice, setLightFormatChoice] = useState<{ session: DocumentFileSession; enabled: boolean }>()
  const [switchingView, setSwitchingView] = useState(false)
  const [copyingMarkdown, setCopyingMarkdown] = useState(false)
  const lightFormat = Boolean(isTxt && (lightFormatChoice?.session === session ? lightFormatChoice.enabled : textPath && prefersLightFormat(textPath)))
  const captureSelection = lightFormat ? capturePlainTextSelection : captureMarkdownSelection
  const isMarkdown = committed?.model.kind === 'markdown' || lightFormat
  const focusNewDocument = active && committed?.binding.kind === 'untitled' && committed.revision === 0 && state.source === ''
  useEffect(() => {
    if (isTxt && textPath && lightFormatChoice?.session === session) rememberLightFormat(textPath, lightFormatChoice.enabled)
  }, [isTxt, textPath, lightFormatChoice, session])
  const [markdownToolbar, setMarkdownToolbar] = useState<HTMLDivElement | null>(null)
  const parsedSource = useMemo(() => {
    if (!isMarkdown) return null
    if (lastProjection.current?.source === state.source) return lastProjection.current
    const parsed = parseDocumentMarkdown(state.source, { createId: () => crypto.randomUUID(), target: 'file', recoverUnsupportedBlocks: true, resolveImage, previous: lastProjection.current })
    if (parsed.status === 'valid') lastProjection.current = parsed
    return parsed
  }, [state.source, currentRef, isMarkdown])
  const document = parsedSource?.status === 'valid' ? parsedSource.document : lastProjection.current?.document ?? empty
  useEffect(() => {
    lifetime.leases++
    if (!lifetime.opened) {
      lifetime.opened = true
      void session.open().catch(reason => { if (lifetime.leases) setError((reason as Error).message) })
    }
    // StrictMode immediately replays setup. Retain the live session for that replay;
    // a real unmount or identity change releases this specific session permanently.
    return () => { lifetime.leases--; queueMicrotask(() => { if (!lifetime.leases) session.dispose() }) }
  }, [session, lifetime])
  useEffect(() => { session.setActive(active) }, [session, active])
  useEffect(() => { onDirtyChange?.(state.dirty || htmlPendingDraft || pendingScripts.length > 0) }, [state.dirty, htmlPendingDraft, pendingScripts.length, onDirtyChange])

  const references = documentResourceReferences(document.content.blocks)
  const usedResources = { assets: document.resources.assets.filter(resource => references.assets.includes(resource.assetId)),
    components: document.resources.components.filter(resource => references.components.some(ref => ref.packageId === resource.packageId && ref.version === resource.version)) }
  const resourceKey = JSON.stringify(usedResources)
  const paths = new Set([...usedResources.assets, ...usedResources.components].flatMap(resource => resource.source.kind === 'relative' ? [resource.source.path] : []))
  const attachmentKey = JSON.stringify(state.disk?.version.attachments.filter(attachment => paths.has(attachment.relativePath)))
  const mediaKinds: [string | null | undefined, string][] = []
  walkDocument(document.content.blocks, block => { if (block.type === 'media') mediaKinds.push([block.assetId, block.mediaKind]) })
  const mediaKindKey = JSON.stringify(mediaKinds)
  useEffect(() => {
    if (isText) { resourceContext.current = null; setClipboard(null); return }
    let live = true
    const previous = resourceContext.current, versions = new Map(state.disk?.version.attachments.map(attachment => [attachment.relativePath, attachment.contentVersion]))
    const mappings = new Map([...usedResources.assets, ...usedResources.components].flatMap(resource => resource.source.kind === 'relative' ? [[resource.source.path, JSON.stringify(resource)] as const] : []))
    void readFileClipboardContext(usedResources, relativePath => session.readResource(relativePath), { blocks: document.content.blocks, previous: previous?.context,
      unchanged: path => Boolean(previous && previous.versions.get(path) === versions.get(path) && previous.mappings.get(path) === mappings.get(path)),
      onError: reason => { if (live) setError(reason.message) },
    }).then(context => { if (live) { resourceContext.current = { context, versions, mappings }; setClipboard(context) } }).catch(reason => { if (live) setError((reason as Error).message) })
    return () => { live = false }
  }, [session, resourceKey, attachmentKey, mediaKindKey, isText])
  async function activeDraft(): Promise<PreparedFileInput | undefined> {
    for (;;) {
      const ticket = draftTicket.current, current = session.committedDocument
      const name = current?.binding.kind === 'file' ? current.binding.path : current?.binding.suggestedName
      const draft: PreparedFileInput | undefined = editor.current ? await editor.current.drainSource()
        : current?.model.kind === 'text' ? (/\.html?$/i.test(name ?? '') ? await htmlEditor.current?.prepare() : textEditor.current?.flush()) : undefined
      if (ticket !== draftTicket.current) continue
      const detail = draft && 'issue' in draft && typeof draft.issue === 'string' ? draft.issue : undefined
      const message = detail ?? '正文输入尚未确认，请完成输入后重试。'
      if (draft && !draft.ready) { draftError.current = message; setError(message) }
      else {
        const previousDraftError = draftError.current; draftError.current = null
        setError(previous => previous === previousDraftError ? null : previous)
        // Confirm and submit the same observed input in this continuation. A
        // second await in the caller must not replay it over later source input.
        if (draft) session.edit(draft.source, operationGroup.current, draft.sourceChangeHints)
      }
      return draft
    }
  }
  async function flush(includeScripts = false) {
    const current = await activeDraft()
    if (current && !current.ready) return false
    if (includeScripts && htmlEditor.current && !await htmlEditor.current.saveScripts()) return false
    return session.flush()
  }
  async function saveAs(onNeedsAttention?: () => void) {
    const current = await activeDraft()
    if (current && !current.ready) return false
    // Cancelling a retry preserves the previous error and its retry action.
    const before = session.getSnapshot().saveAsFailure
    const saved = await session.saveAs()
    const failure = session.getSnapshot().saveAsFailure
    if (!saved && failure && failure !== before) onNeedsAttention?.()
    const binding = session.committedDocument?.binding
    if (saved && isTxt && binding?.kind === 'file') {
      rememberLightFormat(binding.path, lightFormat)
      setLightFormatChoice({ session, enabled: lightFormat })
    }
    return saved
  }
  async function switchTextView() {
    setSwitchingView(true)
    try {
      const draft = await activeDraft()
      if (draft?.ready === false || !await session.drain()) return
      if (session.documentId) workbenchSelection.setManual(session.documentId, null)
      lastProjection.current = undefined
      setLightFormatChoice({ session, enabled: !lightFormat })
    } finally { setSwitchingView(false) }
  }
  async function saveMarkdownCopy() {
    const documents = port.documents
    if (!documents || !onOpenDocument || copyingMarkdown) return
    setCopyingMarkdown(true)
    let copyId: string | undefined
    try {
      const current = await activeDraft()
      if (current?.ready === false || !await session.drain()) return
      const name = documentRefLabel(session.ref).split(/[\\/]/).at(-1)!.replace(/\.txt$/i, '.md')
      const copy = await documents.create({ kind: 'markdown', source: session.getSnapshot().source, resources: { assets: {}, components: {} } }, name)
      copyId = copy.documentId
      const saved = await documents.saveWithDialog(copyId)
      if (saved?.binding.kind === 'file') {
        await onOpenDocument(saved.binding.path)
        copyId = undefined
      }
    } catch (reason) { setError((reason as Error).message) }
    finally {
      if (copyId) await documents.close(copyId, true).catch(reason => setError((reason as Error).message))
      setCopyingMarkdown(false)
    }
  }
  async function preserveDraft(mode?: 'save' | 'preserve') {
    const current = await activeDraft()
    if (current && !current.ready) return false
    return session.preserveDraft(mode)
  }
  async function preserveAndClose() {
    const current = await activeDraft()
    if (current && !current.ready) return false
    return session.preserveAndClose()
  }
  function bindTarget(selection: DocumentContextSelection | null): ContextualEditTarget | null {
    const snapshot = session.getSnapshot()
    if (!selection || typeof selection.source !== 'string' || selection.ranges === undefined || !snapshot.disk || snapshot.source !== selection.source) return null
    return { ...selection, source: selection.source, ranges: selection.ranges,
      ref: session.ref, baseVersion: snapshot.disk.version, epoch: session.epoch, scope: 'selection' }
  }
  function renderObject(block: DocumentBlock, container: HTMLElement) {
    if (block.type === 'chart') {
      container.innerHTML = buildNativeChartSvg(block.chart, Math.max(1, container.clientWidth || 640), block.height, block.id)
      return
    }
    const assetId = block.type === 'media' ? block.assetId : block.type === 'component' ? block.staticFallbackAssetId : null
    const asset = assetId ? clipboard?.assets[assetId] : null
    if (!asset) { container.textContent = '正在读取图示'; return }
    const url = URL.createObjectURL(new Blob([Uint8Array.from(asset.bytes)], { type: asset.meta.mimeType }))
    const kind = block.type === 'media' ? block.mediaKind : asset.meta.kind
    const element = kind === 'audio' ? window.document.createElement('audio') : kind === 'video' ? window.document.createElement('video') : window.document.createElement('img')
    element.src = url; element.style.maxWidth = '100%'; element.style.maxHeight = '440px'
    if (block.type === 'media') {
      container.dataset.mediaLayout = block.layout
      container.style.width = '100%'
      container.style.maxWidth = block.layout === 'content-width' ? '640px' : block.layout === 'wide' ? '960px' : 'none'
      container.style.marginInline = 'auto'
      element.style.width = '100%'
    }
    if (element instanceof HTMLImageElement) element.alt = block.type === 'media' ? block.altText ?? asset.meta.filename : '互动组件静态图示'
    else element.controls = true
    container.append(element)
    return () => URL.revokeObjectURL(url)
  }
  const retryCopy = state.saveAsFailure
  const primarySave = () => retryCopy ? saveAs() : flush()
  // A retry must disclose the same write scope as the toolbar, including linked scripts.
  const includeScripts = !retryCopy && pendingScripts.length > 0
  const saveFromButton = () => includeScripts ? flush(true) : primarySave()
  function keepWriting(event: React.MouseEvent<HTMLElement>) {
    if (event.button !== 0) return
    const control = event.currentTarget
    const focused = control.ownerDocument.activeElement
    if (focused?.matches('[contenteditable="true"], textarea') && control.closest('section')?.contains(focused))
      event.preventDefault()
  }
  function navigateHistory(action: 'undo' | 'redo') {
    if (inlineHistory) inlineHistory.navigate(action)
    else void session[action]()
  }
  const saveTitle = retryCopy ? '重新选择另存位置 · Ctrl+S' : includeScripts
    ? '先保存 ' + pendingScripts.join('、') + '，再保存当前网页' : '保存 · Ctrl+S'
  useImperativeHandle(ref, () => ({ session, getContextualEditTarget: () => bindTarget(editor.current?.getContextualEditTarget() ?? null),
    flush: action => action === 'shortcut' ? primarySave() : flush(), saveAs, preserveDraft, close: async () => {
    if (!port.documents?.setInputOwner) {
      const current = await activeDraft()
      if (current && !current.ready) return false
    }
    return session.close()
  }, preserveAndClose }))
  const status = state.conflict ? state.conflictOrigin === 'session' ? '本次输入待合并' : '存在文件冲突'
    : committed ? documentSaveLabel({ ...committed, dirty: state.dirty || htmlPendingDraft, saving: state.saving }) : '正在打开'
  const draftDetail = !state.conflict && committed && htmlPendingDraft ? '有未应用文字稿' : ''
  const scriptDetail = pendingScripts.length ? `${pendingScripts.length} 份脚本未存` : ''
  const saveStatus = scriptDetail ? '网页' + status : status
  const statusText = [saveStatus, draftDetail, scriptDetail].filter(Boolean).join(' · ')
  const documentActions = <>
    {active && committed && <ElementCardIndicator documentId={committed.documentId} navigation={documentCardNavigation(setError)} />}
    <span role="status" className="lesson-document-status" aria-label={statusText}
      title={pendingScripts.length ? statusText + '\n' + pendingScripts.join('、') : statusText}
      data-state={state.saving ? 'saving' : state.conflict || committed?.saveError ? 'error'
        : state.dirty || htmlPendingDraft || pendingScripts.length || committed?.binding.kind !== 'file' ? 'dirty' : 'saved'}>
      {saveStatus}
      {draftDetail && <span className="lesson-document-draft"><span> · </span>{draftDetail}</span>}
      {scriptDetail && <> · {scriptDetail}</>}
    </span>
    <span className="lesson-document-history" role="group" aria-label="编辑历史" onMouseDown={keepWriting}>
      <button type="button" aria-label="撤销" title="撤销 · Ctrl+Z" disabled={!(inlineHistory?.undo ?? committed?.undoDepth) || state.saving || state.composing || Boolean(state.conflict) || state.recovery} onClick={() => navigateHistory('undo')}><Undo2 size={16} aria-hidden="true" /></button>
      <button type="button" aria-label="重做" title="重做 · Ctrl+Y" disabled={!(inlineHistory?.redo ?? committed?.redoDepth) || state.saving || state.composing || Boolean(state.conflict) || state.recovery} onClick={() => navigateHistory('redo')}><Redo2 size={16} aria-hidden="true" /></button>
    </span>
    <span className="file-save-pair lesson-document-saves" onMouseDown={keepWriting}>
      <button type="button" disabled={state.saving || state.composing || Boolean(state.conflict) || state.recovery} title={saveTitle}
        onClick={() => { void saveFromButton() }}><Save size={15} aria-hidden="true" />{retryCopy ? '重试另存' : includeScripts ? '保存网页和脚本' : '保存'}</button>
      {(!retryCopy || state.conflict || state.recovery) && <button type="button" aria-label="另存为" title="另存为 · Ctrl+Shift+S"
        disabled={!committed || state.saving || state.composing || state.conflictHunks.length > 0} onClick={() => { void saveAs() }}>
        <SaveAll size={15} aria-hidden="true" /><span>另存为</span>
      </button>}
    </span>
    <label className="lesson-document-auto"><input type="checkbox" role="switch" checked={state.autoSave} disabled={state.saving || state.composing || Boolean(state.conflict) || state.recovery} onChange={event => session.setAutoSave(event.target.checked)} />自动保存</label>
    {committed?.undoHead?.actor === 'agent' && !htmlPendingDraft && !state.recovery && !state.conflict && <details className="lesson-document-more"><summary aria-label="文档更多操作">文件</summary>
      <div className="lesson-document-more__menu">
      <button type="button" onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); void session.undoLatestAgent() }}>撤销最近 AI 修改</button>
      </div>
    </details>}
  </>
  return <section className={isHtml ? 'lesson-document-editor--html' : isMarkdown ? 'lesson-document-editor--markdown' : 'lesson-document-editor--text'} aria-label={`教学文档 ${documentRefLabel(currentRef)}`} inert={state.closeSuspended || undefined} onCompositionStartCapture={() => session.setComposing(true)} onCompositionEndCapture={() => { queueMicrotask(() => session.setComposing(false)) }} onKeyDownCapture={event => {
    const shortcut = editorShortcut(event.nativeEvent)
    if (shortcut === 'save' || shortcut === 'save-as') { event.preventDefault(); event.stopPropagation(); void (shortcut === 'save-as' ? saveAs() : primarySave()) }
    if ((shortcut === 'undo' || shortcut === 'redo') && event.target instanceof Element &&
      event.target.closest('.lesson-document-history, .lesson-document-saves')) {
      event.preventDefault(); event.stopPropagation()
      if (!state.composing && !state.saving && !state.conflict && !state.recovery)
        void (shortcut === 'undo' ? session.undo() : session.redo())
    }
  }}>
    {!isHtml && <header className="lesson-document-editor__header">
      <FitRow className="document-toolbar lesson-document-editor__actions">
        {documentActions}
        {isTxt && <button type="button" aria-pressed={lightFormat} disabled={switchingView || state.composing || state.saving || state.conflictHunks.length > 0} onClick={() => { void switchTextView() }}>{lightFormat ? '查看纯文本' : '启用轻量格式'}</button>}
        {lightFormat && onOpenDocument && <button type="button" disabled={copyingMarkdown || state.composing || state.saving || state.conflictHunks.length > 0} onClick={() => { void saveMarkdownCopy() }}>另存为 Markdown</button>}
      </FitRow>
      {isMarkdown && <FitRow className="lesson-document-editor__format">
        <div ref={setMarkdownToolbar} className="lesson-document-editor__markdown-toolbar" inert={state.conflictHunks.length > 0} />
      </FitRow>}
    </header>}
    <DismissibleError className="document-save-notice" key={retryCopy?.attempt} message={error ?? (retryCopy && state.error === retryCopy.message
      ? draftSaveFailure(committed?.saveError ?? retryCopy.message, true) : committed?.saveError && state.error === committed.saveError
      ? draftSaveFailure(committed.saveError, false) : state.error)} onDismiss={() => setError(null)}>
      {committed && !state.conflict && !state.recovery && (state.dirty || committed.saveError || retryCopy) && <>
        <button type="button" className="document-save-notice__retry" disabled={state.saving || state.composing} title={saveTitle}
          onClick={() => { void saveFromButton() }}>{retryCopy ? '重试另存' : includeScripts ? `保存网页和 ${pendingScripts.length} 份脚本` : '重试保存'}</button>
        {!retryCopy && <button type="button" disabled={state.saving || state.composing} onClick={() => { void saveAs() }}>另存当前稿</button>}
      </>}
      {onClosed && <>
        <button type="button" onClick={() => { void preserveAndClose().then(closed => { if (closed) onClosed() }) }}>保留恢复稿后关闭</button>
        <button type="button" className="document-save-notice__discard" onClick={() => { void session.discardAndClose().then(closed => { if (closed) onClosed() }) }}>放弃未保存更改并关闭</button>
      </>}
      {!error && state.error && (state.error === committed?.saveError || state.error === retryCopy?.message) &&
        <details><summary>技术详情</summary>{state.error}</details>}
    </DismissibleError>
    {state.recovery && <aside role="alert">已找到未保存恢复稿，请比较后继续。{state.conflictHunks.length ? <span>请逐处处理下方冲突。</span> : <button type="button" onClick={() => { void session.resolveConflict('recovery') }}>保留恢复稿并保存</button>}</aside>}
    {state.retainedSourceConflicts.length > 0 && <aside aria-label="保留的手动合并恢复稿"><p>原冲突上下文尚未匹配，以下输入可复制到当前冲突处，原记录继续保留。</p>{state.retainedSourceConflicts.map((candidate, index) => <details key={index}><summary>手动合并候选 {index + 1}</summary><details><summary>原始源文</summary><pre>{candidate.source}</pre></details>{candidate.hunks.map((hunk, hunkIndex) => <label key={hunkIndex}>未应用输入<textarea readOnly value={hunk.text} /></label>)}</details>)}</aside>}
    {state.conflict && <aside role="alert" className={state.conflictHunks.length ? 'document-conflict' : undefined}>
      {state.conflictHunks.length ? <header>
        <strong>{state.conflictOrigin === 'earlier-disk' ? '磁盘文件再次变化' : state.conflictOrigin === 'session' ? '当前稿与本次输入在同一处有修改' : '磁盘稿与当前稿在同一处有修改'}</strong>
        <span>还剩 {state.conflictHunks.length} 处{state.conflictOrigin === 'earlier-disk' ? '，选完后会与最新文件核对' : state.conflictOrigin !== 'session' && '，选完后会保存到原文件'}</span>
      </header> : <p>{state.conflict === 'deleted' ? '磁盘文档已删除，当前稿已保留。' : state.conflictOrigin === 'session' ? '当前稿与本次输入在同一处有修改，原稿均已保留，请比较后选择。' : '磁盘稿与当前稿在同一处有修改，请比较后选择。'}</p>}
      {state.conflictHunks.map((hunk, index) => <ConflictHunk key={hunk.id} hunk={hunk} index={index} session={session} />)}
      {Object.entries(state.conflictDrafts).filter(([id]) => !state.conflictHunks.some(hunk => hunk.id === id)).map(([id, text]) => <details key={id} open><summary>已保留的手动合并输入</summary><label>未应用输入<textarea value={text} onChange={event => session.setConflictDraft(id, event.target.value)} /></label><p>原冲突边界已改变；可将这段输入复制到当前冲突处再应用。</p><button type="button" onClick={() => session.removeConflictDraft(id)}>移除此输入</button></details>)}
      {!state.conflictHunks.length && <>{state.conflict !== 'deleted' && <><details><summary>查看{state.conflictOrigin === 'session' ? '当前稿' : '磁盘稿'}</summary><pre>{state.conflict.source}</pre></details><button type="button" onClick={() => { void session.resolveConflict('disk') }}>采用{state.conflictOrigin === 'session' ? '当前稿' : '磁盘稿'}</button></>}
      <button type="button" disabled={state.saving || state.composing || state.conflictHunks.length > 0} onClick={() => { void (state.conflict === 'deleted' ? saveAs() : session.resolveConflict('local')) }}>{state.conflict === 'deleted' ? '另存当前稿' : '保留当前稿并保存'}</button></>}
    </aside>}
    {isHtml && committed && <div className="lesson-document-editor__html-body" inert={state.conflictHunks.length > 0}>
      <HtmlDocumentEditor ref={htmlEditor} active={active} tabId={htmlTabId} committed={committed} source={state.source} documents={port.documents} onOpenDocument={onOpenDocument} onOpenModel={onOpenModel} documentActions={documentActions} onPendingDraftChange={setHtmlPendingDraft} onInlineHistoryChange={setInlineHistory} onPendingScriptsChange={setPendingScripts} onDraft={source => { const ticket = ++draftTicket.current; queueMicrotask(() => { if (ticket === draftTicket.current) session.edit(source, operationGroup.current) }) }} onUndo={() => session.undo()} onRedo={() => session.redo()} onSave={() => { void primarySave() }} /></div>}
    {isText && !isHtml && !lightFormat && committed && <div className="lesson-document-editor__text-body" inert={state.conflictHunks.length > 0}><PlainTextDocumentEditor focusOnMount={focusNewDocument} snapshot={committed} documentEpoch={committed.epoch} documentId={session.documentId ?? undefined} active={active} ref={textEditor} source={state.source} revision={committed.revision} onDraft={source => { const ticket = ++draftTicket.current; queueMicrotask(() => { if (ticket === draftTicket.current) session.edit(source, operationGroup.current) }) }} onUndo={() => session.undo()} onRedo={() => session.redo()} /></div>}
    {committed && isMarkdown && parsedSource && <div ref={markdownViewport} className="lesson-document-editor__markdown-body" inert={state.conflictHunks.length > 0}><SharedDocumentEditor ref={editor} focusOnMount={focusNewDocument} toolbarHost={markdownToolbar} compactDocumentToolbar lightTextFormatting={lightFormat} cardDocumentId={session.documentId ?? undefined} cardEpoch={committed.epoch} cardRevision={committed.model.source === state.source ? committed.revision : undefined} active={active} document={document} revision={state.source} sourceDraft={state.source} target="file" initialMode={parsedSource.status === 'valid' ? 'layout' : 'source'} resolveImage={resolveImage}
      projectionDiagnostics={parsedSource.diagnostics}
      sourceMap={parsedSource.status === 'valid' ? parsedSource.sourceMap : undefined}
      editPreviews={editPreviews}
      clipboardContext={lightFormat ? undefined : (resources: MarkdownDocument['resources']) => selectedFileClipboardContext(clipboard, resources)} clipboardResourcePort={lightFormat ? undefined : fileClipboardResourcePort}
      renderObject={renderObject} objectRevision={clipboard} objectRevisionFor={block => {
        const assetId = block.type === 'media' ? block.assetId : block.type === 'component' ? block.staticFallbackAssetId : null
        return assetId ? clipboard?.assets[assetId] : undefined
      }}
      onDraft={(source, diagnostics, projection) => {
        const ticket = ++draftTicket.current
        queueMicrotask(() => {
          if (ticket !== draftTicket.current) return
          session.edit(source, operationGroup.current)
          // The accepted edit and later external updates need one set of block and item IDs.
          if (projection && session.getSnapshot().source === projection.source)
            lastProjection.current = { ...projection, status: 'valid', diagnostics }
        })
      }}
       onChange={(next, operation) => {
         if (operation.preparedResources) session.prepareAttachments((operation.preparedResources as FilePreparedDocumentResources).attachments)
         operationGroup.current = operation.historyGroup; return true
       }} pinnedTargets={pinned?.revision === committed?.revision && pinned?.epoch === committed?.epoch ? pinned?.targets : undefined}
       onContextualTargetChange={target => {
         onSelectionChange?.(bindTarget(target))
         const snapshot = session.committedDocument
         if (snapshot) { try { workbenchSelection.setManual(snapshot.documentId, target ? captureSelection(snapshot, target) : null) } catch { workbenchSelection.setManual(snapshot.documentId, null) } }
       }}
       renderAiButton={(target, issue) => {
         // Selected text opens a text card (M15); objects and table cells keep the assistant.
         const documentId = session.documentId
         if (!documentId || target.selection && target.selection.kind !== 'text' || !target.ranges?.length) return undefined
         const label = textCardLabel(target.ranges.map(range => range.before).join(''))
         return <TextAiButton documentId={documentId} selectionIdentity={JSON.stringify(target.ranges.map(range => [range.from, range.to, range.before]))}
           disabledReason={issue} start={async () => {
           return prepareDocumentTextEdit(documentId, target, captureSelection, label)
         }} />
       }}
       onContextualCommand={async (instruction, selection) => {
         if (!session.documentId) throw new Error('文档尚未就绪。')
         await requestDocumentSelection(session.documentId, selection, instruction, captureSelection)
       }}
       onContextualDismiss={target => onContextualDismiss?.(bindTarget(target))} onUndo={() => session.undo()} onRedo={() => session.redo()} /></div>}
  </section>
})
