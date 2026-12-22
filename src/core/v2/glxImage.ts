import { originalImageExtension } from '../../shared/document/fileResourceMime'
import type { DocumentModel } from '../../shared/workbench/document'
import type { ImageInsertionFrame } from '../../shared/workbench/imageResultsDesktop'
import { imageAppearance, isGlxImage, type GlxImageChange } from '../../shared/workbench/glxImageDisplay'
import { modelToProjectData, projectDataToGlxModel } from './glxDocumentModel'
import { blocksForPage, id as validName, parseProject, type ProjectData } from './guolingProject'

type Size = { width: number; height: number }
type Point = { x: number; y: number }

export function suggestedImageFrame(page: Size, image: Size, point?: Point): ImageInsertionFrame {
  const scale = Math.min(Math.min(480, page.width) / image.width, Math.min(320, page.height) / image.height, 1)
  const width = Math.min(page.width, Math.max(1, Math.round(image.width * scale)))
  const height = Math.min(page.height, Math.max(1, Math.round(image.height * scale)))
  if (point) return { x: point.x - width / 2, y: point.y - height / 2, width, height }
  return { x: Math.max(0, page.width - width - 48), y: Math.max(0, page.height - height - 48), width, height }
}

function editableImage(data: ProjectData, pageId: string, blockId: string) {
  const block = blocksForPage(data, pageId).find(item => item.id === blockId)
  if (!block || !isGlxImage(block.path)) throw new Error('请在目标页选择一张图片')
  if (block.locked) throw new Error('请先解锁图片')
  return block
}

/** A placement edit never mutates the original file or implicit uses from HTML.
 * Explicitly changing the shared picture rebinds the unlocked placements together. */
export function prepareGlxImage(
  model: DocumentModel,
  target: { pageId: string; blockId?: string; frame?: ImageInsertionFrame; point?: Point; replaceShared?: boolean; stateId?: string;
    change?: GlxImageChange },
  image: Size & { bytes: Uint8Array; mimeType: string },
  id: string,
): Extract<DocumentModel, { kind: 'text' }> {
  const data = modelToProjectData(model)
  const page = data.deck.pages.find(item => item.id === target.pageId)
  if (!page) throw new Error('要应用图片的页面已不存在')
  const extension = originalImageExtension('', image.mimeType)
  if (!extension || !image.bytes.length) throw new Error('无法识别图片原件')
  const path = 'files/' + id + '.' + extension
  if (Object.hasOwn(data.files, path)) throw new Error('工程中的图片原件已存在')
  const { blocks, states } = data.canvas
  if (target.blockId !== undefined) {
    if (target.frame || target.point) throw new Error('替换图片不接受插入位置与尺寸')
    const block = editableImage(data, page.id, target.blockId)
    const placements = target.replaceShared
      ? blocks.filter(item => item.path === block.path && !item.locked) : [block]
    for (const placement of placements) placement.path = path
  } else {
    if (target.replaceShared) throw new Error('请先指定要替换的图片')
    const { x, y, width, height } = target.frame ?? suggestedImageFrame(page, image, target.point)
    const z = blocksForPage(data, page.id).reduce((max, block) => Math.max(max, block.frame.z), 0) + 1
    const name = target.change?.kind === 'replace' && target.change.filename.split(/[\\/]/).pop()
    blocks.push({ id, pageId: page.id, path, shared: true, frame: { x, y, w: width, h: height, z },
      ...(name && validName.safeParse(name).success && { name }) })
    const shown = states.find(state => state.pageId === page.id && (target.stateId ? state.id === target.stateId : state.initial))
    if (target.stateId && !shown) throw new Error('当前画面已改变，请重新放置图片')
    shown?.visibleBlockIds?.push(id)
  }
  data.files[path] = image.bytes
  return projectDataToGlxModel(parseProject(data), model)
}

export function prepareGlxImageDisplay(
  model: DocumentModel, target: { pageId: string; blockId: string }, change: Exclude<GlxImageChange, { kind: 'replace' }>,
) {
  const data = modelToProjectData(model)
  const block = editableImage(data, target.pageId, target.blockId)
  if (!Object.hasOwn(data.files, block.path)) throw new Error('请在目标页选择一张图片')
  const frame = block.frame, before = imageAppearance(block.image)
  if (change.kind === 'crop') {
    // Crop ratios describe edges in the displayed direction, before clipping.
    const previous = before.crop, next = change.crop
    const width = frame.w / (1 - previous.left - previous.right)
    const height = frame.h / (1 - previous.top - previous.bottom)
    const w = width * (1 - next.left - next.right), h = height * (1 - next.top - next.bottom)
    const dx = (next.left - previous.left) * width + (w - frame.w) / 2
    const dy = (next.top - previous.top) * height + (h - frame.h) / 2
    const angle = (block.rotation ?? 0) * Math.PI / 180
    frame.x += dx * Math.cos(angle) - dy * Math.sin(angle) - (w - frame.w) / 2
    frame.y += dy * Math.cos(angle) + dx * Math.sin(angle) - (h - frame.h) / 2
    frame.w = w
    frame.h = h
    block.image = { ...block.image, crop: next }
  } else {
    const patch = change.patch
    const next = { ...before, ...patch, filters: { ...before.filters, ...patch.filters } }
    const turns = (((next.rotation - before.rotation) / 90) % 4 + 4) % 4
    next.rotation = (next.rotation % 360 + 360) % 360
    let edges = { ...before.crop }
    for (let i = 0; i < turns; i++) {
      edges = { left: edges.bottom, top: edges.left, right: edges.top, bottom: edges.right }
    }
    if (turns % 2) {
      const { w, h } = frame
      frame.x += (w - h) / 2
      frame.y += (h - w) / 2
      frame.w = h
      frame.h = w
    }
    const x = turns % 2 ? before.flipY : before.flipX, y = turns % 2 ? before.flipX : before.flipY
    next.flipX = patch.flipX ?? x
    next.flipY = patch.flipY ?? y
    if (next.flipX !== x) [edges.left, edges.right] = [edges.right, edges.left]
    if (next.flipY !== y) [edges.top, edges.bottom] = [edges.bottom, edges.top]
    block.image = { ...next, crop: edges }
  }
  return projectDataToGlxModel(parseProject(data), model)
}
