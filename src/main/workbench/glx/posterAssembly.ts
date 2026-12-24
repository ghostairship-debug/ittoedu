import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { parse as parseScript, type Expression, type SpreadElement } from 'acorn'
import { parse, type DefaultTreeAdapterMap } from 'parse5'
import { documentOperationDigest } from '../../../core/documents/documentDigest'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { deliveryFiles } from '../../../core/v2/glxDeliveryFiles'
import { bindSchedule } from '../../../core/v2/guolingLinkage'
import { controlledTextOverwritten, decodeTextDataUrl, simpleAliases, textTarget } from '../../../core/v2/guolingLinkageTargets'
import { buildToc, type ProjectData } from '../../../core/v2/guolingProject'
import { locateScheduleRecord, scheduleValue } from '../../../core/v2/tableDrivenUpdate'
import { cssImportReferences, cssUrlReferences } from '../../../shared/composition/projectReferences'
import { property, string, syntax } from '../../../shared/html/programRouteSyntax'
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

function checkSrcset(value: string, reference: (url: string) => void) {
  mapSrcsetUrls(value, url => { reference(url); return undefined })
}

function checkScriptReferences(code: string, module: boolean, checkContent: (value: string) => void,
  reference: (url: string) => void) {
  const root = parseScript(code, { ecmaVersion: 'latest', sourceType: module ? 'module' : 'script',
    allowReturnOutsideFunction: true })
  const ast = syntax([{ root, code, module, offset: 0 }])
  const resolve = simpleAliases(ast)
  const stringOf = (node?: Expression | SpreadElement) => node && node.type !== 'SpreadElement' ? string(resolve(node)) : undefined
  function attribute(key: string | null | undefined, value?: Expression | SpreadElement) {
    if (!key || !/^(?:src|srcset|href|poster|action|form[Aa]ction)$/.test(key)) return
    const url = stringOf(value)?.trim()
    if (url == null) return
    if (key === 'srcset') checkSrcset(url, reference)
    else reference(url)
  }
  for (const node of ast.nodes) {
    const literal = string(node)
    if (literal) checkContent(literal)
    let url: string | null | undefined
    if (node.type === 'AssignmentExpression' && node.left.type === 'MemberExpression')
      attribute(property(node.left.property, node.left.computed), node.right)
    if (node.type === 'CallExpression') {
      const { callee, arguments: args } = node
      const name = callee.type === 'Identifier' ? callee.name :
        callee.type === 'MemberExpression' && property(callee.property, callee.computed)
      if (name === 'setAttribute') attribute(stringOf(args[0])?.toLowerCase(), args[1])
      if (name === 'fetch') url = stringOf(args[0])
    }
    if (node.type === 'ImportExpression' || node.type === 'ImportDeclaration') url = string(node.source)
    if (url != null) reference(url.trim())
  }
}

/** Inspect the exact reader that will be written. Template content is delivered
 * too, but its IDs cannot satisfy a reference in the containing document. */
function checkStandalone(html: string, privateValues: Set<string>) {
  const ids = new Set<string>()
  const elements: DefaultTreeAdapterMap['element'][] = []
  function checkContent(value: string) {
    if (/(?:\b[a-z]:[\\/]|\bfile:\/|\.xlsx\b|\.guoling[\\/]|\b(?:keyColumn|keyValue|valueColumn|sourceId|scheduleSourceId|sourceVersion)\b|联系人电话|内部备注)/i.test(value))
      throw new Error('独立网页包含私有路径、工作簿或绑定信息。')
    // A one-character flag is evidence only as a complete value, never as
    // part of an unrelated date, coordinate or binary image encoding.
    if (/^data:image\/[^;,]+;base64,[a-z\d+/=\s]+$/i.test(value.trim())) return
    for (const secret of privateValues) {
      const scalar = secret.length === 1 || /^\d{1,4}$/.test(secret)
      if (scalar ? value.trim() === secret : value.includes(secret))
        throw new Error('独立网页包含排期中的非公开数据。')
    }
  }
  // Inline formatting does not interrupt a phone number or note. Keep
  // separate paragraphs, table cells and SVG text layers independent.
  const boundary = /^(?:html|head|body|address|article|aside|blockquote|br|caption|dd|details|dialog|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|iframe|li|main|nav|ol|option|p|pre|section|summary|table|td|th|tr|ul|svg|text|title|desc)$/
  let run: string[] = []
  function flush() {
    if (run.length > 1) checkContent(run.join(''))
    run = []
  }
  function collect(node: DefaultTreeAdapterMap['node'], active: boolean) {
    if ('value' in node) {
      checkContent(node.value)
      run.push(node.value)
      return
    }
    const block = 'tagName' in node && boundary.test(node.tagName)
    if (block) flush()
    if ('tagName' in node) {
      elements.push(node)
      const id = node.attrs.find(a => a.name === 'id')?.value
      if (active && id) ids.add(id)
      if (node.tagName === 'script' || node.tagName === 'style') return
      if ('content' in node) {
        const outer = run
        run = []
        collect(node.content, false)
        flush()
        run = outer
      }
    }
    if ('childNodes' in node) for (const child of node.childNodes) collect(child, active)
    if (block) flush()
  }
  collect(parse(html), true)
  flush()
  function script(code: string, type = '') {
    checkContent(code)
    if (!code.trim()) return
    if (/(?:^|[+/])json$|^(?:importmap|speculationrules)$/.test(type)) {
      JSON.parse(code, (key, value: unknown) => {
        checkContent(key)
        if (typeof value === 'string' || typeof value === 'number') checkContent(String(value))
        return value
      })
    } else if (!type || /^(?:module|(?:text|application)\/(?:java|ecma)script)$/.test(type))
      checkScriptReferences(code, type === 'module', checkContent, reference)
  }
  function style(css: string) {
    checkContent(css)
    const urls = [...cssUrlReferences(css, true), ...cssImportReferences(css)]
    for (const url of new Set(urls.map(item => item.reference))) reference(url)
  }
  function fragment(url: string) {
    return url.startsWith('#') && ids.has(decodeURIComponent(url.slice(1)))
  }
  function reference(url: string, hyperlink = false) {
    if (url === '#' || fragment(url) || /^about:blank$/i.test(url)) return
    if (/^data:/i.test(url)) {
      if (/^data:text\/css[;,]/i.test(url)) style(decodeTextDataUrl(url))
      if (/^data:text\/html[;,]/i.test(url)) checkStandalone(decodeTextDataUrl(url), privateValues)
      return
    }
    if (hyperlink && /^(?:https?:|mailto:|tel:)/i.test(url) && !/\.xlsx\b/i.test(url)) return
    throw new Error('独立网页存在未解决的引用。')
  }
  for (const node of elements) {
    const { tagName: name, attrs } = node
    const type = attrs.find(a => a.name === 'type')?.value.split(';')[0].trim().toLowerCase()
    if (name === 'script' || name === 'style') {
      const content = node.childNodes.map(child => 'value' in child ? child.value : '').join('')
      if (name === 'style') style(content)
      else script(content, type)
    }
    const href = (key: string) => key === 'href' || key === 'xlink:href'
    if (name === 'use' && !attrs.some(attr => href(attr.name))) throw new Error('SVG use 缺少引用。')
    for (const attr of attrs) {
      const key = attr.name, value = attr.value.trim()
      if (name === 'use' && href(key)) {
        if (!fragment(value)) throw new Error('SVG use 必须指向本文档已有的图形。')
      } else if (key === 'srcdoc') checkStandalone(value, privateValues)
      else if (key === 'srcset') checkSrcset(value, reference)
      else if (key === 'style' || /^(?:fill|stroke|filter|mask|clip-path|marker-(?:start|mid|end))$/.test(key)) style(value)
      else if (/^on[a-z]+$/.test(key)) script(value)
      else if (href(key) || key === 'src' || key === 'poster' || name === 'object' && key === 'data' ||
          name === 'form' && key === 'action' || (name === 'button' || name === 'input') && key === 'formaction') {
        reference(value, name === 'a' || name === 'area')
        if (name === 'script' && /^data:/i.test(value)) script(decodeTextDataUrl(value), type)
      }
      // A numeric drawing parameter is not a private text field.
      if (node.namespaceURI === 'http://www.w3.org/2000/svg' && /^\d{1,4}$/.test(value) &&
          /^(?:x[12]?|y[12]?|cx|cy|r|rx|ry|width|height|font-size|stroke-width|(?:fill-|stroke-)?opacity)$/.test(key)) continue
      checkContent(attr.value)
    }
  }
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

/** Shared by the isolated desktop reader and the file:// browser check. Runs in the page. */
export async function inspectPosterPage(locators: PageCheck, expected = locators.expected) {
  await document.fonts.ready
  const definitions = 'defs,symbol,clipPath,mask,pattern,marker,foreignObject,metadata,title,desc,[hidden]'
  function visible(node: Element, whole = true) {
    const rect = node.getBoundingClientRect()
    if (!(rect.width > 0 && rect.height > 0) || node.closest(definitions)) return false
    let left = rect.left, top = rect.top, right = rect.right, bottom = rect.bottom
    for (let parent: Element | null = node; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent)
      if (style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) === 0) return false
      if (parent === node) continue
      const svg = parent instanceof SVGSVGElement
      const clipX = svg || /^(hidden|clip)$/.test(style.overflowX)
      const clipY = svg || /^(hidden|clip)$/.test(style.overflowY)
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
  const images = document.querySelectorAll<HTMLImageElement | SVGImageElement>('img,svg image')
  if (!images.length) return false
  for (const node of images) {
    const url = node instanceof HTMLImageElement ? node.currentSrc : node.href.baseVal
    if (!url?.startsWith('data:image/')) return false
    const image = node instanceof HTMLImageElement ? node : new Image()
    if (image !== node) image.src = url
    try { await image.decode() } catch { return false }
    if (!visible(node, false)) return false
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
