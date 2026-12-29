import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { selectAll } from 'css-select'
import { parse } from 'parse5'
import { adapter, type Htmlparser2TreeAdapterMap as DOM } from 'parse5-htmlparser2-tree-adapter'
import { documentOperationDigest } from '../../../core/documents/documentDigest'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { deliveryFiles } from '../../../core/v2/glxDeliveryFiles'
import { bindSchedule } from '../../../core/v2/guolingLinkage'
import { controlledTextOverwritten, decodeTextDataUrl, textTarget } from '../../../core/v2/guolingLinkageTargets'
import { buildToc, type ProjectData } from '../../../core/v2/guolingProject'
import { locateScheduleRecord, scheduleValue } from '../../../core/v2/tableDrivenUpdate'
import { cssImportReferences, cssUrlReferences } from '../../../shared/composition/projectReferences'
import { mapSrcsetUrls } from '../../../shared/html/responsiveImage'
import { resourceContentSha256 } from '../../../shared/resourceContent'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import { validateExportDestination } from '../../../shared/workbench/documentDelivery'
import { posterAssemblySchema, type PosterAssembly, type PosterReceipt } from '../../../shared/workbench/glxDesktop'
import { position } from '../../../shared/workbench/xlsxCoordinates'
import { withGlxReaderWindow } from '../delivery/GlxReaderCheck'
import type { DocumentHostService } from '../DocumentHostService'
import { projectEmbeddedWorkbookOffThread } from '../office/officeContentWorker'
import { workbenchExportWriter } from '../workbenchDeliveryAdapters'
import { prepareGlxReader } from './GlxDelivery'
import { createGlxProjectSession, isBinaryAsset, modelToProjectData, type SessionAccess } from './GlxV2ProjectAdapter'

type Candidate = PosterAssembly['candidate']
type Target = Pick<Candidate, 'locators' | 'targetPath'>

/** No document writes or save claims. Keep this input with the caller on a rejected commit. */
export function preparePosterAssembly(snapshot: DocumentSnapshot, page: PosterAssembly['page'],
  materials: PosterAssembly['materials']): PosterAssembly {
  const { documentId, epoch, revision } = snapshot
  const { projectId } = modelToProjectData(snapshot.model).manifest
  const { sheet, keyColumn, keyValue, id: scheduleSourceId } = materials.schedule
  const { targetPath, locators } = page
  const candidate = {
    stage: 'candidate' as const, documentId, epoch, projectId, expectedRevision: 'r' + revision,
    targetPath, locators, sheet, keyColumn, keyValue, scheduleSourceId, artworkSourceId: materials.artwork.id,
    savedClaim: false as const,
  }
  return posterAssemblySchema.parse({ page, materials, candidate: { ...candidate,
    inputVersion: documentOperationDigest({ candidate, page, materials }) } })
}

function fields({ targetPath: path, locators }: Target) {
  const targets = [{ to: { path, field: locators.date.slice(1) }, valueColumn: '日期' }]
  if ('remaining' in locators) targets.push({ to: { path, field: locators.remaining.slice(1) }, valueColumn: '余位' })
  return targets
}

function badgeId({ locators }: Target) {
  return 'badge' in locators ? locators.badge.slice(1) : undefined
}

function checkTarget(project: ProjectData, target: Target, artworkPath: string, schedulePath: string) {
  const { targetPath } = target
  const source = project.files[targetPath]
  if (typeof source !== 'string') throw new Error('找不到网页原件：' + targetPath)
  const used = deliveryFiles(project, new Set([targetPath]))
  if (!used.has(artworkPath) || !(project.files[artworkPath] instanceof Uint8Array))
    throw new Error('网页未使用获准的共享插图：' + artworkPath)
  if (source.includes(schedulePath) || source.includes('.guoling/bindings.json') || [...used].some(path => /\.xlsx$/i.test(path)) ||
      [...project.bindings.publicCells ?? [], ...project.bindings.trials ?? []].some(row => !row.pages || row.pages.includes(targetPath)))
    throw new Error('独立网页只使用已落值的公开字段，不能携带工作簿。')
  return fields(target).map(({ to, valueColumn }) => {
    const span = textTarget(targetPath, to.field, source, badgeId(target), project.files)
    if (controlledTextOverwritten(project.files, targetPath, to.field, span.start))
      throw new Error('页面脚本会覆写联动文本：' + to.field)
    return { to, valueColumn, current: span.current }
  })
}

/** Read the actual accepted revision, including its persisted link endpoints. */
function inspect(snapshot: DocumentSnapshot, receipt: PosterReceipt, book: Awaited<ReturnType<typeof projectEmbeddedWorkbookOffThread>>) {
  const project = modelToProjectData(snapshot.model)
  const { schedulePath, sheet, keyColumn, keyValue } = receipt
  if (project.manifest.projectId !== receipt.projectId) throw new Error('工程身份已改变。')
  const targets = checkTarget(project, receipt, receipt.artworkPath, schedulePath)
  const image = project.files[receipt.artworkPath]
  if (!(image instanceof Uint8Array) || resourceContentSha256(image) !== receipt.artworkVersion)
    throw new Error('共享插图已改变，请重新核对。')
  const record = locateScheduleRecord(book, { sheet, keyColumn, keyValue })
  const links = project.bindings.links.filter(link => link.to.path === receipt.targetPath)
  const linksReadable = links.length === targets.length && targets.every(({ to, valueColumn, current }) => {
    const from = links.find(link => link.to.field === to.field)?.from
    const value = scheduleValue(record, valueColumn)
    return from?.path === schedulePath && from.sheet === sheet && from.keyColumn === keyColumn &&
      from.keyValue === keyValue && from.valueColumn === valueColumn && from.field === value?.cell && current === String(value.value)
  })
  const expected = { date: String(targets[0].current),
    ...(targets[1] && { remaining: String(targets[1].current) }) }
  return { ...receipt, expected, linksReadable, targetReadable: true }
}

/** One page, one project CAS. A retry needs a fresh snapshot, the original before and the approved inputs. */
export async function assemblePoster(owner: DocumentSession, input: PosterAssembly, access: SessionAccess = {}): Promise<PosterReceipt> {
  const { candidate, page, materials } = structuredClone(input)
  const current = owner.read()
  const { documentId, epoch, projectId, targetPath, sheet, keyColumn, keyValue, locators } = candidate
  if (candidate.expectedRevision !== 'r' + current.revision || documentId !== current.documentId || epoch !== current.epoch)
    throw Object.assign(new Error('工程版本已变化，请重读当前稿并重新核对候选。'), { code: 'stale-revision' })
  if (!isDeepStrictEqual(candidate, preparePosterAssembly(current, page, materials).candidate))
    throw new Error('候选、工程或获准素材已变化，请重新核对。')
  const session = createGlxProjectSession(owner, access)
  const project = modelToProjectData(current.model)
  const { artwork, schedule } = materials
  if (project.files[targetPath] !== page.before && project.files[targetPath] !== page.source)
    throw new Error('网页原件已有修改，未覆盖当前稿：' + targetPath)
  const encoded = new TextEncoder().encode(page.source)
  if (isBinaryAsset(targetPath, encoded) || new TextDecoder('utf-8', { ignoreBOM: true }).decode(encoded) !== page.source)
    throw new Error('网页原件不能按 UTF-8 文本回读：' + targetPath)
  const existing = project.files[artwork.path]
  if (existing !== undefined && !isDeepStrictEqual(existing, artwork.bytes))
    throw new Error('工程插图与获准素材不同，未替换当前稿。')
  if ('badge' in locators && page.height <= page.width) throw new Error('请选择竖版海报尺寸。')
  project.files[artwork.path] ??= artwork.bytes
  project.files[targetPath] = page.source
  if (!project.deck.pages.some(p => p.path === targetPath)) {
    const { title, width, height } = page
    project.deck.pages.push({ path: targetPath, id: randomUUID(), title, width, height })
    project.deck.toc = buildToc(project.deck.pages)
  }
  const targets = checkTarget(project, candidate, artwork.path, schedule.path)
  if (project.bindings.links.some(link => link.to.path === targetPath))
    throw new Error('该原件已有联动，请在当前稿中修改。')
  const book = await projectEmbeddedWorkbookOffThread({ id: schedule.path, bytes: schedule.bytes })
  bindSchedule(project, schedule.path, book, { sheet, keyColumn, keyValue },
    targets.map(({ to, valueColumn }) => ({ id: randomUUID(), to, valueColumn })),
    { reuseOriginal: true, joint: { sourceId: schedule.id, badge: badgeId(candidate) } })
  const revision = await session.commit(project, current.revision)
  const appliedRevision = 'r' + revision
  try {
    const applied = owner.readRevision(revision)
    if (!applied) throw new Error('无法读取该修订。')
    return inspect(applied, {
      stage: 'receipt', documentId, epoch, projectId, targetPath, locators, sheet, keyColumn, keyValue,
      schedulePath: schedule.path, artworkPath: artwork.path, artworkVersion: resourceContentSha256(artwork.bytes),
      appliedRevision, savedRevision: null, savedPath: null,
      targetReadable: false, linksReadable: false, exportedRevision: null, exportedStandalonePath: null, openedOffline: false,
    }, book)
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause)
    throw Object.assign(new Error('工程已应用修订 ' + appliedRevision + '，复核失败：' + detail, { cause }), { appliedRevision })
  }
}

function savedWorkbook(snapshot: DocumentSnapshot, id: string) {
  const bytes = snapshot.model.resources.assets[id]
  if (!bytes) throw new Error('已保存工程缺少排期原件。')
  return projectEmbeddedWorkbookOffThread({ id, bytes })
}

/** Saving is separately authorized by the host. Recheck both members against the same save fact. */
export async function confirmPosterSave(receipt: PosterReceipt, fact: Awaited<ReturnType<DocumentHostService['saveWithFact']>>) {
  const { snapshot, savedRevision } = fact
  const sameSession = snapshot.documentId === receipt.documentId && snapshot.epoch === receipt.epoch
  if (snapshot.binding.kind !== 'file' || !sameSession && snapshot.binding.path !== receipt.savedPath ||
      snapshot.dirty || snapshot.revision !== savedRevision ||
      savedRevision < Number(receipt.appliedRevision.slice(1))) throw new Error('未取得当前工程版本的保存回执。')
  const book = await savedWorkbook(snapshot, receipt.schedulePath)
  return inspect(snapshot, { ...receipt, documentId: snapshot.documentId, epoch: snapshot.epoch,
    savedRevision: 'r' + savedRevision, savedPath: snapshot.binding.path,
    exportedRevision: null, exportedStandalonePath: null, openedOffline: false }, book)
}

/** Keep private cell values inside this export of the saved workbook. */
async function privateScheduleValues(snapshot: DocumentSnapshot, receipt: PosterReceipt) {
  const book = await savedWorkbook(snapshot, receipt.schedulePath)
  const record = locateScheduleRecord(book, receipt)
  const sheet = book.snapshot.inspection.sheets.find(item => item.name === receipt.sheet)
  if (!sheet || !record.row) throw new Error('无法核对已采用的排期记录。')
  // CW04 owns the public projection. Additional columns (including other rows of
  // contacts and notes) are never part of the standalone program.
  const publicColumns = new Set(Object.values(record.cells).map(cell => position(cell)!.column))
  const header = position(sheet.cells.find(cell => cell.value === receipt.keyColumn)!.cell)!
  publicColumns.add(header.column)
  const values = new Set<string>()
  for (const { cell, value } of sheet.cells) {
    const { row, column } = position(cell)!
    if (value == null || row <= header.row || publicColumns.has(column)) continue
    const text = String(value).trim()
    if (text) values.add(text)
  }
  return values
}

function checkStandalone(html: string, privateValues: Set<string>) {
  const doc = parse(html, { treeAdapter: adapter })
  const ids = new Set(selectAll<DOM['node'], DOM['element']>('[id]', doc).map(n => n.attribs.id))
  const fragment = (url: string) => {
    if (!url.startsWith('#')) return false
    try { return ids.has(decodeURIComponent(url.slice(1))) } catch { return false }
  }
  function checkContent(value: string) {
    if (/(?:\b[a-z]:[\\/]|\bfile:\/|\.xlsx\b|\.guoling[\\/]|\b(?:keyColumn|keyValue|valueColumn|sourceId|scheduleSourceId|sourceVersion)\b|联系人电话|内部备注)/i.test(value))
      throw new Error('独立网页包含私有路径、工作簿或绑定信息。')
    if (/^data:image\/[^;,]+;base64,[a-z\d+/=\s]+$/i.test(value)) return
    for (const secret of privateValues)
      if (/^(?:.|\d{1,4})$/u.test(secret) ? value.trim() === secret : value.includes(secret))
        throw new Error('独立网页包含排期中的非公开数据。')
  }
  function resource(key: string, url: string): undefined {
    if (key === 'srcset') mapSrcsetUrls(url, item => resource('src', item))
    else if (!fragment(url) && !/^(?:#|about:blank)$|^data:(?!text\/html\b)/i.test(url)) throw new Error('独立网页存在未解决的引用。')
  }
  function style(css: string) {
    checkContent(css)
    for (const { reference } of [...cssUrlReferences(css, true), ...cssImportReferences(css)]) resource('url', reference)
  }
  function checkScriptReferences(code: string, type = '') {
    checkContent(code)
    if (code.trim() && /(?:^|[+/])json$|^(?:importmap|speculationrules)$/i.test(type))
      return JSON.parse(code, (key, value: unknown) => {
        checkContent(key)
        if (typeof value === 'string' || typeof value === 'number') checkContent(String(value))
        return value
      })
    const assignment = /(?<!\.dataset)\.(?:setAttribute\s*\(\s*["'])?(srcset|src|href|poster|action|formAction)(?:["']\s*,|\s*=)\s*(["'])(.*?)\2/gi
    for (const [, key, , url] of code.matchAll(assignment)) resource(key.toLowerCase(), url.trim())
  }
  const boundary = /^(?:html|head|body|address|article|aside|blockquote|br|caption|dd|details|dialog|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|iframe|li|main|nav|ol|option|p|pre|section|summary|table|td|th|tr|ul|svg|text|title|desc)$/
  // Join inline text split by formatting, keeping separate blocks independent.
  function collect(node: DOM['node']): string {
    if (adapter.isTextNode(node)) { checkContent(node.data); return node.data }
    const text = 'children' in node ? node.children.map(collect).join('') : ''
    if (!adapter.isElementNode(node)) return text
    const { name, attribs } = node
    if (name === 'use' && !fragment(attribs.href?.trim() ?? '')) throw new Error('SVG use 必须指向本文档已有的图形。')
    for (const [key, raw] of Object.entries(attribs)) {
      const value = raw.trim()
      if (/^(href|src|srcset|poster|action|formaction)$/.test(key) || name === 'object' && key === 'data') resource(key, value)
      if (key === 'href' && /^data:text\/css[;,]/i.test(value)) style(decodeTextDataUrl(value))
      if (/^(?:style|fill|stroke|filter|mask|clip-path|marker-(?:start|mid|end))$/.test(key)) style(value)
      if (name === 'script' && key === 'src' && /^data:/i.test(value)) checkScriptReferences(decodeTextDataUrl(value))
      if (node.namespace === 'http://www.w3.org/2000/svg' && /^\d{1,4}$/.test(value) &&
          /^(?:x[12]?|y[12]?|cx|cy|r|rx|ry|width|height|font-size|stroke-width|(?:fill-|stroke-)?opacity)$/.test(key)) continue
      if (/^on[a-z]+$/i.test(key)) checkScriptReferences(value)
      else checkContent(value)
    }
    if (name === 'script') { checkScriptReferences(text, attribs.type?.split(';')[0]); return '' }
    if (name === 'style') { style(text); return '' }
    if (!boundary.test(name)) return text
    checkContent(text)
    return '\n'
  }
  checkContent(collect(doc))
}

/** Main supplies an authorized new destination. Only a written program can be checked offline. */
export async function exportPosterStandalone(owner: DocumentSession, receipt: PosterReceipt, destination: string): Promise<PosterReceipt> {
  const current = await owner.drain()
  if (!receipt.linksReadable || !receipt.targetReadable || current.dirty || current.documentId !== receipt.documentId ||
      current.binding.kind !== 'file' || current.binding.path !== receipt.savedPath ||
      current.epoch !== receipt.epoch || receipt.savedRevision !== 'r' + current.revision || !/\.html$/i.test(destination))
    throw new Error('请先核对并保存当前版本，再单独导出。')
  validateExportDestination(destination, 'html-offline')
  const reader = await prepareGlxReader(owner, current,
    { profile: 'safe', scope: { programPath: receipt.targetPath } })
  const warnings = reader.warnings(false)
  if (warnings.length) throw new Error('存在外部依赖，未导出独立网页。' + warnings.join('、'))
  checkStandalone(new TextDecoder().decode(reader.bytes), await privateScheduleValues(current, receipt))
  await owner.withFileLease(async lease => {
    const live = lease.read()
    if (live.documentId !== current.documentId || live.epoch !== current.epoch || live.revision !== current.revision ||
        live.dirty || !isDeepStrictEqual(live.binding, current.binding)) throw new Error('工程已变化，请重新核对保存版本。')
    await workbenchExportWriter.writeNew(destination, reader.bytes)
  })
  return { ...receipt, exportedRevision: 'r' + current.revision, exportedStandalonePath: destination, openedOffline: false }
}

type PageCheck = Target['locators'] & Pick<PosterReceipt, 'expected'>
export type PageRenderIssue =
  | { kind: 'missing-required-image' | 'image-load-failed' | 'clipped-text'; target: string }
  | { kind: 'text-overlap'; target: string; other: string }
type RenderCheck = { requiredImage: boolean }
export type PageRenderReport = { issues: PageRenderIssue[]; visibleImages: number }

/** This function crosses the reader boundary via toString() and Playwright evaluate.
 * Keep the DOM helpers inside it. Only the locator contract verifies a bound GLX poster. */
export function inspectPosterPage(locators: RenderCheck): Promise<PageRenderReport>
export function inspectPosterPage(locators: PageCheck, expected?: PageCheck['expected']): Promise<boolean>
export async function inspectPosterPage(locators: PageCheck | RenderCheck, expected?: PageCheck['expected']) {
  await document.fonts.ready
  const definitions = 'defs,symbol,clipPath,mask,pattern,marker,foreignObject,metadata,title,desc,[hidden]'
  function hidden(style: CSSStyleDeclaration) {
    return style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) === 0
  }
  function clips(overflow: string, svg = false) {
    // An inline SVG can paint outside its viewport when overflow is visible.
    return svg ? overflow !== 'visible' : overflow === 'hidden' || overflow === 'clip'
  }
  function visible(node: Element, whole = true, rect = node.getBoundingClientRect(), clipSelf = false) {
    if (!(rect.width > 0 && rect.height > 0) || node.closest(definitions)) return false
    let left = rect.left, top = rect.top, right = rect.right, bottom = rect.bottom
    for (let parent: Element | null = node; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent)
      if (hidden(style)) return false
      if (style.position === 'fixed') {
        left = Math.max(left, 0)
        top = Math.max(top, 0)
        right = Math.min(right, window.innerWidth)
        bottom = Math.min(bottom, window.innerHeight)
      }
      // A text range can overflow its own box as well as its ancestors.
      if (parent === node && !clipSelf) continue
      const svg = parent instanceof SVGSVGElement
      const clipX = clips(style.overflowX, svg)
      const clipY = clips(style.overflowY, svg)
      if (!clipX && !clipY) continue
      const box = parent.getBoundingClientRect()
      // DOMRects are in viewport coordinates. Client metrics are untransformed layout pixels.
      const sx = parent instanceof HTMLElement && parent.offsetWidth ? box.width / parent.offsetWidth : 1
      const sy = parent instanceof HTMLElement && parent.offsetHeight ? box.height / parent.offsetHeight : 1
      const x = box.left + parent.clientLeft * sx, y = box.top + parent.clientTop * sy
      if (clipX) {
        left = Math.max(left, x)
        right = Math.min(right, svg ? box.right : x + parent.clientWidth * sx)
      }
      if (clipY) {
        top = Math.max(top, y)
        bottom = Math.min(bottom, svg ? box.bottom : y + parent.clientHeight * sy)
      }
    }
    return right > left && bottom > top && (!whole ||
      left === rect.left && top === rect.top && right === rect.right && bottom === rect.bottom)
  }
  const images = document.querySelectorAll<HTMLImageElement | SVGImageElement>('img,svg image')
  async function decoded(node: HTMLImageElement | SVGImageElement | string) {
    const url = typeof node === 'string' ? node : node instanceof HTMLImageElement ? node.currentSrc : node.href.baseVal
    if (!url?.startsWith('data:image/')) return false
    const image = node instanceof HTMLImageElement ? node : new Image()
    if (image !== node) image.src = url
    try { await image.decode(); return true } catch { return false }
  }
  if ('requiredImage' in locators) {
    const issues: PageRenderIssue[] = []
    let visibleImages = 0
    for (const node of images) {
      if (node.closest(definitions)) continue
      const src = node instanceof HTMLImageElement ? node.getAttribute('src') : node.href.baseVal
      if (src && !src.startsWith('data:')) continue
      if ((node instanceof HTMLImageElement && node.complete && node.naturalWidth === 0) || !await decoded(node)) {
        const name = node.getAttribute('alt') || node.id || '内嵌图片'
        issues.push({ kind: 'image-load-failed', target: name.slice(0, 100) })
      } else if (visible(node, false)) visibleImages++
    }
    for (const node of document.querySelectorAll('*')) {
      const background = getComputedStyle(node).backgroundImage
      if (!background || background === 'none' || !visible(node, false)) continue
      for (const [, url] of background.matchAll(/url\("(data:image\/[^"]+)"\)/gi)) {
        if (await decoded(url)) visibleImages++
        else issues.push({ kind: 'image-load-failed', target: node.id.slice(0, 100) || '背景图片' })
      }
    }
    if (locators.requiredImage && !visibleImages && !issues.length) issues.push({ kind: 'missing-required-image', target: '主图' })

    function hiddenPage(node: Element) {
      for (let el: Element | null = node; el; el = el.parentElement) {
        const style = getComputedStyle(el)
        if (style.display === 'none' || el instanceof HTMLElement && hidden(style)) return true
      }
      return false
    }
    const groups = new Map<Element, { rect: DOMRect; text: string }[]>()
    const keyText = 'svg text, #date, time, [id$="-date"], #remaining'
    for (const node of document.querySelectorAll(keyText + ', h1, h2, p, span, div')) {
      const key = node.matches(keyText)
      if (!key && (node.childElementCount || !/^(absolute|fixed)$/.test(getComputedStyle(node).position))) continue
      const text = node.textContent?.trim()
      if (!text || !node.parentElement || node.parentElement.closest('[hidden],dialog:not([open]),details:not([open])')
        || node.closest('defs,symbol,clipPath,mask,pattern,marker,[aria-hidden="true"],[role="presentation"]')) continue
      if (key && hiddenPage(node)) continue
      const style = getComputedStyle(node)
      const clipSelf = node instanceof HTMLElement && (clips(style.overflowX) || clips(style.overflowY))
      let rect = node.getBoundingClientRect()
      if (!key || clipSelf) {
        // The element may span the entire row even when its glyphs do not.
        const range = document.createRange()
        range.selectNodeContents(node)
        rect = range.getBoundingClientRect()
      }
      const target = text.slice(0, 100)
      if (!visible(node, true, rect, clipSelf)) {
        if (key) issues.push({ kind: 'clipped-text', target })
        continue
      }
      const group = node.closest('svg') ?? node.parentElement
      const siblings = groups.get(group) ?? []
      for (const other of siblings) {
        if (other.text === target) continue
        const box = other.rect
        const width = Math.min(rect.right, box.right) - Math.max(rect.left, box.left)
        const height = Math.min(rect.bottom, box.bottom) - Math.max(rect.top, box.top)
        if (width > 0 && height > 0 && width * height > .6 * Math.min(rect.width * rect.height, box.width * box.height)) {
          issues.push({ kind: 'text-overlap', target, other: other.text })
          break
        }
      }
      siblings.push({ rect, text: target })
      groups.set(group, siblings)
    }
    return { issues, visibleImages }
  }
  if (expected === undefined) expected = locators.expected
  function reading(selector: string, value?: string) {
    const node = document.getElementById(selector.slice(1))
    const text = node?.textContent?.trim()
    return node && text && (value === undefined || text === value) && visible(node) ? node : null
  }
  const date = reading(locators.date, expected?.date)
  if (!date) return false
  if ('badge' in locators) {
    const svg = date.closest('svg')
    const badge = document.getElementById(locators.badge.slice(1))
    if (!(date instanceof SVGTextElement) || !(badge instanceof SVGGElement) || !svg ||
        badge.closest('svg') !== svg || badge.contains(date) || !visible(badge)) return false
    const box = badge.getBBox()
    if (!(box.width > 0 && box.height > 0)) return false
    for (const node of svg.querySelectorAll('text'))
      if (!node.closest(definitions) && !visible(node)) return false
  } else if (!reading(locators.remaining, expected?.remaining)) return false
  if (!images.length) return false
  for (const node of images) {
    if (!await decoded(node) || !visible(node, false)) return false
  }
  return true
}

async function openReaderOffline(path: string, locators: PageCheck) {
  const check = '(' + inspectPosterPage.toString() + ')(' + JSON.stringify(locators) + ')'
  return withGlxReaderWindow(await readFile(path, 'utf8'), {}, check,
    async (_contents, ready, errors) => ready === true && !errors.length)
}

export async function openPosterOffline(receipt: PosterReceipt, openOffline = openReaderOffline): Promise<PosterReceipt> {
  if (!receipt.exportedStandalonePath || receipt.exportedRevision !== receipt.savedRevision)
    throw new Error('尚未导出对应保存版本的独立网页。')
  const openedOffline = await openOffline(receipt.exportedStandalonePath, { ...receipt.locators, expected: receipt.expected })
  return { ...receipt, openedOffline }
}

export function posterExportCovers(receipt: PosterReceipt, current: DocumentSnapshot, targetPath: string) {
  return receipt.stage === 'receipt' && receipt.documentId === current.documentId && receipt.epoch === current.epoch &&
    receipt.projectId === modelToProjectData(current.model).manifest.projectId && receipt.targetPath === targetPath &&
    receipt.savedRevision === 'r' + current.revision && receipt.exportedRevision === receipt.savedRevision &&
    !!receipt.exportedStandalonePath
}
