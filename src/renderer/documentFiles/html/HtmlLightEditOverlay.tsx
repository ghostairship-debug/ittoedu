import { DismissibleError } from '../../ui/DismissibleError'
import { ImageEditControls } from '../../editing/image/ImageEditPanel'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { HtmlPreviewEditOutcome, HtmlPreviewLease } from '../../../shared/workbench/htmlPreview'
import type { WorkspaceImageChoice } from '../../../shared/workbench/imageResultsDesktop'
import type { HtmlSelectedTarget } from './htmlPreviewController'
import { useWorkspaceMediaSource } from '../../lessonWorkspace/workspaceMediaSourceContext'
import { HtmlImageResults } from './HtmlImageResults'
import { htmlImageAppearance } from './htmlImageAppearance'
import { HtmlTargetAiButton } from './HtmlTargetAiButton'

export interface HtmlLightEditOverlayProps {
  lease?: Pick<HtmlPreviewLease, 'leaseId' | 'loadId'>
  target: HtmlSelectedTarget
  committed: DocumentSnapshot
  position: { left: number; top: number }
  imageBox?: { left: number; top: number; width: number; height: number }
  value: string
  onValue(value: string): void
  onText(value: string): Promise<HtmlPreviewEditOutcome>
  onImage(image: { name: string; mimeType: string; bytes: Uint8Array }): Promise<HtmlPreviewEditOutcome>
  onStyle?(patch: Record<string, string | null>): Promise<HtmlPreviewEditOutcome>
  onClose(): void
}

export function HtmlLightEditOverlay({ target, committed, position, imageBox, value, onValue, onText, onImage, onStyle, onClose, lease }: HtmlLightEditOverlayProps) {
  const overlay = useRef<HTMLDivElement>(null)
  const textEditable = target.report.kind === 'text' && target.resolved.status === 'editable' && target.resolved.locator.liveText !== 'none'
  const imageEditable = target.report.kind === 'image' && target.resolved.status === 'editable'
  const replaceable = target.report.attributeName === 'src' && target.resolved.status === 'editable' && target.resolved.locator.liveImage !== false
  const appearance = imageEditable && onStyle ? htmlImageAppearance(target.report) : undefined
  const [placed, setPlaced] = useState(position)
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState<string | null>(null)
  const [lineHeight, setLineHeight] = useState('')
  const [width, setWidth] = useState('')
  const [height, setHeight] = useState('')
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
    const element = overlay.current, parent = element?.parentElement
    if (!element || !parent) return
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
  useEffect(() => { setWidth(''); setHeight(''); setLineHeight('') }, [target.report.handle])
  const style = async (patch: Record<string, string>) => {
    if (!onStyle || busy) return
    setBusy(true); setIssue(null)
    try {
      const result = await onStyle(patch)
      if (result.status === 'rejected') setIssue('属性未应用，请重新选择对象。')
      else if (target.report.kind === 'text') onClose()
      else if (result.status === 'applied') {
        if (patch.width) setWidth('')
        if (patch.height) setHeight('')
      }
    } catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }
  const submit = async (choice?: WorkspaceImageChoice) => {
    if (!textEditable && !replaceable) return
    const captured = imageSelection.current
    setBusy(true); setIssue(null)
    try {
      let result: HtmlPreviewEditOutcome
      if (target.report.kind === 'text') result = await onText(value)
      else {
        const image = choice
          ? await imageResults!.readChoice!(choice.ref, false).then(value => ({ ...value,
            name: `图片成果.${value.mimeType === 'image/jpeg' ? 'jpg' : value.mimeType.slice(6)}` }))
          : await window.desktopAPI.selectImage()
        if (!image || imageSelection.current !== captured || !overlay.current || overlay.current.closest('[hidden]')) return
        result = await onImage({ name: image.name, mimeType: image.mimeType, bytes: image.bytes })
      }
      if (captured !== imageSelection.current) return
      if (result.status === 'rejected') setIssue('源码或文件位置已变化，请重新选择。')
      else if (target.report.kind === 'text') onClose()
      else setChoosing(false)
    } catch (error) { if (captured === imageSelection.current) setIssue(error instanceof Error ? error.message : String(error)) }
    finally { if (captured === imageSelection.current) setBusy(false) }
  }
  return <div ref={overlay} role="dialog" tabIndex={-1} aria-label={target.report.kind === 'text' ? '编辑 HTML 文字' : '图片简易编辑'}
    onKeyDown={event => {
      if (textEditable && event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !busy && !event.nativeEvent.isComposing && event.keyCode !== 229) {
        event.preventDefault(); event.stopPropagation(); void submit(); return
      }
      if (event.key !== 'Escape' || busy || event.nativeEvent.isComposing || event.keyCode === 229) return
      event.preventDefault(); event.stopPropagation(); onClose()
    }}
    className={`html-preview-light-edit${target.report.kind === 'image' ? ' image-edit-panel' : ''}`} style={{ left: placed.left, top: placed.top }}>
    {target.report.kind === 'image' ? <fieldset className="image-edit-panel" disabled={busy} style={{ display: 'contents' }}>
      <ImageEditControls image={appearance?.image} canFit={appearance?.canFit} canRotate={appearance?.canRotate}
        patch={appearance && (change => void style(appearance.style(change)))}
        replace={replaceable ? () => { void submit() } : undefined}
        resultPicker={canChoose && <button type="button" aria-expanded={choosing} disabled={busy} onClick={() => setChoosing(!choosing)}>从图片成果选择</button>}
        close={onClose}>
        {choosing && canChoose && <HtmlImageResults directory={directory} busy={busy} choose={item => { void submit(item) }} />}
      </ImageEditControls>
    </fieldset> : <div className="html-preview-light-edit__heading">编辑文字</div>}
    {!imageEditable && !textEditable && <p>可以将画面位置引用到 AI 草稿。</p>}
    {textEditable && <textarea aria-label="HTML 文字" value={value} disabled={busy}
      onChange={event => onValue(event.target.value)} rows={Math.min(8, Math.max(2, value.split('\n').length))} />}
    {onStyle && target.resolved.status === 'editable' && <details className="html-preview-light-edit__properties">
      <summary>{imageEditable ? '图片尺寸' : '文字与尺寸属性'}</summary>
      {textEditable && <label>行距<input aria-label="HTML 行距" placeholder="1.5 / 24px" value={lineHeight} disabled={busy}
        onChange={event => setLineHeight(event.target.value)} /></label>}
      <label>宽度<input aria-label="HTML 内容盒宽度" placeholder={target.report.imageStyle?.width || '240px'} value={width} disabled={busy}
        onChange={event => setWidth(event.target.value)} /></label>
      {imageEditable && <label>高度<input aria-label="HTML 内容盒高度" placeholder={target.report.imageStyle?.height || '160px'} value={height} disabled={busy}
        onChange={event => setHeight(event.target.value)} /></label>}
      <button type="button" disabled={busy || (!lineHeight.trim() && !width.trim() && !height.trim())} onClick={() => {
        const size = (value: string) => /^\d+(?:\.\d+)?$/.test(value.trim()) ? value.trim() + 'px' : value.trim()
        void style({ ...(textEditable && lineHeight.trim() && { 'line-height': lineHeight.trim() }),
          ...(width.trim() && { width: size(width) }), ...(imageEditable && height.trim() && { height: size(height) }) })
      }}>应用属性</button>
    </details>}
    <div className="html-preview-light-edit__actions">
      {textEditable && <button type="button" disabled={busy || value === target.report.rawText} onClick={() => void submit()}>
        应用
      </button>}
      <HtmlTargetAiButton target={target} committed={committed} lease={lease} />
      {target.report.kind === 'text' && <button type="button" disabled={busy} onClick={onClose}>关闭</button>}
    </div>
    <DismissibleError message={issue} onDismiss={() => setIssue(null)} />
  </div>
}
