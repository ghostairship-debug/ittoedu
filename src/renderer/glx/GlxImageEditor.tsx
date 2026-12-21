import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { ProjectData } from '../../core/v2/guolingProject'
import { fileResourceMime } from '../../shared/document/fileResourceMime'
import { imageAppearance, imageStyles, uncut, type GlxImageChange } from '../../shared/workbench/glxImageDisplay'
import type { WorkspaceImageChoice } from '../../shared/workbench/imageResultsDesktop'
import { HtmlImageResults } from '../documentFiles/html/HtmlImageResults'
import { ImageEditControls, ImageEditPanel } from '../editing/image/ImageEditPanel'
import { GlxImageCrop } from './GlxImageCrop'

type Props = {
  root: RefObject<HTMLDivElement | null>
  directory?: string
  block: ProjectData['canvas']['blocks'][number]
  file: string | Uint8Array
  revision: number
  onChange(change: GlxImageChange): Promise<void>
  onSource(): void
  onClose(): void
}

export function GlxImageEditor({ root, block, file, directory, revision, onChange, onSource, onClose }: Props) {
  const [placement, setPlacement] = useState<{ anchor: DOMRect; bounds: DOMRect }>()
  const [cropping, setCropping] = useState<{ revision: number; src: string }>()
  const [choosing, setChoosing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const alive = useRef(false)
  const appearance = imageAppearance(block.image)
  const results = window.desktopAPI.imageResults
  const canChoose = window.desktopAPI.execution && results?.choices && results.readChoice
  useLayoutEffect(() => {
    const stage = root.current?.querySelector<HTMLElement>('.glx-stage')
    const element = Array.from(stage?.querySelectorAll<HTMLElement>('.glx-surface-block') ?? [])
      .find(node => node.dataset.blockId === block.id)
    if (!element || !stage) return
    alive.current = true
    const place = () => {
      const anchor = element.getBoundingClientRect()
      setPlacement(anchor.width && anchor.height ? { anchor, bounds: stage.getBoundingClientRect() } : undefined)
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
  }, [root, block.id])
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
      if (!change) {
        const asset = choice
          ? await results!.readChoice!(choice.ref, false).then(value => ({ ...value, name: '图片成果' }))
          : await window.desktopAPI.selectImage()
        if (!asset || !alive.current || root.current?.dataset.active !== 'true') return
        change = { kind: 'replace', bytes: Uint8Array.from(asset.bytes), filename: asset.name, mimeType: asset.mimeType }
      }
      await onChange(change)
      setChoosing(false)
    } catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }
  if (!placement) return null
  if (cropping) return <GlxImageCrop anchor={placement.anchor} crop={appearance.crop}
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
        {choosing && canChoose && <HtmlImageResults directory={directory ?? null} busy={busy} choose={item => void submit(undefined, item)} />}
        {typeof file === 'string' && <button type="button" onClick={onSource}>编辑 SVG 源码</button>}
        {issue && <p role="alert">{issue}</p>}
      </ImageEditControls>
    </fieldset>
  </ImageEditPanel>
}
