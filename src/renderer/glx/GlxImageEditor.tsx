import { DismissibleError } from '../ui/DismissibleError'
import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { blockOnPage, blockVisibleForReader, type ProjectData } from '../../core/v2/guolingProject'
import { fileResourceMime } from '../../shared/document/fileResourceMime'
import { imageAppearance, imageStyles, uncut, type GlxImageChange } from '../../shared/workbench/glxImageDisplay'
import type { WorkspaceImageChoice } from '../../shared/workbench/imageResultsDesktop'
import { HtmlImageResults } from '../documentFiles/html/HtmlImageResults'
import { ImageEditControls, ImageEditPanel } from '../editing/image/ImageEditPanel'
import { GlxImageCrop } from './GlxImageCrop'
import { GlxSvgEditor, type SvgEditing } from './GlxSvgEditor'
import { surfaceRotation } from './glxSurfaceGeometry'
import { dragImageChoice, readImageChoice } from './glxImageTransfer'

type Props = SvgEditing & {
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

export function GlxImageEditor({ root, block, file, project, directory, revision, onChange, onSource, onClose, ...svg }: Props) {
  const [placement, setPlacement] = useState<{ anchor: DOMRect; bounds: DOMRect; rotation: number }>()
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
      setPlacement(anchor.width && anchor.height ? { anchor, bounds: stage.getBoundingClientRect(), rotation: surfaceRotation(element) } : undefined)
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
  if (cropping) return <GlxImageCrop anchor={placement.anchor} crop={appearance.crop}
    frame={block.frame} rotation={placement.rotation}
    onCancel={() => setCropping(undefined)}
    onApply={crop => {
      setCropping(undefined)
      if (crop !== appearance.crop && (Object.keys(crop) as (keyof typeof crop)[]).some(key => crop[key] !== appearance.crop[key]))
        void submit({ kind: 'crop', crop })
    }}
    renderWhole={(width, height) => {
      const { clip, image } = imageStyles({ w: width, h: height }, { ...appearance, crop: uncut })
      return <div style={clip}><img alt="" draggable={false} src={cropping.src} style={image} /></div>
    }} />
  return <ImageEditPanel {...placement} close={onClose}>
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
        {appearance.fit === 'cover' && <label>填充焦点<select aria-label="填充焦点"
          value={`${appearance.focusX ?? .5},${appearance.focusY ?? .5}`}
          onChange={event => {
            const [focusX, focusY] = event.target.value.split(',').map(Number)
            void submit({ kind: 'display', patch: { focusX, focusY } })
          }}>
          {['左上', '上方', '右上', '左侧', '居中', '右侧', '左下', '下方', '右下'].map((label, i) =>
            <option key={label} value={`${(i % 3) / 2},${Math.floor(i / 3) / 2}`}>{label}</option>)}
        </select></label>}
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
