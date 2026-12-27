import { originalImageExtension } from '../../shared/document/fileResourceMime'
import type { DocumentModel } from '../../shared/workbench/document'
import type { ImageInsertionFrame } from '../../shared/workbench/imageResultsDesktop'
import type { MediaFileOperation } from '../../shared/workbench/mediaFiles'
import { imageAppearance, isGlxImage, type GlxImageChange } from '../../shared/workbench/glxImageDisplay'
import { modelToProjectData, projectDataToGlxModel } from './glxDocumentModel'
import { openGlxPosition } from './glxPlacement'
import { blocksForPage, id as validName, parseProject, type ProjectData } from './guolingProject'

type Size = { width: number; height: number }
type Point = { x: number; y: number }

/** Backgrounds and files referencing the original are affected by overwriting
 * it too. A text match is a possible use, never a target for rewriting. */
export function glxImageUsage(project: ProjectData, path: string) {
  const direct = project.canvas.blocks.filter(block => block.path === path)
  const file = path.split('/').pop()!, encoded = encodeURIComponent(file)
  let indirect = Number(project.deck.background?.image === path)
  indirect += project.deck.sections?.filter(s => s.background.image === path).length ?? 0
  indirect += project.canvas.states.filter(s => s.background?.image === path).length
  for (const page of project.deck.pages)
    indirect += Number(page.path === path) + Number(page.background?.image === path)
  for (const [name, source] of Object.entries(project.files)) {
    if (name !== path && typeof source === 'string' && (source.includes(file) || source.includes(encoded))) indirect++
  }
  return { count: direct.length + indirect, indirect, locked: direct.some(item => item.locked) }
}

export function suggestedImageFrame(page: Size, image: Size, point?: Point,
  avoid?: ProjectData['canvas']['blocks']): ImageInsertionFrame {
  const scale = Math.min(Math.min(480, page.width) / image.width, Math.min(320, page.height) / image.height, 1)
  const width = Math.min(page.width, Math.max(1, Math.round(image.width * scale)))
  const height = Math.min(page.height, Math.max(1, Math.round(image.height * scale)))
  if (point) {
    const origin = { x: point.x - width / 2, y: point.y - height / 2 }
    const position = avoid?.length ? openGlxPosition(page, avoid, { ...origin, w: width, h: height }, true) : origin
    return { ...position, width, height }
  }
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
  target: { pageId: string; blockId?: string; frame?: ImageInsertionFrame; point?: Point; autoPlace?: boolean; replaceShared?: boolean; stateId?: string;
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
  const filename = target.change?.kind === 'replace' && target.change.filename.split(/[\\/]/).pop()
  const name = filename && validName.safeParse(filename).success ? filename : undefined
  if (target.blockId !== undefined) {
    if (target.frame || target.point) throw new Error('替换图片不接受插入位置与尺寸')
    const block = editableImage(data, page.id, target.blockId)
    const placements = target.replaceShared
      ? blocks.filter(item => item.path === block.path && !item.locked) : [block]
    for (const placement of placements) {
      placement.path = path
      if (name && placement.name === undefined) placement.name = name
    }
  } else {
    if (target.replaceShared) throw new Error('请先指定要替换的图片')
    const onPage = blocksForPage(data, page.id)
    const { x, y, width, height } = target.frame ?? suggestedImageFrame(page, image, target.point, target.autoPlace ? onPage : undefined)
    const z = onPage.reduce((max, block) => Math.max(max, block.frame.z), 0) + 1
    blocks.push({ id, pageId: page.id, path, shared: true, frame: { x, y, w: width, h: height, z },
      ...(name && { name }) })
    const shown = states.find(state => state.pageId === page.id && (target.stateId ? state.id === target.stateId : state.initial))
    if (target.stateId && !shown) throw new Error('当前画面已改变，请重新放置图片')
    shown?.visibleBlockIds?.push(id)
  }
  data.files[path] = image.bytes
  return projectDataToGlxModel(parseProject(data), model)
}

export function prepareGlxImageDisplay(
  model: DocumentModel, target: { pageId: string; blockId: string }, change: Extract<GlxImageChange, { kind: 'display' | 'crop' }>,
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
    for (const key of ['grayscale', 'blur', 'feather'] as const)
      if (patch.filters?.[key] === 0) delete next.filters[key]
    if (patch.filters?.featherShape === 'rectangle' || patch.filters?.feather === 0) delete next.filters.featherShape
    if (patch.safeAreas?.length === 0) delete next.safeAreas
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

/** Preview and save must use the same bytes, including after undoing a
 * restoration. Only the project can supply a previous original. */
export function bitmapEditSource(project: ProjectData, path: string, operations: readonly MediaFileOperation[]) {
  const original = project.canvas.bitmapOriginals?.[path]
  const restore = operations.some(op => op.type === 'image.restore')
  const bytes = project.files[restore && original ? original : path]
  if (!(bytes instanceof Uint8Array)) throw new Error('当前位图原件已不存在。')
  return bytes
}

export function forgetBitmapOriginal(data: ProjectData, path: string) {
  const originals = data.canvas.bitmapOriginals
  const backup = originals?.[path]
  if (!originals || !backup) return
  delete originals[path]
  if (!Object.keys(originals).length) delete data.canvas.bitmapOriginals
  if (/^files\/[\da-f-]{36}\.pixels\.bak$/i.test(backup) && !Object.values(originals).includes(backup))
    delete data.files[backup]
}

/** An edited bitmap stays in its original format and location unless the author
 * explicitly splits this placement. Write both changes in one project edit. */
export function prepareGlxBitmap(model: DocumentModel, pageId: string, blockId: string, all: boolean,
  bytes: Uint8Array, copyId: string, restoring = false) {
  const data = modelToProjectData(model)
  const block = editableImage(data, pageId, blockId)
  const source = block.path, before = data.files[source]
  if (!(before instanceof Uint8Array)) throw new Error('当前图片不是位图。')
  if (all && data.canvas.blocks.some(other => other.path === block.path && other.locked))
    throw new Error('共享图片有锁定的放置，请仅修改此处。')
  if (!all) {
    const path = 'files/' + copyId + block.path.slice(block.path.lastIndexOf('.'))
    if (Object.hasOwn(data.files, path)) throw new Error('图片副本已存在。')
    block.path = path
  }
  if (restoring) {
    forgetBitmapOriginal(data, block.path)
  } else {
    // A split can reuse the untouched asset directly. Only overwriting that
    // asset requires a backup, shared by all copies descended from it.
    const originals = data.canvas.bitmapOriginals ??= {}
    if (!all) originals[block.path] = originals[source] ?? source
    else if (!originals[source]) {
      const backup = 'files/' + copyId + '.pixels.bak'
      if (Object.hasOwn(data.files, backup)) throw new Error('图片原件备份已存在。')
      data.files[backup] = before
      for (const [path, original] of Object.entries(originals)) if (original === source) originals[path] = backup
      originals[source] = backup
    }
  }
  data.files[block.path] = bytes
  return projectDataToGlxModel(parseProject(data), model)
}
