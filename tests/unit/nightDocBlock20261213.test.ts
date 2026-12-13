import { expect, it } from 'vitest'
import { applyDocumentBlockCommand } from '../../src/renderer/document/documentBlockCommands'
import { documentBlockDropTarget } from '../../src/renderer/document/documentBlockDrop'
import type { DocumentBlock, DocumentContent } from '../../src/shared/document/content'

const paragraph = (id: string): DocumentBlock => ({ id, type: 'paragraph', content: { inlines: [{ type: 'text', text: id }] } })
const image: DocumentBlock = { id: 'photo', type: 'media', assetId: 'asset', mediaKind: 'image', layout: 'content-width', wrap: 'left' }

it.each([
  { y: 450, blocks: [paragraph('move'), image, paragraph('text')], targetId: 'text', side: 'after', top: 150, order: ['photo', 'text', 'move'] },
  { y: 70, blocks: [image, paragraph('text'), paragraph('move')], targetId: 'photo', side: 'before', top: 108, order: ['move', 'photo', 'text'] },
])('uses reading order and the matching insertion line outside the wrapped blocks at y=$y', ({ y, blocks, targetId, side, top, order }) => {
  const content: DocumentContent = { blocks }
  const root = document.createElement('div')
  // The float has an 8px top margin and extends below the final paragraph.
  const bounds = new Map([
    ['photo', new DOMRect(40, 108, 200, 282)],
    ['text', new DOMRect(40, 100, 500, 50)],
    ['move', new DOMRect(40, y === 450 ? 10 : 400, 500, 30)],
  ])
  for (const [id, rect] of bounds) {
    const node = document.createElement('div')
    node.dataset.flowBlockId = id
    node.getBoundingClientRect = () => rect
    root.append(node)
  }
  const drop = documentBlockDropTarget(content, root, 'move', { x: 300, y })!
  expect.soft(drop).toMatchObject({ targetId, side, top, left: 40, width: bounds.get(targetId)!.width })
  const moved = applyDocumentBlockCommand(content, { action: 'move', blockId: 'move', ...drop })
  expect(moved.blocks.map(block => block.id)).toEqual(order)
  expect(moved.blocks.find(block => block.id === 'photo')).toEqual(image)
})
