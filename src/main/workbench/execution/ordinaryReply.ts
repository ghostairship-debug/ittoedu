import path from 'node:path'
import { boundedModelValue, MODEL_DELIVERY_BYTES, modelJsonBytes, modelJsonFits } from '../../../core/tools/modelDeliveryBudget'
import { indexHtmlElements, scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { scripts, syntax } from '../../../shared/html/programRouteSyntax'
import type { ExecutionRunRecord, ExecutionStart, ExecutionToolRecord } from '../../../shared/workbench/execution'
import { recordedPermissionMode } from '../../../shared/workbench/executionPermission'
import { toolRegistration } from '../../../core/tools/ToolCatalog'
import { serviceToolOutcome } from '../../../core/tools/modelToolResult'
import { authorPageRange, htmlAuthorRead, rawPageRange } from '../../../core/tools/htmlAuthorRead'
import { containsTarget, htmlProgramTextOrigin, readHtmlAuthorField, readTarget, replaceCourseAuthorField } from '../../../core/tools/ToolTargets'
import type { ToolTarget } from '../../../shared/workbench/tools'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import { isHtmlDocument } from '../../../shared/workbench/htmlDocumentExport'
import { pageSources, referencedSources, type PageSource } from '../../../shared/html/pageSources'
import { createHtmlSourceLocator } from '../../../shared/html/htmlSourceLocator'
import { programTextOrigin } from '../../../core/course/programTextSource'
import { writesTextOverride } from '../../../core/components/authoring/componentAuthorEdits'
import { webAuthorChanges } from '../../../core/course/webAuthorContent'
import { projectEntryDirectory } from '../../../core/projectFiles/componentPlatform'
import { programAuthorFiles } from './programSelectionContext'
import type { DocumentRegistry } from '../../../core/documents/DocumentRegistry'
import type { AgentFileService } from '../../../core/tools/AgentFileTools'

/** A read-shaped result is not enough: file writes have that shape too. */
export function manuscriptLookup({ call, result, notInvokedReason }: ExecutionToolRecord) {
  if (notInvokedReason === 'kept-current' && (call.name === 'file.patch' || call.name === 'file.write')) return true
  if (['tools.load', 'context.read', 'task.note'].includes(call.name)) return true
  // Every child effect of a sandbox script is separately journalled.
  if (call.name === 'programmatic.execute') return result?.kind === 'read' && (result.data as { status?: string })?.status === 'completed'
  const tool = toolRegistration(call.name)
  return tool?.capability === 'read' && tool.effect === null
}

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

/** The canvas can submit a program, its page or fields within it. A data
 * range or an explicit state keeps its own editing context. */
export function programSelection(selection: readonly ToolTarget[] = []) {
  return selection.every(target => target.kind === 'course-surface' && !target.stateId
    || target.kind === 'course-instance' && !target.stateId && (target.authorField
      || !target.fieldScope && !target.dataPath && target.from === undefined && target.to === undefined))
}

const displayTextEffect = '替换此处仅覆盖画面文字，不改程序数据。'

/** The selected program is a page with its own source tree. The private
 * project paths stay with the host and never need to appear in the answer. */
function programPage(snapshot: DocumentSnapshot, selection: readonly ToolTarget[] = []) {
  if (snapshot.model.kind !== 'course-v10' || !programSelection(selection)) return
  const entry = projectEntryDirectory(snapshot.model, selection)
  if (!entry || entry.workbook || entry.original && !('directory' in entry.original)) return
  const authored = programAuthorFiles(snapshot.model, entry, selection)
  if (!authored) return
  const { source, modules, instance } = authored
  const name = entry.original ? authored.name : path.basename(authored.path)
  const byName = new Map(modules.map(file => [file.name, file]))
  const { files, complete } = referencedSources(source, name, key => byName.get(key)?.text)
  if (!complete) return
  const locator = createHtmlSourceLocator(source)
  const picked = selection.flatMap(target => {
    if (target.kind !== 'course-instance' || !target.authorField) return []
    const field = target.authorField
    const { binding, scope, authorKey } = field
    const overrides = (authorKey && instance.authoring?.records?.[authorKey]?.overrides) || {}
    const hit = authorKey && binding && !scope?.['document:path'] && !scope?.['html:frame']
      ? locator.locateAuthorRecord({ kind: field.kind, binding, scope, overrides }, authorKey) : undefined
    const resolved = field.kind === 'text' && !field.sourceRegion ? programTextOrigin(instance, field) : undefined
    const origin = resolved && (resolved.file.path ? byName.get(resolved.file.path)?.text : source) !== resolved.file.text ? null : resolved
    const value = overrides.text ?? field.initialValue
    let textEffect: string | undefined
    if (field.kind === 'text' && !field.sourceRegion && !resolved && typeof value === 'string') {
      // As in the canvas, plan the current value without committing it.
      // A generated caption can also belong to an editable chart field.
      try {
        if (writesTextOverride(field, replaceCourseAuthorField(snapshot.model, target, value))) textEffect = displayTextEffect
      } catch { /* No proven edit for this selection. */ }
    }
    return [{ target, material: {
      value, textEffect, element: hit ? source.slice(hit.elementSpan.start, hit.elementSpan.end) : binding?.path.at(-1)?.tag,
      ...(origin && { source: captionSource(origin, name) }),
      range: hit?.valueSpan ? { from: hit.valueSpan.start, to: hit.valueSpan.end } : undefined,
    } }]
  })
  const edits = webAuthorChanges(instance)
  const material = ['当前网页 ' + JSON.stringify(name),
    ...(picked.length ? ['选区 ' + JSON.stringify(picked.map(item => item.material))] : []),
    ...(edits ? ['手动修改 ' + JSON.stringify(edits)] : []), source,
    ...files.map(file => JSON.stringify({ path: byName.get(file.path)!.path, reference: file.path }) + '\n' + file.text)].join('\n')
  const selected = picked.length === 1 ? picked[0] : undefined
  return { material, files, projectPaths: [authored.path, ...files.map(file => byName.get(file.path)!.path)], selected: selected?.target }
}

type CaptionOrigin = NonNullable<ReturnType<typeof programTextOrigin>>

function captionSource(origin: CaptionOrigin, entry: string) {
  return { file: origin.file.path || entry, field: origin.key, range: origin.range }
}

type PageReader = { files?: AgentFileService; registry: Pick<DocumentRegistry, 'findOpenFile'> }

type SubmittedPage = {
  snapshot: DocumentSnapshot
  material: string
  indexedMaterial?: () => { material: string } | undefined
  pageFacts?: (previous?: PageSource[]) => string
  versions?: Map<string, string>
  files: PageSource[]
  projectPaths?: string[]
}

export function pageHandEdits({ authoring }: ReturnType<typeof htmlAuthorRead>) {
  return authoring ? '手动修改 ' + (authoring.textEffect ?? '') + JSON.stringify(authoring.edits) + '\n' : ''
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

export function htmlSelectionFacts(snapshot: DocumentSnapshot, view: ReturnType<typeof htmlAuthorRead>,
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
      const position = location(item)
      return { ...position, value: inline(source.slice(position.from, position.to)) }
    }
    if (item.kind !== 'html-author-field') return { value: readTarget(snapshot.model, item) }
    // Use the same effective record and lookup as text.replace. An absent
    // writer permits a display override, an ambiguous writer does not.
    const { value, record } = readHtmlAuthorField(snapshot.model, item)
    const caption = htmlProgramTextOrigin(source, files, { ...item, record })
    const textEffect = item.field === 'text' && !item.source && !caption
      ? caption === null ? '无法唯一定位这处动态文字的程序数据。' : displayTextEffect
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
function htmlMaterial(snapshot: DocumentSnapshot, view: ReturnType<typeof htmlAuthorRead>,
  files: PageSource[], selection: readonly ToolTarget[] = []): SubmittedPage {
  const { source } = view
  const picked = htmlSelectionFacts(snapshot, view, files, selection)
  const identity = ['当前网页 ' + JSON.stringify(pageName(snapshot)),
    ...(picked.length ? ['选区 ' + JSON.stringify(picked)] : []), pageHandEdits(view)].filter(Boolean)
  const render = (body: string, sources = files) => [...identity, body, ...sources.map(file => JSON.stringify(file.path) + '\n' + file.text)].filter(Boolean).join('\n')
  const material = render(source)
  return { snapshot, material, files, pageFacts(previous) {
    const known = new Map(previous?.map(file => [file.path, file.text]))
    const changed = files.filter(file => known.get(file.path) !== file.text)
    return render(files.length || known.size ? '当前关联源码 ' + JSON.stringify(files.map(file => file.path)) : '', changed)
  }, indexedMaterial() {
    if (modelJsonFits(source, MODEL_DELIVERY_BYTES)) return
    const index = authorPageIndex(source)
    if (Buffer.byteLength(index) >= Buffer.byteLength(source)) return
    return { material: render(index) }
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
  if (snapshot.model.kind === 'course-v10') {
    if (input.contentOutput) return
    const program = programPage(snapshot, page.selection)
    if (input.permission !== 'read-only' && !page.writable.some(item => item.kind === 'document'
      || program?.selected?.authorField?.kind === 'text' && containsTarget(item, program.selected, snapshot.model))) return
    return program && { snapshot, material: program.material, files: program.files, projectPaths: program.projectPaths }
  }
  if (!isHtmlDocument(snapshot) || snapshot.model.kind !== 'text'
    || page.selection?.some(item => item.kind !== 'html-author-field' && item.kind !== 'markdown-range')) return
  const view = htmlAuthorRead(snapshot.model.source)
  const { resources, files, versions } = await htmlSourceInputs(input, snapshot, runId, view.source, reader)
  if (!files) return
  return { ...htmlMaterial({ ...snapshot, model: { ...snapshot.model, resources } }, view, files, page.selection), versions }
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
      const member = await service.pageSource(context, path.resolve(base, name))
      versions.set(path.resolve(base, name), member.version)
      if (member.source !== text) assets[name] = new TextEncoder().encode(member.source)
    } catch { continue }
  }
  const updated = { ...resources, assets }
  const graph = pageSources(source, updated)
  return { resources: updated, versions, files: graph.complete && graph.files.every(file => versions.has(path.resolve(base, file.path))) ? graph.files : undefined }
}

/** Only durable effects can deliver a work. A message has no destination. */
export function writtenPages(record: ExecutionRunRecord): string[] {
  if (record.input.directOutput || record.input.permission === 'read-only' || record.workflow
    || record.delegatedBy || record.frozenReview) return []
  const paths = new Set<string>()
  for (const tool of record.tools) {
    if (tool.state !== 'returned' || tool.result?.kind !== 'read') continue
    for (const file of copiedPages(tool)) paths.add(file)
    const data = tool.result.data as { path?: string; saved?: boolean } | null
    if (data?.saved && typeof data.path === 'string' && /\.html?$/i.test(data.path)
      && serviceToolOutcome(tool.call.name, tool.result)?.status === 'written') paths.add(data.path)
  }
  return [...paths]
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
