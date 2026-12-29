import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { ArrowLeft, Eye, Maximize2, Minimize2, PanelBottom, PanelRight, Redo2, Save, SlidersHorizontal, Sparkles, Undo2 } from 'lucide-react'
import { DismissibleError } from '../../ui/DismissibleError'
import { MediaAssistant } from '../../editing/media/MediaAssistant'
import { ImageGeneration } from '../../editing/media/ImageGeneration'
import type { MediaEditContext, MediaInput } from '../../editing/media/MediaEditContext'
import type { HtmlPreviewEditOutcome } from '../../../shared/workbench/htmlPreview'
import { expandDrawing, type Expansion } from '../media/pictureDrawing'
import { pictureFilter, type PictureLayers } from '../../../shared/html/pictureLayers'
import { htmlImageAppearance } from './htmlImageAppearance'
import { HtmlPictureCanvas, type HtmlPictureCanvasHandle } from './HtmlPictureCanvas'
import { pictureContext } from './htmlPictureAi'
import { HtmlVideoStudio } from './HtmlVideoStudio'
import type { HtmlLightEditOverlayProps } from './HtmlLightEditOverlay'
import './htmlMediaStudio.css'

interface Props extends HtmlLightEditOverlayProps {
  busy: boolean
  issue: string | null
  onIssue(message: string | null): void
  children: ReactNode
  canReplace: boolean
  preview: Record<string, string | null> | null
}

async function accepted(write: Promise<HtmlPreviewEditOutcome>) {
  const result = await write
  if (result.status === 'rejected') throw new Error(result.detail ?? '当前对象已经变化，请核对后再试。')
}

// Keep the drawing surface in original pixel coordinates. Show the page frame
// alongside it so cropping, rotation and fit are visible while moving a slider.
function Placement({ target, src, layers, showPage }: {
  target: Props['target']; src: string; layers?: PictureLayers; showPage(): void
}) {
  const { image } = htmlImageAppearance(target.report)
  const { width, height, rotation, flipX, flipY } = image
  const css = target.report.imageStyle ?? {}
  const angle = rotation * Math.PI / 180
  const c = Math.abs(Math.cos(angle)), s = Math.abs(Math.sin(angle))
  const zoom = Math.min(180 / (width * c + height * s), 105 / (width * s + height * c))
  const filter = useMemo(() => layers ? pictureFilter(layers, css, css.filter) : css.filter, [layers, css])
  if (!width || !height) return null
  return <button className="html-media-placement" type="button" title="在课件中查看" onClick={showPage}>
    <img src={src} alt="课件显示效果" draggable={false} style={{
      width, height, filter, opacity: css.opacity, clipPath: css['clip-path'],
      maskImage: css['mask-image'], maskComposite: css['mask-composite'] as CSSProperties['maskComposite'],
      borderRadius: css['border-radius'] ?? css['border-top-left-radius'], boxShadow: css['box-shadow'],
      outline: css.outline ?? [css['outline-width'], css['outline-style'], css['outline-color']].join(' '), outlineOffset: css['outline-offset'],
      objectFit: image.fit === 'stretch' ? 'fill' : image.fit, objectPosition: (image.focusX ?? .5) * 100 + '% ' + (image.focusY ?? .5) * 100 + '%',
      transform: 'translate(-50%, -50%) rotate(' + rotation + 'deg) scale(' + (flipX ? -zoom : zoom) + ', ' + (flipY ? -zoom : zoom) + ')',
    }} />
  </button>
}

export function HtmlMediaStudio({ target, committed, onLayers, onImage, onVideo, onHotspots, onStyle, onSvg, onIssue,
  issue, busy, onClose, onUndo, onRedo, onSave, children, pageLabel, pageText, canReplace, preview }: Props) {
  const { report, resolved } = target
  const locator = resolved.status === 'editable' ? resolved.locator : undefined
  const { revision, documentId } = committed
  const video = report.video
  const course = [pageLabel, pageText].filter(Boolean).join('\n')
  const src = (video ? locator?.videoSource ?? video.currentSrc : locator?.pictureSource ?? report.pictureSource)
    || (/^data:(?:image|video)\//.test(report.rawText) ? report.rawText : '')
  const original = locator?.originalPictureSource ?? report.originalPictureSource
  const canvas = useRef<HtmlPictureCanvasHandle>(null)
  const [selectedId, setSelection] = useState<string>()
  const [mask, setMask] = useState({ hasMask: false, maskVersion: 0 })
  const [videoContext, setVideoContext] = useState<MediaEditContext | null>(null)
  const [ai, showAi] = useState(true)
  const [tools, showTools] = useState(true)
  const [generation, setGeneration] = useState(false)
  const [prompt, setPrompt] = useState('')
  const [bottom, setBottom] = useState(false)
  const [size, setSize] = useState({ right: 302, bottom: 250 })
  const [maximized, setMaximized] = useState(false)
  const [peeking, setPeeking] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  const [narrow, setNarrow] = useState(false)
  useLayoutEffect(() => {
    const node = panel.current!
    const observer = new ResizeObserver(() => setNarrow(node.clientWidth < 950))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  const isBottom = bottom || narrow
  const aiSize = isBottom ? size.bottom : size.right
  const resize = (pixels: number) => setSize(old => isBottom
    ? { ...old, bottom: Math.max(165, pixels) } : { ...old, right: Math.max(260, pixels) })
  const context = video ? videoContext : onLayers ? pictureContext({
    target, revision, documentId, course, canvas: () => canvas.current, selectedId, ...mask, onLayers, onStyle, onSvg, onHotspots,
    onGenerate: canReplace ? text => { setPrompt(text); setGeneration(true); showAi(true) } : undefined,
  }) : null
  const error = (e: unknown) => onIssue(e instanceof Error ? e.message : String(e))
  const applyGenerated = async (image: MediaInput, expansion?: Expansion) => {
    const board = locator?.pictureLayers
    const layers = expansion && board ? expandDrawing(board, { type: 'image.expand', ...expansion, fill: 'background', color: '#ffffff' }).board : undefined
    await accepted(onImage({ ...image, layers }))
  }
  const display = preview ? { ...target, report: { ...report, imageStyle: Object.fromEntries(
    Object.entries({ ...report.imageStyle, ...preview }).filter((entry): entry is [string,string] => entry[1] !== null),
  ) } } : target
  const css = display.report.imageStyle ?? {}
  const appearance = { '--media-filter': css.filter || 'none', '--media-opacity': css.opacity ?? 1 } as CSSProperties
  const canGenerate = canReplace && !video
  const dockLabel = narrow ? '窗口加宽后可以将对话移到右侧' : isBottom ? '将对话移到右侧' : '将对话移到底部'
  return <div ref={panel} className="html-media-studio" data-max={maximized} data-peek={peeking} data-bottom={isBottom}
    style={{ '--assistant-size': aiSize + 'px' } as CSSProperties}
    onKeyDown={event => {
      if (peeking && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setPeeking(false) }
    }}>
    <header className="html-media-bar">
      <button type="button" onClick={onClose} disabled={busy}><ArrowLeft />返回课件</button>
      <strong>{video ? '视频编辑' : '图片编辑'}</strong>
      <span className="html-media-page" title={pageLabel}>{pageLabel}</span>
      <button type="button" title="撤销 · Ctrl+Z" aria-label="撤销" disabled={busy || !onUndo || !committed.undoDepth} onClick={onUndo}><Undo2 /></button>
      <button type="button" title="重做 · Ctrl+Y" aria-label="重做" disabled={busy || !onRedo || !committed.redoDepth} onClick={onRedo}><Redo2 /></button>
      {onSave && <button type="button" onClick={onSave} disabled={busy || committed.saving || !committed.dirty}><Save />
        {committed.saving ? '保存中' : committed.dirty ? '保存' : '已保存'}</button>}
      <button type="button" onClick={() => setPeeking(true)} title="在课件中查看显示效果"><Eye />查看课件</button>
      <button type="button" aria-pressed={tools} onClick={() => showTools(!tools)}><SlidersHorizontal />属性</button>
      <button type="button" aria-pressed={ai} onClick={() => showAi(!ai)}><Sparkles />果铃 AI</button>
      {ai && <button type="button" title={dockLabel} aria-label={dockLabel} disabled={narrow} onClick={() => setBottom(!bottom)}>
        {isBottom ? <PanelRight /> : <PanelBottom />}</button>}
      <button type="button" title={maximized ? '还原窗口' : '最大化'} aria-label={maximized ? '还原窗口' : '最大化'} onClick={() => setMaximized(!maximized)}>
        {maximized ? <Minimize2 /> : <Maximize2 />}</button>
      <button type="button" className="image-edit-panel__done" onClick={onClose} disabled={busy}>完成</button>
    </header>
    <div className="html-media-layout" data-assistant={ai}>
      <div className="html-media-work">
        <div className="html-media-main" style={appearance}>
          {video && onVideo ? <HtmlVideoStudio src={src} poster={locator?.videoPoster ?? video.posterSrc}
              target={display}
              revision={revision} onChange={onVideo} busy={busy} onContext={setVideoContext} />
            : src && onLayers ? <HtmlPictureCanvas ref={canvas} src={src} originalSrc={original} layers={locator?.pictureLayers}
              disabled={busy} onError={onIssue} onMask={(hasMask, maskVersion) => setMask({ hasMask, maskVersion })} onSelection={setSelection}
              onLayers={layers => void accepted(onLayers(layers)).catch(error)}
              onImage={(image, layers) => accepted(onImage({ ...image, layers }))} />
            : <div className="html-media-empty">{canReplace ? '请选择替换图片，或使用 AI 生成新图。' : '可在属性中调整显示效果，点击查看课件核对。'}</div>}
        </div>
        <aside className="html-media-inspector image-edit-panel" aria-label="显示与替换" hidden={!tools}>
          <strong>课件中的显示与替换</strong>
          {!video && src && <Placement target={display} src={src} layers={locator?.pictureLayers} showPage={() => setPeeking(true)} />}
          {children}
        </aside>
      </div>
      <div className="html-media-divider" role="separator" tabIndex={ai ? 0 : -1} hidden={!ai}
        aria-label="调整 AI 对话大小" aria-orientation={isBottom ? 'horizontal' : 'vertical'}
        onPointerDown={e => { if (e.button === 0) { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId) } }}
        onPointerMove={e => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
          const bounds = panel.current!.getBoundingClientRect()
          resize(isBottom ? bounds.bottom - e.clientY : bounds.right - e.clientX)
        }}
        onKeyDown={e => {
          if (!e.key.startsWith('Arrow')) return
          e.preventDefault(); e.stopPropagation()
          resize(aiSize + (e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? 20 : -20))
        }} />
      <aside className="html-media-ai" hidden={!ai} aria-label="素材 AI 助手">
        {canGenerate && <div className="html-media-tabs">
          <button type="button" aria-pressed={!generation} onClick={() => setGeneration(false)}>对话修改</button>
          <button type="button" aria-pressed={generation} onClick={() => setGeneration(true)}>AI 生图与重绘</button>
        </div>}
        <div hidden={canGenerate && generation} className="html-media-chat">
          {context ? <MediaAssistant context={context} suggestions={video
            ? ['听写这段原声并添加字幕', '翻译所选字幕', '剪掉片段中的静音', '提取精彩片段并说明理由']
            : [...(report.hotspots?.length ? ['按新图对齐答题热区，保留答题逻辑'] : []), '给重点加文字标注', '改善亮度和对比度']} />
            : <p>载入素材并选择片段后，可以在这里和 AI 一起修改。</p>}
        </div>
        {canGenerate && context && <div hidden={!generation} className="html-media-generate">
          <ImageGeneration documentId={documentId} label={context.label} version={context.version} context={course} initialPrompt={prompt}
            disabled={busy} snapshot={async () => {
              if (!canvas.current) throw new Error('尚未载入底图，可选择按课件生成。')
              return canvas.current.snapshot({ baseOnly: true })
            }} onApply={applyGenerated} />
        </div>}
      </aside>
    </div>
    <DismissibleError className="html-media-issue" message={issue} onDismiss={() => onIssue(null)} />
    {peeking && <button type="button" className="html-media-return" onClick={() => setPeeking(false)}>返回{video ? '视频' : '图片'}编辑</button>}
  </div>
}
