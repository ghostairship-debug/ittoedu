import { useLayoutEffect, useMemo, useState, type ReactNode, type RefObject } from 'react'
import type { ProjectData } from '../../core/v2/guolingProject'
import type { GlxBindingSeed } from './GlxBindingsDialog'
import { connectedReading } from './GlxBindingsHtml'
import { CodeXml, Focus, ImagePlus, Layers, MousePointerClick, Play, Pencil, Sparkles, Table2 } from 'lucide-react'
import { QuickBarButton, QuickBarLabel, QuickBarPopoverButton, QuickBarSeparator, SelectionQuickBar } from '../editing/quickbar/SelectionQuickBar'
import { unionBoxes, type QuickBarBounds, type QuickBarRect } from '../editing/quickbar/placeQuickBar'
import { liveImageField, type EditorHit } from './glxSourceEditing'
import { canPickRecord, effectiveTextField, type InlinePlacement } from './glxInlineTarget'
import { programArea } from './glxProgramPoint'
import { programMedia } from './glxProgramMedia'

// Both text editors render their bars into document.body. The inspector
// narrows the tools without resizing the artwork underneath it.
export function watchGlxToolBounds(viewport: Element, resize: ResizeObserver) {
  const tools = viewport.parentElement?.querySelector(':scope > .glx-surface-controls > .glx-surface-tools')
  resize.observe(viewport)
  if (tools) resize.observe(tools)
  return (): QuickBarBounds => {
    const { left, top, right, bottom } = viewport.getBoundingClientRect()
    return { left, top, bottom, right: tools ? Math.min(right, tools.getBoundingClientRect().right) : right }
  }
}

export function GlxInlineBar({ anchor, label, hit, children, suspended }: {
  anchor: RefObject<HTMLElement | null>; label: string; hit: EditorHit; children: ReactNode; suspended?: boolean
}) {
  const [box, setBox] = useState<{ anchor: DOMRect; bounds: QuickBarBounds; avoid?: QuickBarRect }>()
  useLayoutEffect(() => {
    const node = anchor.current, viewport = node?.closest<HTMLElement>('.glx-surface-viewport')
    if (!node || !viewport) return
    const host = node.closest('.glx-live-host')
    const sheet = viewport.closest('.glx-sheet')
    const panel = sheet?.querySelector<HTMLElement>(':scope > .glx-behavior-host')
    const measure = () => {
      const anchor = node.getBoundingClientRect()
      // The first press can open the behavior inspector. Keep the second
      // press and the resize/rotation handles in the same hit plane.
      if (sheet && panel) {
        const area = sheet.getBoundingClientRect()
        const width = panel.offsetWidth, height = panel.offsetHeight
        const overlaps = anchor.right + 48 > area.right - width - 12 && anchor.top - 21 < area.top + height + 12
        const dock = !overlaps ? '' : anchor.bottom + 21 < area.bottom - height - 12 ? 'bottom' : 'left'
        if (panel.dataset.dock !== dock) panel.dataset.dock = dock
      }
      // The toolbar lives in a body portal. Give it the same on-screen
      // clearance as the handles of the path under this selection.
      const points = host?.querySelectorAll(':scope > .glx-time-path circle:is([data-point], [data-percent])')
      const avoid = points?.length ? unionBoxes([anchor, ...Array.from(points, p => p.getBoundingClientRect())]) : undefined
      setBox({ anchor, bounds: readBounds(), avoid: avoid ? { ...avoid, left: anchor.left } : undefined })
    }
    const resize = new ResizeObserver(measure), move = new MutationObserver(measure)
    const readBounds = watchGlxToolBounds(viewport, resize)
    resize.observe(node)
    if (panel) resize.observe(panel)
    for (let element = node.parentElement; element && element !== viewport; element = element.parentElement)
      move.observe(element, element === host
        ? { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'cx', 'cy', 'transform'] }
        : { attributes: true, attributeFilter: ['style'] })
    measure()
    return () => {
      resize.disconnect()
      move.disconnect()
      if (panel) delete panel.dataset.dock
    }
  }, [anchor, hit])
  if (!box?.anchor.width || box.anchor.right < box.bounds.left || box.anchor.left > box.bounds.right ||
      box.anchor.top > box.bounds.bottom || box.anchor.bottom < box.bounds.top) return null
  return <SelectionQuickBar {...box} label={label} selectionKey={String(hit.request)}
    suspended={suspended}>{children}</SelectionQuickBar>
}

export function GlxInlineActions({ anchor, hit, placement, sharedCount, onText, onImage, onCandidate, onAsk, onBehavior,
  onSelectWhole, onOpen, project, onBindings, onTable, onMedia }: {
  onMedia?(file: string): void
  onTable?(): void
  project?: ProjectData; onBindings?(seed: GlxBindingSeed): void
  anchor: RefObject<HTMLElement | null>; hit: EditorHit; placement: InlinePlacement; sharedCount: number
  onText(): void; onImage(all?: boolean): void; onCandidate(index: number): void; onOpen(): void
  onAsk?: () => void; onBehavior?: (mode: 'action' | 'animation') => void; onSelectWhole?: () => void
}) {
  const image = hit.path.at(-1)?.name === 'img'
  const media = useMemo(() => project && programMedia(project, placement.path, placement.source, hit),
    [project, placement.path, placement.source, hit])
  const canChangeImage = useMemo(() => image && (hit.imageIndex !== undefined ||
    !!liveImageField(placement.source, hit)), [image, placement.source, hit])
  const textAction = useMemo(() => {
    if (!hit.text || image || hit.latex !== undefined) return
    const target = effectiveTextField(placement.path, placement.source, project?.files ?? {}, hit)
    if (target.field) return 'edit'
    if (canPickRecord(hit)) return 'inspect'
  }, [image, placement.path, placement.source, project?.files, hit])
  const reading = useMemo(() => project && connectedReading(project, placement.path, hit), [project, placement.path, hit])
  return <GlxInlineBar anchor={anchor} hit={hit} label="网页对象工具">
    {hit.artwork && <QuickBarLabel>{hit.artwork}</QuickBarLabel>}
    {hit.candidates && hit.candidates.length > 1 ? <QuickBarPopoverButton label="选择重叠对象"
      text={hit.coverage === 'transparent' ? '透明区域' : hit.coverage === 'overlap' ? '重叠 ' + hit.candidates.length : '选择层级'} icon={<Layers size={14} />}>
      {close => <div className="glx-inline-list">{hit.candidates?.map(item =>
        <button type="button" key={item.index} onClick={() => { close(); onCandidate(item.index) }}>
          <span>{item.name === 'g' ? '图组' : item.name === 'svg' ? '整图' : item.name === 'button' ? '按钮' : item.name}</span>{item.label}</button>)}</div>}
    </QuickBarPopoverButton> : hit.coverage === 'transparent' && <QuickBarLabel>透明区域</QuickBarLabel>}
    {sharedCount > 1 && <QuickBarLabel>共用 {sharedCount} 处</QuickBarLabel>}
    {programArea(hit) && <QuickBarLabel>{hit.canvasRow ? '拖边框移动整体，拖图形预览移动' : '拖动移动，按住 Alt 拖动指给 AI'}</QuickBarLabel>}
    {canChangeImage && (hit.rendition === undefined
      ? <QuickBarButton label="替换图片" icon={<ImagePlus size={14} />} text="换图" onClick={() => onImage()} />
      : <QuickBarPopoverButton label="替换图片" text="换图" icon={<ImagePlus size={14} />}>
        {close => <div className="glx-inline-list">
          <button type="button" disabled={!hit.rendition} onClick={() => { close(); onImage() }}>
            {hit.rendition ? '换当前图源' : '当前图源不唯一'}</button>
          <button type="button" onClick={() => { close(); onImage(true) }}>换全部尺寸</button>
        </div>}
      </QuickBarPopoverButton>)}
    {image && !canChangeImage && <QuickBarLabel>图片由程序生成</QuickBarLabel>}
    {media && onMedia && <QuickBarPopoverButton label="替换网页媒体源" text="换源" icon={<Play size={14} />}>
      {close => <div className="glx-inline-list">{media.files.length ? media.files.map(file =>
        <button type="button" key={file} onClick={() => { close(); onMedia(file) }}>{file}</button>)
        : <small>请先将同类音视频加入工程。</small>}</div>}
    </QuickBarPopoverButton>}
    {reading && onBindings && <QuickBarButton label={'查看原格 ' + reading.label} text={reading.label}
      icon={<Focus size={14} />} onClick={() => onBindings({ ...reading.seed, blockId: placement.blockId })} />}
    {textAction && !(reading?.redirect && onBindings) && (textAction === 'edit'
      ? <QuickBarButton label="编辑文字" text="文字" icon={<Pencil size={13} />} onClick={onText} />
      : <QuickBarButton label="查看文字来源" text="来源" icon={<CodeXml size={13} />} onClick={onText} />)}
    {onTable && hit.path.some(step => step.name === 'table') &&
      <QuickBarButton label="编辑表格" text="表格" icon={<Table2 size={14} />} onClick={onTable} />}
    {onBehavior && <QuickBarButton label="互动" text="互动" icon={<MousePointerClick size={14} />} onClick={() => onBehavior('action')} />}
    {onBehavior && <QuickBarButton label="动画" text="动画" icon={<Play size={14} />} onClick={() => onBehavior('animation')} />}
    {onAsk && <QuickBarButton label="引用到 AI" text="AI" icon={<Sparkles size={14} />} onClick={onAsk} />}
    <QuickBarSeparator />
    {placement.blockId && onSelectWhole &&
      <QuickBarButton label="选择整件" icon={<Focus size={14} />} onClick={onSelectWhole} />}
    <QuickBarButton label="查看原件与源码" text={hit.path.some(step => step.name === 'svg') ? '图形' : undefined}
      icon={<CodeXml size={15} />} onClick={onOpen} />
  </GlxInlineBar>
}
