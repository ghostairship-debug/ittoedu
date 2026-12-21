import { forwardRef, lazy, Suspense, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent } from 'react'
import type { FileArtifactBinding, MediaFileDraftInput, MediaFileEditorPort, MediaFileOperation, MediaFileSnapshot, MediaPoint, MediaRectangle } from '../../../shared/workbench/mediaFiles'
import { useImageTools, type GestureMode } from './ImageTools'
import { MediaFileDraft } from './mediaFileDraft'
import { bindMediaRegion, mediaRegionTarget, type MediaRegionTarget } from './mediaRegionTarget'
import { PdfPagePreview } from './PdfPagePreview'
import { editorShortcut } from '../../../shared/editorShortcuts'
import { isEditorNativeHistoryEvent, isEditorTextInputEvent } from '../../editing/inputFocus'
import { Hand, Redo2, RefreshCw, RotateCw, Undo2 } from 'lucide-react'
import { FitRow } from '../../ui/FitRow'
import { useDocumentCanvas } from '../DocumentCanvas'
import './mediaFileEditor.css'

const GlbModelEditor = lazy(() => import('./GlbModelEditor'))

export interface MediaFileEditorProps {
  snapshot: MediaFileSnapshot
  port: MediaFileEditorPort
  onSaved?(snapshot: MediaFileSnapshot): void
  /** The tab owner uses this to prevent silently closing unsaved media gestures. */
  onDirtyChange?(dirty: boolean): void
}
export interface MediaFileEditorHandle {
  flush(): Promise<boolean>
  saveAs(): Promise<boolean>
  close(): Promise<boolean>
  preserveDraft(): Promise<boolean>
  drain(): Promise<boolean>
  captureCopyDraft(): MediaFileDraftInput
  binding(): FileArtifactBinding
  rebind(binding: FileArtifactBinding): void
  suspendForClose(mode?: 'discard' | 'finalize'): boolean
  resumeAfterCloseCancelled(): void
}
function rectBetween(a: MediaPoint, b: MediaPoint): MediaRectangle {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) }
}

export const MediaFileEditor = forwardRef<MediaFileEditorHandle, MediaFileEditorProps>(function MediaFileEditor({ snapshot, port, onSaved, onDirtyChange }, ref) {
  const currentPort = useRef(port); currentPort.current = port
  const closeSuspended = useRef(false)
  const [closeInputSuspended, setCloseInputSuspended] = useState(false)
  const draft = useMemo(() => new MediaFileDraft(snapshot, {
    release: binding => currentPort.current.release?.(binding),
    preview: (...args) => currentPort.current.preview(...args), save: (...args) => currentPort.current.save(...args), reload: (...args) => currentPort.current.reload(...args),
    saveAs: (...args) => currentPort.current.saveAs?.(...args) ?? Promise.resolve(null),
  }), [])
  const state = useSyncExternalStore(draft.subscribe, draft.read)
  const [page, setPage] = useState(0)
  const [mode, setMode] = useState<GestureMode>('select')
  const [color, setColor] = useState('#e14747')
  const [points, setPoints] = useState<MediaPoint[]>([])
  const [pdfReady, setPdfReady] = useState(false)
  const gesture = useRef<MediaPoint[]>([])
  const modelGesture = useRef(false)
  const pendingPosition = useRef<HTMLInputElement | null>(null)
  const [typingPosition, setTypingPosition] = useState(false)
  const onInputDraft = useCallback((input: HTMLInputElement | null) => {
    pendingPosition.current = input
    setTypingPosition(Boolean(input))
  }, [])
  const [movingModel, setMovingModel] = useState(false)
  const setModelGesture = useCallback((active: boolean) => {
    modelGesture.current = active
    setMovingModel(active)
  }, [])
  const hasGesture = () => gesture.current.length > 0 || modelGesture.current
  const [activePointer, setActivePointer] = useState<number | null>(null)
  const inkPreview = useRef<SVGPolylineElement>(null)
  const drawnPoints = useRef(0)
  const gestureFrame = useRef<number | null>(null)
  const [imageUrl, setImageUrl] = useState<string | null>(null)
  const [savedMessage, setSavedMessage] = useState('')
  const [autoSave, setAutoSave] = useState(false)
  const saveLatest = useRef<() => Promise<boolean>>(async () => false)
  const content = state.preview.content
  const lastPage = content.kind === 'pdf' ? content.pages.length - 1 : 0
  const currentPage = Math.min(page, Math.max(0, lastPage))
  const disabled = Boolean(state.busy) || !state.previewReady || !content.editable || content.kind === 'pdf' && !pdfReady
  const mediaPage = useRef<HTMLDivElement>(null)
  const editor = useRef<HTMLElement>(null)
  // StrictMode replays effects on the same retained draft. Release on real unmount.
  useEffect(() => () => { queueMicrotask(() => { if (!editor.current) draft.dispose() }) }, [draft])
  useEffect(() => () => { if (gestureFrame.current !== null) cancelAnimationFrame(gestureFrame.current) }, [])
  useEffect(() => { draft.rebind(snapshot.binding) }, [draft, snapshot.binding])
  useEffect(() => { onDirtyChange?.(state.operations.length > 0 || typingPosition) }, [state.operations.length, typingPosition, onDirtyChange])
  useEffect(() => {
    if (content.kind !== 'image') { setImageUrl(null); return }
    const url = URL.createObjectURL(new Blob([content.bytes.slice().buffer], { type: content.mimeType }))
    setImageUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [content])
  const apply = (operation: MediaFileOperation) => { if (!closeSuspended.current) { setSavedMessage(''); void draft.apply(operation) } }
  useLayoutEffect(() => {
    const node = mediaPage.current
    if (!node || disabled || content.kind === 'glb' || activePointer !== null || closeInputSuspended) return
    const target: MediaRegionTarget = {
      kind: content.kind, page: currentPage, autoSave,
      current: () => node.isConnected && !node.closest('[hidden]') && mediaRegionTarget(node) === target
        && draft.read() === state && !closeSuspended.current && !gesture.current.length,
      apply: operation => {
        if (!target.current() || (operation.type === 'image.mosaic-region'
          ? content.kind !== 'image' : content.kind !== 'pdf' || operation.page !== currentPage))
          throw new Error('当前文件、页面或草稿已变化，请重新框选。')
        apply(operation)
      },
    }
    return bindMediaRegion(node, target)
  }, [draft, state, content.kind, currentPage, autoSave, disabled, activePointer, closeInputSuspended])
  const imageTools = useImageTools(mode, setMode, color, disabled, apply)
  const drawingLine = mode === 'ink' || mode === 'mosaic'
  const clearGesture = useCallback(() => {
    if (gestureFrame.current !== null) cancelAnimationFrame(gestureFrame.current)
    gestureFrame.current = null; drawnPoints.current = 0
    setActivePointer(null); gesture.current = []; setPoints([])
    inkPreview.current?.points.clear()
  }, [])
  // A drag belongs to the draft, page and tool on which it started. Undo can
  // replace that draft before pointerup, even while the pointer is captured.
  useLayoutEffect(() => {
    if (gesture.current.length) clearGesture()
  }, [state.operations, currentPage, mode, clearGesture])
  // Tabs stay mounted. Chromium can deliver a captured pointerup to a hidden
  // SVG with zero bounds, even if no further movement occurred on the image.
  useLayoutEffect(() => {
    if (gesture.current.length && mediaPage.current?.closest('[hidden]')) clearGesture()
  })
  useLayoutEffect(() => {
    if (activePointer === null) return
    window.addEventListener('blur', clearGesture)
    return () => window.removeEventListener('blur', clearGesture)
  }, [activePointer, clearGesture])
  const cancelGesture = (event: PointerEvent<SVGSVGElement>) => {
    if (activePointer === event.pointerId) clearGesture()
  }
  const drawGesture = () => {
    if (gestureFrame.current !== null) return
    gestureFrame.current = requestAnimationFrame(() => {
      gestureFrame.current = null
      if (!drawingLine) { setPoints([...gesture.current]); return }
      const polyline = inkPreview.current, svg = polyline?.ownerSVGElement
      if (!polyline || !svg) return
      while (drawnPoints.current < gesture.current.length) {
        const sample = gesture.current[drawnPoints.current++]!, point = svg.createSVGPoint()
        point.x = sample.x * (content.kind === 'image' ? content.width : 1)
        point.y = sample.y * (content.kind === 'image' ? content.height : 1)
        polyline.points.appendItem(point)
      }
    })
  }
  const drain = async () => {
    pendingPosition.current?.blur()
    if (draft.read().busy) await new Promise<void>(resolve => {
      const unsubscribe = draft.subscribe(() => { if (!draft.read().busy) { unsubscribe(); resolve() } })
    })
    return draft.read().previewReady
  }
  const canSave = () => !closeSuspended.current && !hasGesture()
  const save = async () => {
    if (!canSave() || !await drain() || !canSave()) return false
    if (!draft.read().operations.length) return true
    const saved = await draft.save()
    if (!saved) return false
    setSavedMessage('已保存到原文件，并重新读取确认。'); onSaved?.(saved)
    return true
  }
  const saveAs = async () => {
    if (!port.saveAs || !canSave() || !await drain() || !canSave()) return false
    const saved = await draft.save(true)
    if (!saved) return false
    setSavedMessage('已另存并切换到新文件。'); onSaved?.(saved)
    return true
  }
  saveLatest.current = save
  useEffect(() => {
    if (!autoSave || activePointer !== null || movingModel || typingPosition || !state.operations.length || state.busy || state.error || !state.previewReady) return
    const timer = setTimeout(() => { void saveLatest.current() }, 800)
    return () => clearTimeout(timer)
  }, [autoSave, activePointer, movingModel, typingPosition, state.operations, state.busy, state.error, state.previewReady])
  useImperativeHandle(ref, () => ({
    flush: save, saveAs, drain,
    binding: () => draft.read().base.binding,
    rebind: binding => draft.rebind(binding),
    captureCopyDraft: () => {
      if (hasGesture()) throw new Error('请完成当前媒体手势后再复制当前稿')
      pendingPosition.current?.blur()
      return draft.captureCopyDraft()
    },
    suspendForClose: (mode = 'discard') => {
      if (mode === 'finalize' && hasGesture()) {
        setSavedMessage('请完成当前媒体编辑手势后再关闭。')
        return false
      }
      closeSuspended.current = true; setCloseInputSuspended(true); clearGesture()
      return true
    },
    resumeAfterCloseCancelled: () => { closeSuspended.current = false; setCloseInputSuspended(false) },
    close: async () => {
      if (!await drain()) return false
      if (draft.read().operations.length && !window.confirm('保存当前文件的编辑后关闭？取消将保留文件标签和草稿。')) return false
      return save()
    },
    preserveDraft: async () => {
      if (!await drain()) return false
      if (!draft.read().operations.length) return true
      setSavedMessage(content.kind === 'glb' ? '当前模型尚未保存，请先保存或撤销后再关闭应用。' : '当前图片或 PDF 编辑尚未保存，请先保存或撤销后再关闭应用。')
      return false
    },
  }))
  const pointAt = (event: Pick<PointerEvent, 'clientX' | 'clientY'>, bounds: DOMRect): MediaPoint => {
    return { x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)), y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)) }
  }
  const finish = (event: PointerEvent<SVGSVGElement>) => {
    if (activePointer !== event.pointerId) return
    const next = gesture.current
    next.push(pointAt(event, event.currentTarget.getBoundingClientRect()))
    clearGesture()
    event.currentTarget.releasePointerCapture(event.pointerId)
    if (disabled || next.length < 2) return
    if (mode === 'mosaic' && content.kind === 'image') {
      apply({ type: 'image.mosaic', points: next, ...imageTools.mosaic })
      return
    }
    if (mode === 'ink') {
      apply(content.kind === 'image' ? { type: 'image.ink', points: next, color, strokeWidth: 0.006 }
        : { type: 'pdf.ink', page: currentPage, points: next, color, strokeWidth: 0.006 })
      return
    }
    const rectangle = rectBetween(next[0]!, next.at(-1)!)
    if (rectangle.width < 0.002 || rectangle.height < 0.002) return
    if (content.kind === 'image' && (mode === 'place' || mode === 'caption')) imageTools.place(rectangle)
    else if (content.kind === 'image' && (mode === 'crop' || mode === 'rectangle')) apply(mode === 'crop' ? { type: 'image.crop', rectangle } : { type: 'image.rectangle', rectangle, color, strokeWidth: 0.006 })
    else if (mode === 'highlight') apply({ type: 'pdf.highlight', page: currentPage, rectangle, color })
    if (mode === 'crop') setMode('select')
  }
  const pendingRect = points.length ? rectBetween(points[0]!, points.at(-1)!) : null
  const dimensions = content.kind === 'image' ? content : content.kind === 'pdf' ? content.pages[currentPage] : undefined
  const canvas = useDocumentCanvas(dimensions, !imageTools.draw || disabled, activePointer !== null)
  const status = state.busy === 'preview' ? '正在生成编辑预览…' : state.busy === 'reload' ? '正在重新读取…'
    : savedMessage || (state.operations.length ? `${state.operations.length} 项编辑尚未保存` : content.kind === 'image' ? `${content.width} × ${content.height}`
      : content.kind === 'pdf' ? `${content.pages.length} 页` : 'GLB 三维模型')
  return <section className="media-file-editor" ref={editor}
    aria-label={content.kind === 'glb' ? '三维模型编辑' : content.kind === 'pdf' ? 'PDF 查看与编辑' : '图片查看与编辑'} inert={closeInputSuspended || undefined}
    onKeyDown={event => {
      if (event.defaultPrevented) return
      const shortcut = editorShortcut(event.nativeEvent)
      if (shortcut === 'undo' || shortcut === 'redo') {
        if (isEditorNativeHistoryEvent(event.nativeEvent)) return
        event.preventDefault()
        void draft[shortcut]()
        return
      }
      if (isEditorTextInputEvent(event.nativeEvent)) return
      if (event.key === 'Escape') { event.preventDefault(); clearGesture(); setMode('select'); return }
      if (shortcut === 'save' || shortcut === 'save-as') { event.preventDefault(); void (shortcut === 'save-as' ? saveAs() : save()) }
    }}>
    <div className={content.kind === 'glb' ? 'media-file-editor__model-bar' : 'media-file-editor__bars'}>
      <FitRow className="document-toolbar media-file-editor__toolbar" outerClassName="document-toolbar-shell" role="toolbar" aria-label="文件轻编辑">
        <button type="button" aria-label="撤销" title="撤销" disabled={!state.operations.length || state.busy === 'save' || state.busy === 'reload'} onClick={() => void draft.undo()}><Undo2 size={16} /></button>
        <button type="button" aria-label="重做" title="重做" disabled={!state.redo.length || Boolean(state.busy)} onClick={() => void draft.redo()}><Redo2 size={16} /></button>
        <span className="file-save-pair" onMouseDown={event => { if (pendingPosition.current) event.preventDefault() }}>
          <button type="button" disabled={(!state.operations.length && !typingPosition) || disabled} onClick={() => void save()}>{state.busy === 'save' ? '保存中…' : '保存'}</button>
          {port.saveAs && <button type="button" disabled={Boolean(state.busy) || !state.previewReady} onClick={() => void saveAs()}>另存为</button>}
        </span>
        <label className="media-file-editor__autosave" title="自动保存当前文件"><input type="checkbox" role="switch" checked={autoSave} disabled={!content.editable} onChange={event => setAutoSave(event.currentTarget.checked)} />自动保存</label>
        <button type="button" aria-label="重新读取" title="重新读取" disabled={state.busy === 'save'} onClick={() => {
          if (!state.operations.length || window.confirm('放弃尚未保存的编辑，重新读取原文件？')) { void draft.reload(); setSavedMessage('') }
        }}><RefreshCw size={15} /></button>
        <span className="document-toolbar__divider" />
        <span role="status" className="media-file-editor__status">{status}</span>
        {content.kind !== 'glb' && canvas.controls}
      </FitRow>
      {content.kind !== 'glb' && <FitRow className="document-toolbar media-file-editor__tools" outerClassName="document-toolbar-shell" role="toolbar" aria-label={content.kind === 'image' ? '图片工具' : 'PDF 标注'}>
        <button type="button" title="浏览 · 拖动画布" aria-pressed={mode === 'select'} onClick={() => setMode('select')}><Hand size={15} aria-hidden="true" />浏览</button>
        <span className="document-toolbar__divider" />
        {content.kind === 'image' && <>
          <button type="button" disabled={disabled} aria-pressed={mode === 'crop'} onClick={() => setMode('crop')}>框选裁剪</button>
          <button type="button" disabled={disabled} aria-pressed={mode === 'rectangle'} onClick={() => setMode('rectangle')}>方框标注</button>
          {imageTools.toolbar}
        </>}
        {content.kind === 'pdf' && <button type="button" disabled={disabled} aria-pressed={mode === 'highlight'} onClick={() => { setMode('highlight'); setColor('#f5c542') }}>高亮</button>}
        <button type="button" disabled={disabled} aria-pressed={mode === 'ink'} onClick={() => setMode('ink')}>画笔</button>
        <input type="color" aria-label="标注颜色" value={color} onChange={event => setColor(event.target.value)} disabled={disabled} />
        <button type="button" title="顺时针旋转" aria-label="顺时针旋转" disabled={disabled} onClick={() => apply(content.kind === 'image' ? { type: 'image.rotate', degrees: 90 } : { type: 'pdf.rotate-page', page: currentPage, degrees: 90 })}><RotateCw size={16} /></button>
        {content.kind === 'pdf' && <div className="media-file-editor__pages" role="toolbar" aria-label="PDF 页操作">
          <span className="document-toolbar__divider" />
          <button type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>上一页</button>
          <label>第 <select aria-label="PDF 当前页" value={currentPage} onChange={event => setPage(Number(event.target.value))}>
            {content.pages.map((_, index) => <option key={index} value={index}>{index + 1}</option>)}
          </select> / {content.pages.length} 页</label>
          <button type="button" disabled={currentPage >= lastPage} onClick={() => setPage(currentPage + 1)}>下一页</button>
          <span className="document-toolbar__divider" />
          <button type="button" disabled={disabled || currentPage === 0} onClick={() => { apply({ type: 'pdf.move-page', from: currentPage, to: currentPage - 1 }); setPage(currentPage - 1) }}>向前移一页</button>
          <button type="button" disabled={disabled || currentPage >= lastPage} onClick={() => { apply({ type: 'pdf.move-page', from: currentPage, to: currentPage + 1 }); setPage(currentPage + 1) }}>向后移一页</button>
          <button type="button" disabled={disabled || lastPage === 0} onClick={() => apply({ type: 'pdf.delete-page', page: currentPage })}>删除本页</button>
        </div>}
      </FitRow>}
    </div>
    {content.kind === 'image' && imageTools.controls}
    {content.kind !== 'glb' && <p className="media-file-editor__notice">{content.kind === 'image' && !content.editable ? content.editReason
      : '保存会写入原文件。仅未保存的编辑可撤销。'}
      {mode === 'crop' && ' 在图片上拖出要保留的区域。'}{mode === 'ink' && ' 在画面上拖动画笔。'}{mode === 'highlight' && ' 在页面上拖出高亮区域。'}</p>}
    {state.error && <p role="alert" className="media-file-editor__error">{state.error} 当前草稿已保留。</p>}
    {content.kind === 'glb' ? <Suspense fallback={<p role="status">正在加载三维视图…</p>}>
      <GlbModelEditor bytes={content.bytes} disabled={disabled || closeInputSuspended} apply={apply}
        onGesture={setModelGesture} onInputDraft={onInputDraft} />
    </Suspense> : <div className="document-canvas media-file-editor__scroll" {...canvas.viewport}>
      <div ref={mediaPage} className="media-file-editor__page" style={{ width: canvas.width * canvas.scale, height: canvas.height * canvas.scale,
        left: canvas.left, top: canvas.top }}>
        {content.kind === 'image' ? imageUrl && <img src={imageUrl} alt="当前图片" draggable={false} />
          : <PdfPagePreview bytes={content.bytes} page={currentPage} onReady={setPdfReady} />}
        {content.kind === 'image' && imageTools.preview(pendingRect)}
        <svg className="media-file-editor__gesture" viewBox={drawingLine && content.kind === 'image'
          ? `0 0 ${content.width} ${content.height}` : '0 0 1 1'} preserveAspectRatio="none" aria-label="拖动选择编辑区域"
          style={{ pointerEvents: !imageTools.draw || disabled ? 'none' : 'auto' }}
          onPointerDown={event => {
            if (disabled || !imageTools.draw || activePointer !== null || event.button !== 0) return
            event.preventDefault(); clearGesture(); setActivePointer(event.pointerId)
            gesture.current = [pointAt(event, event.currentTarget.getBoundingClientRect())]; drawGesture()
            event.currentTarget.setPointerCapture(event.pointerId)
          }}
          onPointerMove={event => {
            if (activePointer !== event.pointerId) return
            const bounds = event.currentTarget.getBoundingClientRect()
            if (drawingLine) {
              const samples = event.nativeEvent.getCoalescedEvents?.()
              for (const sample of samples?.length ? samples : [event]) gesture.current.push(pointAt(sample, bounds))
            } else gesture.current = [gesture.current[0]!, pointAt(event, bounds)]
            drawGesture()
          }} onPointerUp={finish} onPointerCancel={cancelGesture} onLostPointerCapture={cancelGesture}>
          {drawingLine ? <polyline ref={inkPreview} fill="none" stroke={mode === 'mosaic' ? '#64748b' : color} strokeLinecap="round" strokeLinejoin="round"
            strokeOpacity={mode === 'mosaic' ? .75 : 1} strokeWidth={(mode === 'mosaic' ? imageTools.mosaic.strokeWidth : .006) * (content.kind === 'image' ? Math.min(content.width, content.height) : 1)} />
            : mode !== 'place' && mode !== 'caption' && pendingRect && <rect {...pendingRect} fill={mode === 'highlight' ? color : 'rgba(68,130,245,.12)'} fillOpacity={0.35} stroke={color} strokeWidth="0.003" />}
        </svg>
      </div>
    </div>}
  </section>
})
