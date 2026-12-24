import { DismissibleError } from '../ui/DismissibleError'
import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { blockOnPage, blockVisibleForReader, type ProjectData } from '../../core/v2/guolingProject'
import { fileResourceMime } from '../../shared/document/fileResourceMime'
import { blockScale } from '../../shared/workbench/glxBlockDisplay'
import { imageAppearance, imageStyles, uncut, type GlxImageChange } from '../../shared/workbench/glxImageDisplay'
import type { WorkspaceImageChoice } from '../../shared/workbench/imageResultsDesktop'
import { HtmlImageResults } from '../documentFiles/html/HtmlImageResults'
import { ImageEditControls, ImageEditPanel, ImageNumber } from '../editing/image/ImageEditPanel'
import { GlxImageCrop } from './GlxImageCrop'
import { GlxSvgEditor, type SvgEditing } from './GlxSvgEditor'
import { isolateInScene } from './glxSceneEdits'
import { surfaceRotation } from './glxSurfaceGeometry'
import { dragImageChoice, readImageChoice } from './glxImageTransfer'

type Props = SvgEditing & {
  stateId?: string
  onIsolate?(blockId: string): void
  root: RefObject<HTMLDivElement | null>
  directory?: string
  block: ProjectData['canvas']['blocks'][number]
  project?: ProjectData
  file: string | Uint8Array
  revision: number
  onChange(change: GlxImageChange, blockId: string, replaceShared?: boolean): Promise<void>
  onSource(): void
  onClose(): void
}

type SafeAreas = NonNullable<ReturnType<typeof imageAppearance>['safeAreas']>

function SafeAreasEditor({ areas, change }: { areas: SafeAreas; change(next: SafeAreas): void }) {
  return <details className="glx-image-safe-areas"><summary>图片安全区（{areas.length}）</summary>
    <small>仅在编辑图片时显示，成品中不可见。</small>
    {areas.map((area, i) => {
      const title = '安全区 ' + (i + 1)
      const update = (patch: Partial<SafeAreas[number]>) => change(areas.map((a, j) => i === j ? { ...a, ...patch } : a))
      return <div key={i} role="group" aria-label={title}>
        <label>名称<input aria-label={title + ' 名称'} key={area.label} defaultValue={area.label}
          onBlur={event => {
            if (event.target.value !== area.label) update({ label: event.target.value })
          }}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.blur() }
          }} /></label>
        {([['x', '左侧', 'width'], ['y', '顶部', 'height'], ['width', '宽度', 'x'], ['height', '高度', 'y']] as const)
          .map(([key, label, other]) => <ImageNumber key={key} label={label + '（%）'} value={area[key] * 100}
            min={key === 'x' || key === 'y' ? 0 : 1} max={(1 - area[other]) * 100}
            onCommit={v => update({ [key]: v / 100 })} />)}
        <button type="button" aria-label={'删除' + title} onClick={() => change(areas.filter((_, j) => i !== j))}>删除安全区</button>
      </div>
    })}
    <button type="button" disabled={areas.length >= 16} onClick={() => change([
      ...areas, { label: '安全区 ' + (areas.length + 1), x: .1, y: .1, width: .8, height: .8 },
    ])}>添加安全区</button>
  </details>
}

export function GlxImageEditor({ root, block, file, project, directory, revision, onChange, onSource, onClose, stateId, onIsolate, ...svg }: Props) {
  const [placement, setPlacement] = useState<{ anchor: DOMRect; bounds: DOMRect; rotation: number; element: HTMLElement }>()
  const [imageTools, setImageTools] = useState(false)
  const [cropping, setCropping] = useState<{ revision: number; src: string }>()
  const [choosing, setChoosing] = useState(false)
  const [sharedPath, setSharedPath] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const alive = useRef(false)
  const appearance = imageAppearance(block.image)
  const placements = project?.canvas.blocks.filter(item => item.path === block.path) ?? [block]
  const editable = placements.filter(item => !item.locked)
  const together = editable.length > 1 && sharedPath === block.path
  const affected = together ? editable : [block]
  const pages = project?.deck.pages.filter(p => affected.some(item => blockOnPage(item, p.id)))
  const branches = project?.canvas.states.filter(s => affected.some(item =>
    blockOnPage(item, s.pageId) && blockVisibleForReader(item, s)))
  const scene = branches?.find(s => s.pageId === block.pageId && (stateId ? s.id === stateId : s.initial))
  const isolated = block.stepSourceId && branches?.length === 1 && !together
  async function isolate() {
    if (busy || !project || !scene || !svg.onWrite || !onIsolate) return
    setBusy(true)
    try {
      const { id, operations } = isolateInScene(project, scene, block)
      await svg.onWrite([], revision, operations)
      onIsolate(id)
    } catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }
  const results = window.desktopAPI.imageResults
  const canChoose = window.desktopAPI.execution && results?.choices && results.readChoice
  useLayoutEffect(() => {
    const stage = root.current?.querySelector<HTMLElement>('.glx-stage')
    const element = Array.from(stage?.querySelectorAll<HTMLElement>('.glx-surface-block') ?? [])
      .find(node => node.dataset.blockId === block.id && !node.closest('[hidden]'))
    if (!element || !stage) return
    alive.current = true
    const place = () => {
      const anchor = element.getBoundingClientRect()
      setPlacement(anchor.width && anchor.height ? { anchor, bounds: stage.getBoundingClientRect(), rotation: surfaceRotation(element), element } : undefined)
    }
    place()
    const resize = new ResizeObserver(place)
    resize.observe(stage)
    resize.observe(element)
    const observer = new MutationObserver(place)
    const world = element.closest('.glx-surface-world')
    if (world) observer.observe(world, { attributes: true, attributeFilter: ['style'] })
    observer.observe(element, { attributes: true, attributeFilter: ['hidden', 'style'] })
    return () => { alive.current = false; resize.disconnect(); observer.disconnect() }
  }, [root, block.id, revision])
  useLayoutEffect(() => {
    if (!cropping) return
    if (revision !== cropping.revision) {
      setCropping(undefined)
      setIssue('工程已改变，请重新裁剪。')
    }
    return () => URL.revokeObjectURL(cropping.src)
  }, [cropping, revision])
  const imageElement = placement?.element
  useLayoutEffect(() => {
    if (!cropping || !imageElement) return
    // A translucent source or feathered edge must not reveal a second copy underneath the preview.
    imageElement.classList.add('glx-image-cropping')
    return () => imageElement.classList.remove('glx-image-cropping')
  }, [cropping, imageElement])
  async function submit(change?: GlxImageChange, choice?: WorkspaceImageChoice) {
    if (busy) return
    setBusy(true)
    setIssue('')
    try {
      if (choice) change = await readImageChoice(choice.ref)
      if (!change) {
        const asset = await window.desktopAPI.selectImage()
        if (!asset) return
        change = { kind: 'replace', bytes: Uint8Array.from(asset.bytes), filename: asset.name, mimeType: asset.mimeType }
      }
      if (!alive.current || root.current?.dataset.active !== 'true') return
      await onChange(change, block.id, change.kind === 'replace' && together)
      if (change.kind === 'replace') setSharedPath(undefined)
      setChoosing(false)
    } catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }
  const canDraw = svg.onWrite && project && typeof file === 'string' && /\.svg$/i.test(block.path)
  if (canDraw && !imageTools) return <GlxSvgEditor {...svg} block={block} source={file} project={project}
    revision={revision} onClose={onClose} onImage={() => setImageTools(true)} />
  if (!placement) return null
  const guides = appearance.safeAreas?.map(({ label, x, y, width, height }, i) =>
    <div key={i} aria-hidden className="glx-image-safe-guide"
      style={{ left: x * 100 + '%', top: y * 100 + '%', width: width * 100 + '%', height: height * 100 + '%' }}>
      <span>{label}</span>
    </div>)
  if (cropping) return <GlxImageCrop anchor={placement.anchor} crop={appearance.crop}
    frame={block.frame} rotation={placement.rotation} guides={guides}
    onCancel={() => setCropping(undefined)}
    onApply={crop => {
      setCropping(undefined)
      if (crop !== appearance.crop && (Object.keys(crop) as (keyof typeof crop)[]).some(key => crop[key] !== appearance.crop[key]))
        void submit({ kind: 'crop', crop })
    }}
    renderPreview={(crop, w, h, zoom) => {
      const scale = blockScale(block, { w, h })
      const { clip, image } = imageStyles({ w, h }, { ...appearance, crop })
      return <div style={{ width: w, height: h, transform: 'scale(' + zoom + ')', transformOrigin: '0 0' }}>
        <div style={{ ...clip, ...scale }}><img alt="" draggable={false} src={cropping.src} style={image} /></div>
      </div>
    }}
    renderWhole={(width, height) => {
      const { clip, image } = imageStyles({ w: width, h: height }, { ...appearance, crop: uncut, cornerRadius: 0,
        filters: { ...appearance.filters, feather: 0 } })
      return <div style={clip}><img alt="" draggable={false} src={cropping.src} style={image} /></div>
    }} />
  return <ImageEditPanel {...placement} close={onClose}>
    {guides && createPortal(guides, placement.element)}
    <fieldset className="image-edit-panel" disabled={busy} style={{ display: 'contents' }}>
      <ImageEditControls image={{ ...appearance, width: block.frame.w, height: block.frame.h }}
        patch={patch => void submit({ kind: 'display', patch })}
        close={onClose} replace={() => void submit()}
        crop={() => {
          const type = /\.avif$/i.test(block.path) ? 'image/avif' : fileResourceMime(block.path)
          const blob = new Blob([typeof file === 'string' ? file : Uint8Array.from(file)], { type })
          setCropping({ revision, src: URL.createObjectURL(blob) })
        }}
        resultPicker={canChoose && <button type="button" aria-expanded={choosing} onClick={() => setChoosing(!choosing)}>从图片成果选择</button>}>
        <div className="glx-image-scope">
          <small title={block.path}>{block.name || block.path.split('/').pop()}</small>
          {scene && !block.groupId && !block.global && !block.locked && svg.onWrite && onIsolate && !together &&
            (isolated ? <small>仅本步 · {scene.name}</small> :
              <button type="button" onClick={isolate} title="位置、大小、换图和裁剪将独立于其他步骤">仅本步使用独立副本</button>)}
          {editable.length > 1 && <label><input type="checkbox" checked={together}
            onChange={event => setSharedPath(event.target.checked ? block.path : undefined)} />
            同时替换共享图片（{editable.length} 处）</label>}
          <small title={[...pages?.map(page => page.title) ?? [], ...branches?.map(b => b.name) ?? []].join('、')}>
            {together ? '替换 ' + editable.length + ' 个放置' : block.global ? '替换此全局放置' : '只替换此处'}
            {pages && pages.length > 1 && ' · 影响 ' + pages.length + ' 页'}
            {branches && branches.length > 1 && ' · ' + branches.length + ' 个画面'}
            {placements.length > editable.length && ' · 跳过已锁定项'}
            {placements.length > 1 && ' · 保留原文件'}
          </small>
        </div>
        {choosing && canChoose && <HtmlImageResults directory={directory ?? null} busy={busy}
          dragChoice={dragImageChoice} choose={item => void submit(undefined, item)} />}
        <SafeAreasEditor areas={appearance.safeAreas ?? []}
          change={safeAreas => void submit({ kind: 'display', patch: { safeAreas } })} />
        <label>替代文字<input type="text" aria-label="图片替代文字" key={appearance.alt ?? ''} defaultValue={appearance.alt ?? ''}
          onBlur={event => {
            const alt = event.currentTarget.value
            if (alt !== (appearance.alt ?? '')) void submit({ kind: 'display', patch: { alt } })
          }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() }
            if (event.key === 'Escape') { event.stopPropagation(); event.currentTarget.value = appearance.alt ?? ''; event.currentTarget.blur() }
          }} /></label>
        {canDraw && <button type="button" onClick={() => setImageTools(false)}>编辑图形</button>}
        {typeof file === 'string' && <button type="button" onClick={onSource}>编辑 SVG 源码</button>}
        <DismissibleError message={issue} onDismiss={() => setIssue('')} />
      </ImageEditControls>
    </fieldset>
  </ImageEditPanel>
}
