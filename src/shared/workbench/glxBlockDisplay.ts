import type { ProjectData } from '../../core/v2/guolingProject'

type Block = ProjectData['canvas']['blocks'][number]

/** A scaled document keeps its own layout viewport. Reflow uses the placement's dimensions directly. */
export function blockScale(block: Block, frame: Pick<Block['frame'], 'w' | 'h'> = block.frame) {
  const view = block.webView
  if (block.fit !== 'scale' && !view) return
  const width = block.fit === 'scale' ? block.sourceWidth ?? frame.w : frame.w
  const height = block.fit === 'scale' ? block.sourceHeight ?? frame.h : frame.h
  const zoom = view?.zoom ?? 1
  const offset = view ? `translate(${(1 - zoom) * frame.w * view.x}px,${(1 - zoom) * frame.h * view.y}px) ` : ''
  return { width, height, transform: offset + `scale(${frame.w * zoom / width},${frame.h * zoom / height})`, transformOrigin: '0 0' } as const
}
