import { useEffect, useRef, useState } from 'react'
import { ImagePlus, Scaling } from 'lucide-react'
import { RibbonButton, RibbonGroup, RibbonRow } from './OfficeRibbon'
import { wordImageSize, type DocxAdvancedEdit, type DocxInlineImage } from '../../../shared/workbench/docxAdvancedEditing'

export async function readWordImageFile(file: File): Promise<Omit<Extract<DocxAdvancedEdit, { type: 'insertImage' }>, 'type' | 'after'>> {
  if (file.size > 5 * 1024 * 1024 || !['image/png', 'image/jpeg'].includes(file.type)) throw new Error('请选择不超过 5 MB 的 PNG 或 JPEG 图片。')
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 16384) binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384))
  const base64 = btoa(binary), dataUrl = `data:${file.type};base64,${base64}`
  const dimensions = await new Promise<{ width: number; height: number }>((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight })
    image.onerror = () => reject(new Error('图片无法读取，请选择有效的 PNG 或 JPEG 文件。'))
    image.src = dataUrl
  })
  if (!dimensions.width || !dimensions.height) throw new Error('图片没有有效尺寸。')
  return { name: file.name.slice(0, 200) || '图片', mime: file.type as 'image/png' | 'image/jpeg', base64, ...wordImageSize(dimensions), alt: file.name }
}

export function WordImageControls({ images, selectedImage, busy, onSelect, onInsert, onError }: {
  images: DocxInlineImage[]; selectedImage: number | null; busy: boolean; onSelect(index: number): void;
  onInsert(image: Awaited<ReturnType<typeof readWordImageFile>>): Promise<void>;
  onError(message: string): void;
}) {
  const fileInput = useRef<HTMLInputElement>(null)
  const mounted = useRef(true), readVersion = useRef(0)
  const [loading, setLoading] = useState(false)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; readVersion.current++ } }, [])
  async function insert(file?: File) {
    if (!file) return
    const version = ++readVersion.current, current = () => mounted.current && version === readVersion.current
    setLoading(true)
    try { const image = await readWordImageFile(file); if (current()) await onInsert(image) } catch (error) { if (current()) onError(error instanceof Error ? error.message : String(error)) }
    finally { if (current()) { setLoading(false); if (fileInput.current) fileInput.current.value = '' } }
  }
  return <RibbonGroup label="图片" toolbarLabel="Word 图片操作">
    <input ref={fileInput} type="file" aria-label="插入图片文件" accept="image/png,image/jpeg" hidden disabled={busy || loading} onChange={event => void insert(event.target.files?.[0])} />
    <RibbonButton icon={ImagePlus} label={loading ? '正在读取图片…' : '插入图片'} caption={loading ? '读取中' : '本地图片'}
      disabled={busy || loading} onClick={() => fileInput.current?.click()} />
    <select aria-label="文档图片" title="定位文档中的图片" value={selectedImage ?? ''} disabled={busy || !images.length}
      onChange={event => { if (event.target.value !== '') onSelect(Number(event.target.value)) }}>
      <option value="">选择文档图片</option>{images.map(image => <option key={image.index} value={image.index}>{image.name}</option>)}
    </select>
  </RibbonGroup>
}

export function WordImageSizeControls({ selected, busy, onResize }: {
  selected: DocxInlineImage; busy: boolean
  onResize(image: number, width: number, height: number, alt?: string): Promise<boolean>
}) {
  const [widthInput, setWidth] = useState(String(selected.width)), [heightInput, setHeight] = useState(String(selected.height))
  const [ratio, setRatio] = useState<number | null>(selected.width / selected.height), [alt, setAlt] = useState(selected.alt ?? '')
  const width = Number(widthInput), height = Number(heightInput)
  const valid = width >= 1 && width <= 558.8 && height >= 1 && height <= 558.8
  useEffect(() => {
    setWidth(String(selected.width)); setHeight(String(selected.height)); setAlt(selected.alt ?? '')
    setRatio(current => current === null ? null : selected.width / selected.height)
  }, [selected.index, selected.width, selected.height, selected.alt])
  function changeWidth(value: string) {
    setWidth(value)
    if (ratio && value) setHeight(String(Math.round(Number(value) / ratio * 100) / 100))
  }
  function changeHeight(value: string) {
    setHeight(value)
    if (ratio && value) setWidth(String(Math.round(Number(value) * ratio * 100) / 100))
  }
  return <>
    <RibbonGroup label="尺寸（毫米）">
      <RibbonRow><label className="office-word-number-field">宽度<input aria-label="图片宽（毫米）" type="number" min="1" max="558.8" step="0.1" disabled={busy} value={widthInput} onChange={event => changeWidth(event.target.value)} /></label></RibbonRow>
      <RibbonRow><label className="office-word-number-field">高度<input aria-label="图片高（毫米）" type="number" min="1" max="558.8" step="0.1" disabled={busy} value={heightInput} onChange={event => changeHeight(event.target.value)} /></label></RibbonRow>
    </RibbonGroup>
    <RibbonGroup label="图片属性">
      <RibbonRow><label><input type="checkbox" disabled={busy} checked={ratio !== null}
        onChange={event => setRatio(event.target.checked ? (valid ? width / height : selected.width / selected.height) : null)} />锁定比例</label></RibbonRow>
      <RibbonRow><input aria-label="图片替代文字" placeholder="图片替代文字" disabled={busy} value={alt} onChange={event => setAlt(event.target.value)} maxLength={1000} /></RibbonRow>
    </RibbonGroup>
    <RibbonGroup label="应用">
      <RibbonButton icon={Scaling} label="应用图片尺寸" caption="应用图片尺寸" disabled={busy || !valid}
        onClick={() => void onResize(selected.index, width, height, alt === (selected.alt ?? '') ? undefined : alt)} />
    </RibbonGroup>
  </>
}
