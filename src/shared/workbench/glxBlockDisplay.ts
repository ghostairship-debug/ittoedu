import type { ProjectData } from '../../core/v2/guolingProject'

type Block = ProjectData['canvas']['blocks'][number]

/** A scaled document keeps its own layout viewport. Reflow uses the placement's dimensions directly. */
export function blockScale(block: Block, frame: Pick<Block['frame'], 'w' | 'h'> = block.frame) {
  if (block.fit !== 'scale') return
  const width = block.sourceWidth ?? frame.w, height = block.sourceHeight ?? frame.h
  return { width, height, transform: `scale(${frame.w / width},${frame.h / height})`, transformOrigin: '0 0' } as const
}
