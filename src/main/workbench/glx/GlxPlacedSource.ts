import { randomUUID } from 'node:crypto'
import { posix } from 'node:path'
import { blockOnPage, entryPage, type ProjectData } from '../../../core/v2/guolingProject'
import { deliveryFiles, htmlOwner, localReference } from '../../../core/v2/glxDeliveryFiles'
import { sourceUsages } from '../../../core/v2/glxSourceUsage'
import { copiedPageItemId, sourceEditor, type ProjectEditInput } from '../../../core/v2/projectEdit'
import { pathKey } from '../../../core/v2/projectPaths'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import type { GlxSourceChange, GlxSourceEdit } from '../../../shared/workbench/glxDesktop'

/** A detached view keeps its upstream workbook, including explicit web access.
 * Downstream consumers of the original keep reading the original. */
function copyView(project: ProjectData, path: string) {
  const names = new Set([...Object.keys(project.files), ...project.manifest.media ?? []].map(pathKey))
  const ext = posix.extname(path), stem = path.slice(0, path.length - ext.length)
  let copy = stem + ' 副本' + ext
  for (let n = 2; names.has(pathKey(copy)); n++) copy = stem + ' 副本' + n + ext
  sourceEditor(project).copy(path, copy)
  const { links, publicCells, trials } = project.bindings
  for (const link of links.filter(item => item.to.path === path)) {
    links.push({ ...structuredClone(link), id: randomUUID(), to: { ...link.to, path: copy } })
  }
  for (const view of [...publicCells ?? [], ...trials ?? []]) {
    if (view.pages?.includes(path)) view.pages.push(copy)
  }
  return copy
}

/** Mutates only the pending document snapshot. Never inserts another layer. */
export function separatePlacement(project: ProjectData, path: string, blockId?: string, pageId?: string) {
  if (blockId) {
    const block = project.canvas.blocks.find(item => item.id === blockId)
    if (!block || block.path !== path || block.locked || pageId && !blockOnPage(block, pageId))
      throw new Error('放置位置已改变或已锁定，请重新选择。')
    block.shared = false
    return block.path = copyView(project, path)
  }
  const page = project.deck.pages.find(item => item.id === pageId)
  if (!page || page.path !== path) throw new Error('页底稿已改变，请重新选择。')
  const entry = entryPage(project)
  const copy = copyView(project, path)
  for (const item of project.deck.pages) {
    if (item !== page && !(page.view && item.view?.group === page.view.group && item.path === path)) continue
    item.path = copy
    if (entry === item && project.manifest.entry === path) project.manifest.entry = copy
  }
  return copy
}

function redirectScript(project: ProjectData, entry: string, path: string, copy: string) {
  let html = project.files[entry]
  const failure = new Error('当前网页无法单独切换到「' + path + '」的副本。已保留输入，可选择同步修改所有引用。')
  if (typeof html !== 'string' || !/\.html?$/i.test(entry)) throw failure
  const { tokens } = scanHtmlSource(html), owner = htmlOwner(entry, tokens)
  const url = posix.relative(posix.dirname(owner), copy).split('/').map(encodeURIComponent).join('/').replaceAll("'", '%27')
  for (const token of [...tokens].reverse()) {
    if (token.kind !== 'start-tag' || token.name !== 'script') continue
    const src = token.attributes?.find(a => a.name === 'src')
    const value = src?.decodedValue?.trim(), span = src?.valueSpan
    if (!span || !value || pathKey(localReference(owner, value) ?? '') !== pathKey(path)) continue
    const suffix = (value.match(/[?#].*$/)?.[0] ?? '').replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
    html = html.slice(0, span.start) + url + suffix + html.slice(span.end)
  }
  project.files[entry] = html
  const loaded = deliveryFiles(project, new Set([entry]))
  if (!loaded.has(copy) || loaded.has(path)) throw failure
}

/** The desktop service commits this snapshot once, after resolving both the
 * entry placement and the actual file written by the inline editor. */
export function editPlacedSource(project: ProjectData, path: string, source: string, edit: GlxSourceEdit) {
  if (project.files[path] === source) return
  const uses = sourceUsages(project, path, edit.pageId)
  const here = uses.find(use => use.path === edit.path && (edit.blockId
    ? use.blockId === edit.blockId && project.canvas.blocks.some(b => b.id === edit.blockId && blockOnPage(b, edit.pageId))
    : !use.blockId && use.pageId === edit.pageId))
  if (!here) throw new Error('当前页与写入来源已不匹配，已保留输入。请重新选择。')
  if (here.locked || edit.scope === 'all' && uses.some(item => item.locked))
    throw new Error('修改范围含锁定图层，已保留输入。请只改未锁定的这一处。')
  if (edit.scope === 'all' || uses.length === 1) {
    project.files[path] = source
    return
  }
  const entry = path === edit.path || sourceUsages(project, edit.path).length > 1
    ? separatePlacement(project, edit.path, edit.blockId, edit.pageId) : edit.path
  if (path === edit.path) project.files[entry] = source
  else {
    const copy = copyView(project, path)
    project.files[copy] = source
    redirectScript(project, entry, path, copy)
  }
}

/** Fill the copies in the same pending snapshot as page.duplicate. A shared
 * local placement forks on first change. Global layers have no copied block. */
export function editCopiedSources(project: ProjectData, operations: ProjectEditInput['operations'], changes: GlxSourceChange[]) {
  for (const { path, before, after, copy } of changes) {
    if (!copy) continue
    const { pageId, blockId } = copy
    const op = operations.find(item => item.op === 'page.duplicate' && item.newPageId === pageId)
    const find = (id: string, block?: string) => block
      ? project.canvas.blocks.find(b => b.id === block && b.pageId === id && !b.global)
      : project.deck.pages.find(page => page.id === id)
    const targetId = blockId && copiedPageItemId(pageId, blockId)
    const target = find(pageId, targetId)
    if (op?.op !== 'page.duplicate' || find(op.pageId, blockId)?.path !== path || !target ||
      typeof before !== 'string' || project.files[target.path] !== before)
      throw new Error('参考页内容已变化，请重新选择要改写的文字。')
    editPlacedSource(project, target.path, after, { pageId, blockId: targetId, path: target.path, scope: 'one' })
  }
}
