import { DismissibleError } from '../../ui/DismissibleError'
import { createPortal } from 'react-dom'
import { HtmlMediaStudio } from './HtmlMediaStudio'
import type { PictureLayers } from '../../../shared/html/pictureLayers'
import { ImageEditControls } from '../../editing/image/ImageEditPanel'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { HtmlPreviewEditOutcome, HtmlPreviewLease, HtmlVideoChange } from '../../../shared/workbench/htmlPreview'
import { HtmlVideoTools } from './HtmlVideoTools'
import type { WorkspaceImageChoice } from '../../../shared/workbench/imageResultsDesktop'
import type { HtmlSelectedTarget } from './htmlPreviewController'
import { useWorkspaceMediaSource } from '../../lessonWorkspace/workspaceMediaSourceContext'
import { HtmlImageResults } from './HtmlImageResults'
import { cropStyle, htmlImageAppearance, reflectCrop } from './htmlImageAppearance'
import { HtmlImageDecoration, HtmlImageDimensions } from './HtmlImageOptions'
import { HtmlImageImport } from './HtmlImageImport'
import { GlxImageCrop } from '../../glx/GlxImageCrop'
import { HtmlSvgPaint } from './HtmlSvgPaint'
import type { SvgPaintPatch } from '../../../shared/html/preview/svgPaint'
import { HtmlTargetAiButton } from './HtmlTargetAiButton'

type Picture = { name: string; mimeType: string; bytes: Uint8Array; all?: boolean; restore?: boolean; layers?: PictureLayers }
type Style = Record<string, string | null>

export interface HtmlLightEditOverlayProps {
  lease?: Pick<HtmlPreviewLease, 'leaseId' | 'loadId'>
  target: HtmlSelectedTarget
  committed: DocumentSnapshot
  position: { left: number; top: number }
  imageBox?: { left: number; top: number; width: number; height: number }
  value: string
  onValue(value: string): void
  onText(value: string): Promise<HtmlPreviewEditOutcome>
  onImage(image: Picture): Promise<HtmlPreviewEditOutcome>
  onLayers?(layers: PictureLayers): Promise<HtmlPreviewEditOutcome>
  onHotspots?(moves: { id: string; x: number; y: number; width: number; height: number }[]): Promise<HtmlPreviewEditOutcome>
  onUndo?(): void
  onRedo?(): void
  onSave?(): void
  active?: boolean
  pageLabel?: string
  pageText?: string
  onVideo?(change: HtmlVideoChange): Promise<HtmlPreviewEditOutcome>
  onStyle?(patch: Style): Promise<HtmlPreviewEditOutcome>
  onPreview?(patch: Style | null): void
  onSvg?(patch: SvgPaintPatch): Promise<HtmlPreviewEditOutcome>
  onClose(): void
}

export function HtmlLightEditOverlay(props: HtmlLightEditOverlayProps) {
  const { target, committed, position, imageBox, value, onValue, onText, onImage,
    onStyle, onPreview, onSvg, onClose, onVideo, lease } = props
  const anchor = useRef<HTMLSpanElement>(null)
  const studio = target.report.kind === 'image' && !!props.onLayers
  const overlay = useRef<HTMLDivElement>(null)
  const textEditable = target.report.kind === 'text' && target.resolved.status === 'editable' && target.resolved.locator.liveText !== 'none'
  const imageEditable = target.report.kind === 'image' && target.resolved.status === 'editable'
  const locator = target.resolved.status === 'editable' ? target.resolved.locator : undefined
  const video = target.report.video
  const replaceable = !video && imageEditable && (locator?.liveImage ?? target.report.attributeName === 'src')
  const copies = locator?.imageCopies ?? 1
  const [all, setAll] = useState(false)
  const appearance = imageEditable && onStyle ? htmlImageAppearance(target.report) : undefined
  const [placed, setPlaced] = useState(position)
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState<string | null>(null)
  const [lineHeight, setLineHeight] = useState('')
  const [width, setWidth] = useState('')
  const [crop, setCrop] = useState<DOMRect>()
  const { directory } = useWorkspaceMediaSource()
  const [choosing, setChoosing] = useState(false)
  const imageSelection = useRef(0)
  const imageResults = window.desktopAPI?.imageResults
  const canChoose = replaceable && window.desktopAPI?.execution && imageResults?.choices && imageResults.readChoice
  useLayoutEffect(() => {
    if (target.report.kind !== 'image') return
    setChoosing(false)
    setBusy(false)
    // A file dialog or a full-size image read can outlive both the hit and its preview.
    return () => { imageSelection.current++ }
  }, [directory, committed.documentId, committed.epoch, committed.revision, lease?.leaseId, lease?.loadId,
    target.report.kind, target.report.handle, target.report.rawText, target.resolved.status, imageEditable])
  useLayoutEffect(() => {
    const element = overlay.current
    if (!element) return
    const doc = element.ownerDocument
    const previous = doc.activeElement instanceof HTMLElement ? doc.activeElement : null
    const control = element.querySelector<HTMLElement>('textarea:not(:disabled), button:not(:disabled)') ?? element
    control.focus()
    return () => {
      // A view/tab switch may already have moved focus to its own control.
      if (previous?.isConnected && (element.contains(doc.activeElement) || doc.activeElement === doc.body)) previous.focus()
    }
  }, [target.report.handle, target.report.kind])
  useLayoutEffect(() => {
    // The picker disables its own button during a write. Chromium can leave
    // focus on the document body, outside both Escape and undo handlers.
    const panel = overlay.current
    if (!busy && !crop && imageEditable && panel && panel.ownerDocument.activeElement === panel.ownerDocument.body &&
      !panel.closest('[hidden]')) panel.focus({ preventScroll: true })
  }, [busy, crop, imageEditable, committed.revision])
  useLayoutEffect(() => {
    const element = overlay.current, parent = element?.parentElement
    if (!element || !parent || studio) return
    const place = () => {
      let { left, top } = position
      if (imageBox) {
        const right = imageBox.left + imageBox.width + 8
        const before = imageBox.left - element.offsetWidth - 8
        if (right + element.offsetWidth <= parent.clientWidth - 8) { left = right; top = imageBox.top }
        else if (before >= 8) { left = before; top = imageBox.top }
        else if (top + element.offsetHeight > parent.clientHeight && imageBox.top >= element.offsetHeight + 16)
          top = imageBox.top - element.offsetHeight - 8
      }
      left = Math.max(8, Math.min(left, parent.clientWidth - element.offsetWidth - 8))
      top = Math.max(8, Math.min(top, parent.clientHeight - element.offsetHeight - 8))
      setPlaced(previous => previous.left === left && previous.top === top ? previous : { left, top })
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(parent); observer.observe(element)
    return () => observer.disconnect()
  }, [position.left, position.top, imageBox?.left, imageBox?.top, imageBox?.width, imageBox?.height])
  useEffect(() => { setIssue(null) }, [target.report.handle, target.report.rawText])
  useEffect(() => { setWidth(''); setLineHeight(''); setAll(false) }, [target.report.handle, target.report.rawText])
  const previewing = useRef(false)
  const [displayStyle, setDisplayStyle] = useState<Style | null>(null)
  const preview = onPreview && ((patch: Style | null) => { previewing.current = !!patch; setDisplayStyle(patch); onPreview(patch) })
  useLayoutEffect(() => {
    setCrop(undefined)
    return () => { if (previewing.current) preview?.(null) }
  }, [target.report.handle, committed.revision])
  const apply = async (change: () => Promise<HtmlPreviewEditOutcome>) => {
    if (busy) return
    const captured = imageSelection.current
    setBusy(true); setIssue(null)
    try {
      const result = await change()
      if (captured !== imageSelection.current) return
      if (result.status === 'rejected') setIssue(result.detail ?? '属性未应用，请重新选择对象。')
      else if (target.report.kind === 'text') onClose()
    } catch (error) { if (captured === imageSelection.current) setIssue(error instanceof Error ? error.message : String(error)) }
    finally { if (captured === imageSelection.current) setBusy(false) }
  }
  const style = (patch: Style) => { if (onStyle) void apply(() => onStyle(patch)) }
  const submit = async (choice?: WorkspaceImageChoice | Picture) => {
    if (!textEditable && !replaceable) return
    const captured = imageSelection.current
    setBusy(true); setIssue(null)
    try {
      let result: HtmlPreviewEditOutcome
      if (target.report.kind === 'text') result = await onText(value)
      else {
        const image = choice && 'bytes' in choice ? choice : choice
          ? await imageResults!.readChoice!(choice.ref, false).then(value => ({ ...value,
            name: `图片成果.${value.mimeType === 'image/jpeg' ? 'jpg' : value.mimeType.slice(6)}` }))
          : await window.desktopAPI.selectImage()
        if (!image || imageSelection.current !== captured || !overlay.current || overlay.current.closest('[hidden]')) return
        const restore = choice && 'restore' in choice && choice.restore
        result = await onImage({ name: image.name, mimeType: image.mimeType, bytes: image.bytes,
          ...(restore ? { restore: true } : copies > 1 && all ? { all: true } : {}) })
      }
      if (captured !== imageSelection.current) return
      if (result.status === 'rejected') setIssue(result.detail ?? (textEditable ? '原文已变化，请重新选择。' : '图片未替换，请检查格式或重新选择对象。'))
      else if (target.report.kind === 'text') onClose()
      else setChoosing(false)
    } catch (error) { if (captured === imageSelection.current) setIssue(error instanceof Error ? error.message : String(error)) }
    finally { if (captured === imageSelection.current) setBusy(false) }
  }
  const startCrop = () => {
    const parent = (anchor.current ?? overlay.current)?.parentElement?.getBoundingClientRect()
    if (!imageBox || !parent || !appearance) return
    preview?.({ 'clip-path': 'none' })
    setCrop(new DOMRect(parent.left + imageBox.left, parent.top + imageBox.top, imageBox.width, imageBox.height))
  }
  const stopCrop = () => { preview?.(null); setCrop(undefined) }
  const version = [target.report.handle, committed.revision].join(':')
  const controls = <>
    {target.report.kind === 'image' ? <fieldset className="image-edit-panel" disabled={busy} style={{ display: 'contents' }}>
      <ImageEditControls embedded={studio} media={video ? 'video' : 'image'} image={appearance?.image} canFit={appearance?.canFit} canRotate={appearance?.canRotate}
        patch={appearance && (change => void style(appearance.style(change)))}
        preview={appearance && preview && (change => preview(change ? appearance.style(change) : null))}
        crop={imageBox && appearance && preview ? startCrop : undefined}
        sizeTools={appearance && <HtmlImageDimensions key={version} appearance={appearance} commit={style} linked={target.report.interactionFrame} />}
        replace={replaceable ? () => { void submit() } : undefined}
        sourceTools={video && onVideo ? <HtmlVideoTools panel={overlay} target={target} committed={committed} busy={busy}
            onChange={change => void apply(() => onVideo(change))} onIssue={setIssue} /> : <>
          {copies > 1 && replaceable && <label className="html-image-copies">同时替换全部 {copies} 处
            <input type="checkbox" checked={all} onChange={e => setAll(e.target.checked)} /></label>}
          {replaceable ? <HtmlImageImport key={target.report.handle} panel={overlay} committed={committed} busy={busy}
            onChoose={image => void submit(image)} onIssue={setIssue} /> : <p>未找到可单独替换的图片来源。</p>}
          {canChoose && <button type="button" aria-expanded={choosing} disabled={busy} onClick={() => setChoosing(!choosing)}>从图片成果选择</button>}
          {choosing && canChoose && <HtmlImageResults directory={directory} busy={busy} choose={item => { void submit(item) }} />}
          {target.report.interactionFrame && <p data-hotspots>已关联点击热区。换图、裁剪或调整焦点后，请在播放时核对位置。</p>}
        </>}
        close={onClose}>
        {onSvg && <HtmlSvgPaint paint={target.report.svgPaint} onChange={change => void apply(() => onSvg(change))} />}
        {appearance && <HtmlImageDecoration appearance={appearance} commit={style} preview={preview} />}
      </ImageEditControls>
    </fieldset> : <div className="html-preview-light-edit__heading">编辑文字</div>}
    {!imageEditable && !textEditable && <p>可以将画面位置引用到 AI 草稿。</p>}
    {textEditable && <textarea aria-label="HTML 文字" value={value} disabled={busy}
      onChange={event => onValue(event.target.value)} rows={Math.min(8, Math.max(2, value.split('\n').length))} />}
    {onStyle && textEditable && <details className="html-preview-light-edit__properties">
      <summary>文字与尺寸属性</summary>
      <label>行距<input aria-label="HTML 行距" placeholder="1.5 / 24px" value={lineHeight} disabled={busy}
        onChange={event => setLineHeight(event.target.value)} /></label>
      <label>宽度<input aria-label="HTML 内容盒宽度" placeholder="240px" value={width} disabled={busy}
        onChange={event => setWidth(event.target.value)} /></label>
      <button type="button" disabled={busy || (!lineHeight.trim() && !width.trim())} onClick={() => {
        const size = (value: string) => /^\d+(?:\.\d+)?$/.test(value.trim()) ? value.trim() + 'px' : value.trim()
        style({ ...(lineHeight.trim() && { 'line-height': lineHeight.trim() }),
          ...(width.trim() && { width: size(width) }) })
      }}>应用属性</button>
    </details>}
    <div className="html-preview-light-edit__actions">
      {appearance && <button type="button" disabled={busy} onClick={() => style(appearance.reset)}>重置调整</button>}
      {locator?.originalImage && <button type="button" disabled={busy}
        onClick={() => void submit({ restore: true, name: '', mimeType: '', bytes: new Uint8Array(0) })}>恢复原图</button>}
      {textEditable && <button type="button" disabled={busy || value === target.report.rawText} onClick={() => void submit()}>
        应用
      </button>}
      {!studio && <HtmlTargetAiButton target={target} committed={committed} lease={lease} />}
      {target.report.kind === 'text' && <button type="button" disabled={busy} onClick={onClose}>关闭</button>}
    </div>
    {!studio && <DismissibleError message={issue} onDismiss={() => setIssue(null)} />}
  </>
  const panel = <div ref={overlay} role="dialog" tabIndex={-1} aria-label={target.report.kind === 'text' ? '编辑 HTML 文字' : video ? '视频编辑' : studio ? '图片编辑' : '图片简易编辑'}
    hidden={props.active === false}
    onKeyDown={event => {
      if (textEditable && event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !busy && !event.nativeEvent.isComposing && event.keyCode !== 229) {
        event.preventDefault(); event.stopPropagation(); void submit(); return
      }
      if (event.key !== 'Escape' || event.defaultPrevented || busy || event.nativeEvent.isComposing || event.keyCode === 229) return
      event.preventDefault(); event.stopPropagation(); onClose()
    }}
    className={`html-preview-light-edit${studio ? ' html-media-host' : target.report.kind === 'image' ? ' image-edit-panel' : ''}`}
    style={{ ...(!studio && placed), visibility: crop ? 'hidden' : undefined }}>
    {crop && appearance && <GlxImageCrop anchor={crop} crop={reflectCrop(appearance.crop, appearance.image)} rotation={appearance.image.rotation}
      frame={{ w: appearance.image.width, h: appearance.image.height }} onCancel={stopCrop}
      onApply={edges => {
        stopCrop()
        const next = reflectCrop(edges, appearance.image)
        if (Object.entries(next).some(([k, v]) => v !== appearance.crop[k as keyof typeof next])) style(cropStyle(next))
      }} />}
    {studio ? <HtmlMediaStudio {...props} busy={busy} issue={issue} preview={displayStyle} onIssue={setIssue}
      canReplace={replaceable}>{controls}</HtmlMediaStudio> : controls}
  </div>
  return studio ? <><span ref={anchor} hidden />{createPortal(panel, document.body)}</> : panel
}
