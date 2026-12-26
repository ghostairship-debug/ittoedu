import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { ContextMenu, type MenuCommand } from '../editing/commands/CommandMenu'

export const DOCUMENT_BLOCK_DRAG_MIME = 'application/x-guoling-document-block'

export interface DocumentBlockHandleProps {
  blockId: string | null
  rect: { left: number; top: number; height: number } | null
  commands(blockId: string): readonly MenuCommand[]
  disabledReason?: string | null
  onDragStart?(blockId: string): void
}

/** Keep the handle positioned while typing. Only an open menu needs the block commands. */
export function DocumentBlockHandle({ blockId, rect, commands, disabledReason, onDragStart }: DocumentBlockHandleProps) {
  const [menu, setMenu] = useState(false)
  useEffect(() => setMenu(false), [blockId])
  if (!blockId || !rect || rect.height <= 0) return null
  const blocked = menu ? commands(blockId).map(command => ({ ...command, disabledReason: disabledReason ?? command.disabledReason })) : []
  const at = { x: Math.max(4, rect.left - 30), y: rect.top + Math.min(rect.height, 28) }
  return createPortal(<div className="document-block-handle" data-block-id={blockId} style={{ position: 'fixed', left: at.x, top: rect.top, zIndex: 20 }}>
    <button type="button" aria-label="段落操作" draggable={!disabledReason}
      aria-expanded={menu} aria-haspopup="menu" disabled={Boolean(disabledReason)}
      aria-description={disabledReason ?? '点击插入或操作段落，拖动以排序'} title={disabledReason ?? '点击操作段落，拖动以排序'}
      onClick={() => setMenu(value => !value)}
      onDragStart={event => {
        if (disabledReason) { event.preventDefault(); return }
        event.dataTransfer.setData(DOCUMENT_BLOCK_DRAG_MIME, blockId)
        event.dataTransfer.effectAllowed = 'move'
        setMenu(false)
        onDragStart?.(blockId)
      }}>⋮⋮</button>
    {menu && <ContextMenu at={at} label="段落操作" items={blocked} onClose={() => setMenu(false)} />}
  </div>, document.body)
}

/** Used by the editor's drop port; the command owner commits the returned move once. */
export function documentBlockDragId(transfer: Pick<DataTransfer, 'getData'>): string | null {
  const id = transfer.getData(DOCUMENT_BLOCK_DRAG_MIME)
  return id || null
}
