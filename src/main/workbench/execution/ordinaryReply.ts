import path from 'node:path'
import { boundedModelValue, MODEL_DELIVERY_BYTES, modelJsonBytes, modelJsonFits } from '../../../core/tools/modelDeliveryBudget'
import { indexHtmlElements, scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { scripts, syntax } from '../../../shared/html/programRouteSyntax'
import type { ExecutionRunRecord, ExecutionStart, ExecutionToolRecord } from '../../../shared/workbench/execution'
import type { HtmlFocus } from '../../../shared/workbench/executionDesktop'
import { validHomePath } from '../../../shared/workbench/conversations'
import { isInsideRoot, recordedPermissionMode } from '../../../shared/workbench/executionPermission'
import { readPageFrame, workflowPageSaves } from './effectivePageDraft'
import { savedFilePath, serviceToolOutcome } from '../../../core/tools/modelToolResult'
import { authorPageRange, htmlAuthorReadForEditing, rawPageRange } from '../../../core/tools/htmlAuthorRead'
import { hasHtmlTextOverrides } from '../../../shared/html/liveEdit'
import { htmlProgramTextOrigin, readHtmlAuthorField, readTarget } from '../../../core/tools/ToolTargets'
import type { ToolTarget } from '../../../shared/workbench/tools'
import { sourceDocumentVersion, type DocumentSnapshot } from '../../../shared/workbench/document'
import { isHtmlDocument } from '../../../shared/workbench/htmlDocumentExport'
import { pageSources, referencedSources, type PageSource } from '../../../shared/html/pageSources'
import { modelToProjectData } from '../../../core/v2/glxDocumentModel'
import { programSelections, selectedProgramOriginals } from './programSelectionContext'
import { sourceVersionAt, sourceVersionKey } from './sourceContext'
import type { DocumentRegistry } from '../../../core/documents/DocumentRegistry'
import type { AgentFileService } from '../../../core/tools/AgentFileTools'

export const FROZEN_HTML_DRAFT = 'frozen-html-draft'
export const FROZEN_HTML_INPUT = 'frozen-html-input'

export function copiedPages(tool: ExecutionToolRecord): string[] {
  if (tool.call.name !== 'file.copy' || tool.result?.kind !== 'read'
    || serviceToolOutcome(tool.call.name, tool.result)?.status !== 'written') return []
  const data = tool.result.data as { operation: { items?: { targetPath?: string; status: string }[] } }
  return data.operation.items?.flatMap(item => item.status === 'success' && item.targetPath && /\.html?$/i.test(item.targetPath)
    ? [item.targetPath] : []) ?? []
}
function pageName({ binding }: DocumentSnapshot) {
  return binding.kind === 'file' ? path.basename(binding.path) : binding.suggestedName
}

export function programWriteScope(target: ExecutionStart['documents'][number]['writable'][number]) {
  return target.kind === 'document' || (target.kind === 'course-surface' || target.kind === 'course-instance') && target.stateId == null
}

function programPage(snapshot: DocumentSnapshot, document: ExecutionStart['documents'][number]): SubmittedPage | undefined {
  if (document.selection?.some(target => target.kind !== 'course-surface' && target.kind !== 'course-instance' && target.kind !== 'source-asset')) return
  const data = modelToProjectData(snapshot.model)
  const selected = programSelections(data, snapshot.revision, document)
  const { paths, contexts } = selected
  const files = new Map<string, PageSource>()
  const read = (name: string) => {
    const value = data.files[name]
    return typeof value === 'string' ? value : undefined
  }
  for (const name of selectedProgramOriginals(selected)) {
    const text = read(name)
    if (text === undefined || files.has(name)) continue
    files.set(name, { path: name, text, script: /\.[cm]?js$/i.test(name) })
    if (/\.html?$/i.test(name)) for (const file of referencedSources(text, name, read).files) files.set(file.path, file)
  }
  if (!files.size) return
  let summaries = 0
  const material = ['当前 GLX 原件 ' + JSON.stringify({ revision: snapshot.revision, ...(paths.length && { originals: paths }),
    pages: contexts.map(selected => ({ pageId: selected.pageId, blockIds: selected.selection })) }),
    ...[...files.values()].map(file => {
      const header = JSON.stringify({ source: 'project', path: file.path }) + '\n'
      if (!/\.html?$/i.test(file.path) || !hasHtmlTextOverrides(file.text) && !file.text.includes('course-data')) return header + file.text
      const view = htmlAuthorReadForEditing(file.text, false, document.canvasPoint?.rendered)
      if (!view.authoring) return header + file.text
      const edits = summaries++ < 2 ? pageHandEdits(view) : '含人工局部改字，请用 file.read 核对。\n'
      return header + edits + '以下为创作源码节选，精确偏移以 file.read 的原件为准。\n' + view.source
    })].join('\n')
  return { snapshot, material, files: [...files.values()] }
}

type CaptionOrigin = NonNullable<ReturnType<typeof htmlProgramTextOrigin>>
function captionSource(origin: CaptionOrigin, entry: string) {
  return { file: origin.file.path || entry, field: origin.key, range: origin.range }
}

type PageReader = { files?: AgentFileService; registry: Pick<DocumentRegistry, 'findOpenFile'> }

// Retain the exact dependency for version checks and subsequent turns.
// A searchable presentation can contain only an index or a folded script.
export type PresentedSource = PageSource & { excerpt?: { path: string; text: string } }

export type SubmittedPage = {
  snapshot: DocumentSnapshot
  material: string
  indexedMaterial?: (previous?: PresentedSource[]) => { material: string; files: PresentedSource[]; entryComplete: boolean } | undefined
  pageFacts?: (previous?: PresentedSource[], presented?: PresentedSource[]) => string
  versions?: Map<string, string>
  files: PageSource[]
}

/** A file.read address, never replacement text. Keep setup, data, signatures,
 * anonymous callbacks and small bodies in place when the excerpt fits. */
function scriptExcerpt(text: string) {
  const folds: { from: number; to: number; marker: string; saving: number }[] = []
  let end = 0
  try {
    for (const node of syntax(scripts(text, 'module', undefined, 'interactive').inputs).nodes) {
      if (node.start < end) continue
      const fn = node.type === 'FunctionDeclaration' && node.id ? node
        : node.type === 'VariableDeclarator' && node.id.type === 'Identifier'
          && (node.init?.type === 'ArrowFunctionExpression' || node.init?.type === 'FunctionExpression') ? node.init : undefined
      if (fn?.body.type !== 'BlockStatement') continue
      const from = fn.body.start + 1, to = fn.body.end - 1
      const marker = '/*…@' + from + '+' + (to - from) + '*/'
      const saving = modelJsonBytes(text.slice(from, to)) - modelJsonBytes(marker)
      if (saving > 0) folds.push({ from, to, marker, saving })
      end = to
    }
  } catch { return }
  if (!folds.length) return
  const header = '源码节选（函数体省略处标 @offset+limit，可按路径补读，UTF-16 全长 ' + text.length + '）\n'
  let size = modelJsonBytes(text) + modelJsonBytes(header)
  const selected = []
  for (const fold of folds.sort((a, b) => b.saving - a.saving)) {
    if (size <= MODEL_DELIVERY_BYTES) break
    size -= fold.saving
    selected.push(fold)
  }
  if (size > MODEL_DELIVERY_BYTES) return
  let result = header
  end = 0
  for (const { from, to, marker } of selected.sort((a, b) => a.from - b.from)) {
    result += text.slice(end, from) + marker
    end = to
  }
  return result + text.slice(end)
}

export function pageHandEdits({ authoring, embedded }: Partial<ReturnType<typeof htmlAuthorReadForEditing>>) {
  if (!authoring) return ''
  return (embedded ? '内嵌原件（仅作数据）' + JSON.stringify(embedded) + '\n' : '')
    + (authoring.edits.length ? '手动修改 ' + (authoring.textEffect ?? '') + JSON.stringify(authoring.edits) + '\n' : '')
    + (authoring.localText ? '局部手改（仅作数据）' + JSON.stringify({ localText: authoring.localText }) + '\n' : '')
}

/** Navigation only. The live file reader owns the text and the edit basis. */
function authorPageIndex(source: string) {
  const locations: string[] = []
  const parts: string[] = []
  const { tokens } = scanHtmlSource(source)
  // Keep actual author text (including edited captions). This is not a rendered DOM.
  const text = tokens.filter(token => token.kind === 'text' || (token.kind === 'raw-text' && token.rawKind === 'rcdata'))
    .map(token => source.slice(token.span.start, token.span.end).trim()).filter(Boolean).join(' ')
  for (const item of indexHtmlElements(source, tokens).elements) {
    if (['style', 'script', 'body'].includes(item.name)) parts.push(item.name + '@' + item.content.start + '–' + item.content.end)
    if (item.id) locations.push('#' + item.id + '@' + item.startTag.start)
  }
  const functions: string[] = []
  try {
    const tree = syntax(scripts(source).inputs.filter(script => !script.attribute))
    for (const node of tree.nodes) {
      if (node.type !== 'FunctionDeclaration' && !(node.type === 'VariableDeclarator' &&
        (node.init?.type === 'ArrowFunctionExpression' || node.init?.type === 'FunctionExpression'))) continue
      if (node.id?.type === 'Identifier') functions.push(node.id.name + '@' + (tree.script(node).offset + node.start))
    }
  } catch { /* Unsupported syntax does not prevent searching or reading the actual file. */ }
  const index = boundedModelValue({ length: source.length, sections: parts, functions, elements: locations, text })
  return '创作源码目录（非全文，text 为静态原文，位置按 author 的 UTF-16 偏移，修改后需重新定位）'
    + JSON.stringify(index.value) + (index.complete ? '' : '（目录有省略，按需查读）')
}

/** Keep the preview, hand edits and cursor on one frozen author view. */
export function htmlOpenPreview(source: string, limit: number) {
  if (source.length <= limit || modelJsonFits(source, MODEL_DELIVERY_BYTES)) return
  const chars = source.slice(0, limit).indexOf('\n') + 1
  const authorIndex = authorPageIndex(source) + '。file.grep 查找，file.read 按 offset 和 limit 读片段或全文。'
  if (modelJsonBytes({ authorIndex }) < modelJsonBytes(source.slice(chars, limit))) return { chars, authorIndex }
}

export function hasPageQuote({ page }: HtmlFocus) {
  return !!(page && page.count > 1 && page.text?.trim())
}

/** Quotes are read context only. A preview element need not have a source target. */
export function htmlReferenceFacts({ page, element }: HtmlFocus) {
  return {
    ...(page && { page: { number: page.index + 1, count: page.count, title: page.title, text: page.text } }),
    ...(element && { element }),
  }
}

export function htmlSelectionFacts(snapshot: DocumentSnapshot, view: ReturnType<typeof htmlAuthorReadForEditing>,
  files: PageSource[], selection: readonly ToolTarget[] = []) {
  const { source } = view
  // As in file.grep, read positions refer to the author view. Only a contiguous
  // span of the complete file can be supplied to file.patch as range.
  type Span = { from: number; to: number }
  const location = (raw: Span, { from, to } = authorPageRange(view, raw)) => ({
    view: 'author', from, to,
    range: to > from && to - from === raw.to - raw.from ? { from: raw.from, to: raw.to } : undefined,
  })
  let remaining = MODEL_DELIVERY_BYTES
  const inline = (text: string) => {
    if (!modelJsonFits(text, remaining)) return
    remaining -= modelJsonBytes(text)
    return text
  }
  return selection.map(item => {
    if (item.kind === 'markdown-range') {
      if (view.embedded && snapshot.model.kind === 'text') return { view: 'raw', range: { from: item.from, to: item.to },
        value: inline(snapshot.model.source.slice(item.from, item.to)) }
      const position = location(item)
      return { ...position, value: inline(source.slice(position.from, position.to)) }
    }
    if (item.kind !== 'html-author-field') return { value: readTarget(snapshot.model, item) }
    if (view.embedded) return { value: inline(item.record.overrides.text ?? item.record.binding.baseline),
      path: item.record.binding.path, textIndex: item.record.binding.textIndex, frame: item.record.scope?.['html:frame'] }
    // Keep this description consistent with prepareHtmlAuthorFieldEdit.
    const { value, record } = readHtmlAuthorField(snapshot.model, item)
    const caption = htmlProgramTextOrigin(source, files, { ...item, record }, 'describe')
    const textEffect = item.field === 'text' && !item.source && !caption?.range
      ? caption === undefined ? '未确认对应的程序数据。改动前请核对原文。' : '无法唯一定位这处动态文字的程序数据。'
      : undefined
    const position = item.source && record.overrides[item.field] === undefined ? location(item.source)
      : caption && !caption.file.path && caption.range ? location(rawPageRange(view, caption.range), caption.range) : undefined
    const origin = caption ? captionSource(caption, pageName(snapshot)) : position && { file: pageName(snapshot) }
    const literal = caption && caption.range ? caption.file.text.slice(caption.range.from, caption.range.to)
      : position?.range && source.slice(position.from, position.to)
    return { value, path: record.binding.path, textIndex: record.binding.textIndex, textEffect,
      ...(origin && { source: { ...origin, ...position, oldText: literal && literal !== value ? inline(literal) : undefined } }) }
  })
}

/** Include the actual author source and edits, without inspector commands, handles or the editor runtime. */
function htmlMaterial(input: ExecutionStart, snapshot: DocumentSnapshot, view: ReturnType<typeof htmlAuthorReadForEditing>,
  files: PageSource[], versions?: Map<string, string>): SubmittedPage {
  const { source } = view
  const page = input.documents.find(doc => doc.documentId === snapshot.documentId)!
  const picked = htmlSelectionFacts(snapshot, view, files, page.selection)
  const root = input.workspaceRoot
  // Imported/untitled attachments have no workspace identity. In particular,
  // never bind a draft asset to a similarly named file found on disk.
  const entry = versions?.size && root && snapshot.binding.kind === 'file' && isInsideRoot(root, snapshot.binding.path)
    ? snapshot.binding.path : undefined
  const permission = recordedPermissionMode(input.permission)
  const member = (file?: PageSource) => {
    if (!entry || !root) return JSON.stringify(file?.path ?? pageName(snapshot))
    const absolute = file ? path.resolve(path.dirname(entry), file.path) : entry
    const version = file ? sourceVersionAt(versions, absolute) : sourceDocumentVersion(snapshot)
    // A separately pinned document has its own grant, even when also linked by this page.
    const grant = file && input.documents.find(({ documentId, epoch, revision }) => epoch && revision !== undefined
      && sourceDocumentVersion({ documentId, epoch, revision }) === version) || page
    const access = permission === 'read-only' || !grant.writable.length ? '只读' : !grant.writable.some(scope => scope.kind === 'document')
      ? '仅作参考，编辑以所附授权为准' : permission === 'ask' ? '修改前询问' : '按工作区权限可改'
    return JSON.stringify({ path: path.relative(root, absolute).split(path.sep).join('/'), version, access })
  }
  const identity = ['当前网页 ' + member(),
    ...(picked.length ? ['选区 ' + JSON.stringify(picked)] : []), pageHandEdits(view)].filter(Boolean)
  const render = (body: string, sources: PresentedSource[] = files) => [...identity, body,
    ...sources.map(file => member(file) + '\n' + (file.excerpt?.text ?? file.text))].filter(Boolean).join('\n')
  const material = render(source)
  return { snapshot, material, files, versions, pageFacts(previous, presented = files) {
    const known = new Map(previous?.map(file => [file.path, file]))
    const changed: PresentedSource[] = [], retained: PresentedSource[] = []
    for (const file of presented) {
      const before = known.get(file.path)
      ;(before?.text === file.text && before.excerpt?.text === file.excerpt?.text ? retained : changed).push(file)
    }
    return render(files.length || known.size ? '沿用的关联源码 [' + retained.map(member).join(',') + ']' : '', changed)
  }, indexedMaterial(previous) {
    let body = source
    // Runtime pages often share one script. Never fabricate a source range from a page
    // number. In a searchable workspace, give the actual rendered quote, hand edits and
    // selected author fields first. The current source is still available on demand.
    if (page.htmlReferences?.some(hasPageQuote)) {
      body = '已附所引页面的画面文字。源文件含其他页面，按需用 file.grep 定位、file.read 补读当前稿。'
    } else if (!modelJsonFits(source, MODEL_DELIVERY_BYTES)) {
      const index = authorPageIndex(source)
      if (Buffer.byteLength(index) < Buffer.byteLength(source)) body = index
    }
    const known = new Map(previous?.map(file => [file.path, file]))
    const presented: PresentedSource[] = files.map(file => {
      if (!entry || picked.some(item => 'source' in item && item.source?.file === file.path)) return file
      const absolute = path.resolve(path.dirname(entry), file.path)
      if (!sourceVersionAt(versions, absolute)?.startsWith('sha256:')) return file
      const prior = known.get(file.path)
      if (prior?.text === file.text) return prior
      if (modelJsonFits(file.text, MODEL_DELIVERY_BYTES)) return file
      // Even opaque code and data-heavy sources have a precise read address.
      // Keep the same partial-read semantics when a disk version changes.
      const text = (file.script && scriptExcerpt(file.text))
        || '仅索引（UTF-16 全长 ' + file.text.length + '，可按路径查词或分段读原文）。'
      return { ...file, excerpt: { path: absolute, text } }
    })
    if (body === source && !presented.some(file => file.excerpt)) return
    return { material: render(body, presented), files: presented, entryComplete: body === source }
  } }
}

/** Source files outside the submitted page and oversized inputs need the existing file / read environment. */
export async function ordinaryPage(input: ExecutionStart, snapshot: DocumentSnapshot, runId: string,
  reader: PageReader): Promise<SubmittedPage | undefined> {
  const page = input.documents[0]
  if (!input.selectionSource || !input.inputContext
    || input.directOutput || input.workflow || input.orchestration || input.studioProposal || input.skills?.length
    || input.fileContext?.references.length || input.fileContext?.officeCard || input.webAuthorization || input.materials
    || input.capabilityProfile || input.context?.length
    || input.inputContext.attachments.some(item => item.delivery === 'source' || item.representationId === 'original-file'
      || item.role === 'target' || item.region)
    || input.inputContext.context.some(item => item.provenance.kind !== 'history')) return
  if (snapshot.model.resources.glx) {
    if (input.contentOutput || input.permission !== 'read-only' && !page.writable.some(programWriteScope)) return
    return programPage(snapshot, page)
  }
  return currentHtmlManuscript(input, snapshot, runId, reader)
}

/** Source projection for a bound page. Multi-document turns keep their own
 * complete material context and never inherit a single-page history. */
export async function currentHtmlManuscript(input: ExecutionStart, snapshot: DocumentSnapshot, runId: string, reader: PageReader) {
  const page = input.documents.find(doc => doc.documentId === snapshot.documentId)
  if (!page || !isHtmlDocument(snapshot) || snapshot.model.kind !== 'text' || snapshot.model.resources.glx
    || page.selection?.some(item => item.kind !== 'html-author-field' && item.kind !== 'markdown-range')) return
  const focus = page.selection?.find(item => item.kind === 'html-author-field')
  const quote = page.htmlReferences?.[0]
  const view = htmlAuthorReadForEditing(snapshot.model.source, false,
    focus?.record.overrides.text ?? focus?.record.binding.baseline ?? quote?.element?.label ?? quote?.page?.text ?? input.instruction.slice(-2048))
  const { resources, files, versions } = await htmlSourceInputs(input, snapshot, runId, view.source, reader)
  if (!files) return
  return htmlMaterial(input, { ...snapshot, model: { ...snapshot.model, resources } }, view, files, versions)
}

/** Keep the sources of an explicit copy independent of how much fits inline. */
export async function htmlSourceInputs(input: ExecutionStart, snapshot: DocumentSnapshot, runId: string, source: string,
  { files: service, registry }: PageReader) {
  const held = snapshot.model.resources
  if (snapshot.binding.kind === 'untitled' || !input.workspaceRoot || !service?.pageSource) {
    const { complete, files } = pageSources(source, held)
    return { resources: held, files: complete && (snapshot.binding.kind === 'untitled' || !files.length) ? files : undefined }
  }
  const base = path.dirname(snapshot.binding.path)
  const context = { runId, workspaceRoot: input.workspaceRoot, permission: recordedPermissionMode(input.permission) }
  // The entry or an open dependency can now refer to files absent at open.
  // Freeze its actual export set, never the paths in the eventual reply.
  const open = Object.keys(held.assets).some(name => registry.findOpenFile(path.resolve(base, name)))
  const resources = (snapshot.dirty || open ? await service.pageResources?.(context, snapshot) : undefined) ?? held
  const { complete, files } = pageSources(source, resources)
  if (!files.length) return { resources, files: complete ? files : undefined }
  const assets = { ...resources.assets }
  const versions = new Map<string, string>()
  for (const { path: name, text } of files) {
    try {
      const file = path.resolve(base, name)
      const member = await service.pageSource(context, file)
      versions.set(sourceVersionKey(versions, file), member.version)
      if (member.source !== text) assets[name] = new TextEncoder().encode(member.source)
    } catch { continue }
  }
  const updated = { ...resources, assets }
  const graph = pageSources(source, updated)
  return { resources: updated, versions, files: graph.complete && graph.files.every(file => sourceVersionAt(versions, path.resolve(base, file.path))) ? graph.files : undefined }
}

/** Only durable effects can deliver a work. A message has no destination. */
export function writtenPages(record: ExecutionRunRecord): string[] {
  if (record.input.directOutput || record.input.permission === 'read-only' || record.workflow && record.workflow.status !== 'completed'
    || record.delegatedBy || record.frozenReview) return []
  const paths = new Set(workflowPageSaves(record).map(tool => savedFilePath(tool)!))
  const pageWrites = record.workflow && new Set(record.tools.filter(t => !t.origin && t.call.name === 'html.create')
    .map(t => t.callId + ':write'))
  for (const tool of record.tools) {
    if (tool.state !== 'returned' || tool.result?.kind !== 'read') continue
    // Other host outputs stay with the graph. An ordinary html.create
    // still runs its own file.write through the host after a graph.
    if (pageWrites && tool.origin === 'host' && !pageWrites.has(tool.callId)) continue
    for (const file of copiedPages(tool)) paths.add(file)
    const data = tool.result.data as { path?: string; saved?: boolean } | null
    if (data?.saved && typeof data.path === 'string' && /\.html?$/i.test(data.path)
      && serviceToolOutcome(tool.call.name, tool.result)?.status === 'written') paths.add(data.path)
  }
  return [...paths]
}

/** A host-only handoff can lose its live document across a restart. This is
 * historical evidence, never a new binding, default target or write grant. */
export function coldPageDelivery(prior: ExecutionRunRecord, input: ExecutionStart, documentId: string) {
  const root = input.workspaceRoot
  if (!root || !prior.input.workspaceRoot || input.workspaceId !== prior.input.workspaceId
    || path.relative(root, prior.input.workspaceRoot)) return
  const [file, other] = writtenPages(prior)
  if (!file || other || !path.isAbsolute(file)) return
  const relative = path.relative(root, file).split(path.sep).join('/')
  if (!validHomePath(relative)) return
  const last = prior.tools.findLast(tool => tool.origin === 'host' && tool.call.name === 'view.check')
  const frame = readPageFrame(last?.result)
  const check = frame?.identity?.documentId === documentId ? frame.check : undefined
  const first = check?.steps?.[0]?.result
  const detail = check?.status !== 'unverified' ? ''
    : first?.kind === 'error' && first.code === 'view-check-target-missing'
      ? '，交互首步未找到目标，结果未核实' : '，交互结果未核实'
  return '上轮已保存 ' + JSON.stringify(relative) + detail + '（仅为历史回执）'
}

export function selectedHtmlField(documents: ExecutionStart['documents']) {
  const document = documents.length === 1 ? documents[0] : undefined
  const target = document?.selection?.length === 1 ? document.selection[0] : undefined
  return target?.kind === 'html-author-field' && target.field === 'text'
    ? { documentId: document!.documentId, epoch: document!.epoch, authorKey: target.authorKey } : undefined
}

/** Do not replace one field with a labelled example or a list of alternatives. */
export function hasTextAlternatives(reply: string, original?: string) {
  const labels = (text: string) => text.match(/^\s*(?:版本|方案|选项|version|option)\s*[一二三四五六七八九十\dA-Z]+[：:.、]/gmi)?.map(label => label.trim())
  const options = labels(reply)
  // An existing list is editable body copy, including its option labels.
  const before = original && labels(original)
  if (before && before.length === options?.length && before.every((label, i) => label === options[i])) return false
  return /^(?:以下(?:是|为)?|下面(?:是|为)?)?(?:示例|举例|例如|参考写法|改写建议|example)\s*(?:如下)?[：:]/i.test(reply.trim())
    || (options?.length ?? 0) > 1
}

/** A reference supplied as a source needs a read, not a production workflow. */
export function ordinaryInput(input: ExecutionStart, recovery = false) {
  // Main freezes the conversation/vision role and the submitted input together.
  // Engine callers that supply their own task and environment retain that environment.
  const context = input.inputContext
  // A referenced file needs its own tools up front. Once the calls have
  // settled, a source inspected for a new page is like any other attachment.
  const referenced = !!input.fileContext?.references.length
  if (!(input.selectionSource && context && context.context.every(item => item.provenance.kind === 'history') && !input.context?.length
    && !input.directOutput && !input.studioProposal && !input.orchestration && !input.workflow
    && (!input.capabilityProfile || recovery && (input.capabilityProfile === 'general' || referenced && input.capabilityProfile === 'office'))
    && !input.skills?.length && !input.documents.length && !input.contentOutput && (!referenced || recovery) && !input.fileContext?.officeCard
    && !input.boundReadPaths?.length && !input.materials && !input.webAuthorization
    && context.attachments.every(item => item.role !== 'target' && !item.region))) return
  return referenced || context.attachments.some(item => item.delivery === 'source' || item.representationId === 'original-file') ? 'source' : 'inline'
}
