import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { z } from 'zod'
import { DismissibleError } from '../../ui/DismissibleError'
import type { MediaRegionOperation, MediaRegionTarget } from '../../documentFiles/media/mediaRegionTarget'
import { ElementAiCard } from '../elementCards/ElementAiCard'
import { elementCards, useElementCard, type ElementCardEntry } from '../elementCards/elementCardController'
import { mediaMaskRectangles, type Box, type Mask } from './regionGeometry'

const intentSchema = z.discriminatedUnion('intent', [
  z.object({ intent: z.literal('brighten'), brightness: z.number().min(1.01).max(2).default(1.25) }).strict(),
  z.object({ intent: z.literal('mosaic'), strength: z.enum(['light', 'normal', 'strong']).default('normal') }).strict(),
  z.object({ intent: z.literal('highlight'), color: z.string().regex(/^#[\da-f]{6}$/i).default('#f5c542') }).strict(),
])

/** Model output has no file, page, coordinates or save command. Only the picker
 * knows the selected mask and the editor that can still accept it. */
export function mediaRegionProposal(reply: string, target: MediaRegionTarget, rectangles: Box[]): MediaRegionOperation | undefined {
  const json = reply.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ?? reply
  let parsed
  try { parsed = intentSchema.safeParse(JSON.parse(json)) } catch { return }
  if (!parsed.success) return
  const intent = parsed.data
  if (target.kind === 'image' && intent.intent === 'brighten' && rectangles.length)
    return { type: 'image.adjust', rectangles, brightness: intent.brightness, contrast: 1, hue: 0, saturation: 1 }
  if (target.kind === 'image' && intent.intent === 'mosaic')
    return { type: 'image.mosaic-region', rectangles, block: { light: 8, normal: 16, strong: 32 }[intent.strength] }
  if (target.kind === 'pdf' && intent.intent === 'highlight')
    return { type: 'pdf.highlight-region', page: target.page, rectangles, color: intent.color }
}

export function openMediaRegion(target: MediaRegionTarget, mask: Mask, visible: Box, bounds: Box) {
  const painted = mediaMaskRectangles(mask, visible, bounds)
  const rectangles = target.unproject?.(painted) ?? painted
  if (!rectangles.length) throw new Error('请在图片或 PDF 页面内框选或涂抹。')
  if (!target.current()) throw new Error('当前文件、页面或草稿已变化，请重新框选。')
  const label = target.kind === 'image' ? '图片选区 · 调亮或马赛克' : `PDF 第 ${target.page + 1} 页 · 高亮`
  const key = elementCards.openStudio(label, (_, instruction) => [
    '根据用户要求判断如何处理已选区域。软件负责定位、执行和保存，你只提出建议。',
    target.kind === 'image'
      ? '图片选区局部提亮用 {"intent":"brighten","brightness":1.25}，亮度倍数 1.01 到 2。马赛克用 {"intent":"mosaic","strength":"normal"}，强度可选 light、normal、strong。'
      : 'PDF 选区支持高亮，返回 JSON {"intent":"highlight","color":"#f5c542"}，颜色用六位十六进制色值。',
    '其他要求请直接简短说明，不提议无关修改。', JSON.stringify({ instruction }),
  ].join('\n'))
  return { key, target, rectangles }
}

export function MediaRegionAi({ edit, disabled, close }: {
  edit: ReturnType<typeof openMediaRegion>; disabled: boolean; close(applied: boolean): void
}) {
  const { key, target, rectangles } = edit
  const card = useElementCard(key)
  const dialog = useRef<HTMLDialogElement>(null), applied = useRef(false)
  const [error, setError] = useState('')
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => {
      node.close()
      // StrictMode immediately reopens this same dialog before the microtask.
      queueMicrotask(() => { if (dialog.current !== node) void elementCards.closeTransient(key).catch(() => {}) })
    }
  }, [key])
  const dismiss = async () => {
    if (card?.busy || card?.closing) return
    try { await elementCards.closeTransient(key); close(applied.current) } catch { /* retained on the card */ }
  }
  const proposal = (entry: ElementCardEntry) => {
    if (entry.state !== 'completed' || !entry.reply) return
    const operation = mediaRegionProposal(entry.reply, target, rectangles)
    if (!operation) return
    return <>
      <p>{operation.type === 'image.adjust' ? '局部亮度 ' + Math.round(operation.brightness * 100) + '%'
        : operation.type === 'image.mosaic-region' ? `马赛克 · 色块 ${operation.block} px`
        : <>高亮 · <i style={{ background: operation.color }} /> {operation.color}</>}</p>
      {entry === card?.entries.at(-1) && <>
        <p>{target.embedded ? '应用到当前工程的图片草稿，可撤销。' : target.autoSave ? '已开启自动保存，应用后会写入原文件。' : '应用到当前草稿，保存前可撤销。'}</p>
        <button type="button" disabled={disabled || card.busy || applied.current} onClick={() => {
          try {
            target.apply(operation)
            applied.current = true
            void dismiss()
          } catch (reason) { setError((reason as Error).message) }
        }}>应用到选区</button>
        {error && <DismissibleError message={error} onDismiss={() => setError('')} />}
      </>}
    </>
  }
  return createPortal(<dialog ref={dialog} className="media-region-ai" aria-label="AI 修改选区"
    onCancel={event => { event.preventDefault(); event.stopPropagation(); void dismiss() }}
    onKeyDown={event => event.stopPropagation()} onSubmit={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
    <ElementAiCard cardKey={key} onClose={() => void dismiss()} renderProposal={proposal} />
  </dialog>, document.body)
}
