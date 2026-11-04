import { useEffect, useRef, useState } from 'react'
import type { DocxAdvancedEdit, DocxInlineImage } from '../../../shared/workbench/docxAdvancedEditing'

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
  const factor = Math.min(25.4 / 96, 160 / Math.max(dimensions.width, dimensions.height))
  return { name: file.name.slice(0, 200) || '图片', mime: file.type as 'image/png' | 'image/jpeg', base64, width: Math.max(1, Math.round(dimensions.width * factor * 100) / 100), height: Math.max(1, Math.round(dimensions.height * factor * 100) / 100), alt: file.name }
}

export function WordImageControls({ images, selectedImage, busy, onSelect, onInsert, onResize, onError }: {
  images: DocxInlineImage[]; selectedImage: number | null; busy: boolean; onSelect(index: number): void;
  onInsert(image: Awaited<ReturnType<typeof readWordImageFile>>): Promise<void>;
  onResize(image: number, width: number, height: number, alt?: string): Promise<boolean>; onError(message: string): void;
}) {
  const fileInput = useRef<HTMLInputElement>(null), selected = images.find(image => image.index === selectedImage)
  const mounted = useRef(true), readVersion = useRef(0)
  const [width, setWidth] = useState(40), [height, setHeight] = useState(30), [lockRatio, setLockRatio] = useState(true), [alt, setAlt] = useState(''), [loading, setLoading] = useState(false)
  useEffect(() => { if (selected) { setWidth(selected.width); setHeight(selected.height); setAlt(selected.alt ?? selected.name) } }, [selected])
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; readVersion.current++ } }, [])
  async function insert(file?: File) {
    if (!file) return
    const version = ++readVersion.current, current = () => mounted.current && version === readVersion.current
    setLoading(true)
    try { const image = await readWordImageFile(file); if (current()) await onInsert(image) } catch (error) { if (current()) onError(error instanceof Error ? error.message : String(error)) }
    finally { if (current()) { setLoading(false); if (fileInput.current) fileInput.current.value = '' } }
  }
  return <div className="office-leaf-toolbar" role="toolbar" aria-label="Word 图片操作">
    <input ref={fileInput} type="file" aria-label="插入图片文件" accept="image/png,image/jpeg" hidden disabled={busy || loading} onChange={event => void insert(event.target.files?.[0])} />
    <button type="button" disabled={busy || loading} onClick={() => fileInput.current?.click()}>{loading ? '正在读取图片…' : '插入图片'}</button>
    <select aria-label="文档图片" value={selectedImage ?? ''} disabled={busy || !images.length} onChange={event => { if (event.target.value !== '') onSelect(Number(event.target.value)) }}><option value="">在正文中点击图片</option>{images.map(image => <option key={image.index} value={image.index}>{image.name}</option>)}</select>
    {selected && <>
      <label className="office-word-number-field">图片宽（毫米）<input aria-label="图片宽（毫米）" type="number" min="1" max="558.8" step="0.1" disabled={busy} value={width} onChange={event => { const next = Number(event.target.value); setWidth(next); if (lockRatio) setHeight(Math.round(next * selected.height / selected.width * 100) / 100) }} /></label>
      <label className="office-word-number-field">图片高（毫米）<input aria-label="图片高（毫米）" type="number" min="1" max="558.8" step="0.1" disabled={busy} value={height} onChange={event => { const next = Number(event.target.value); setHeight(next); if (lockRatio) setWidth(Math.round(next * selected.width / selected.height * 100) / 100) }} /></label>
      <label><input type="checkbox" checked={lockRatio} onChange={event => setLockRatio(event.target.checked)} />锁定比例</label>
      <input aria-label="图片替代文字" placeholder="图片替代文字" value={alt} onChange={event => setAlt(event.target.value)} maxLength={1000} />
      <button type="button" disabled={busy || width < 1 || width > 558.8 || height < 1 || height > 558.8} onClick={() => void onResize(selected.index, width, height, alt)}>应用图片尺寸</button>
    </>}
  </div>
}
