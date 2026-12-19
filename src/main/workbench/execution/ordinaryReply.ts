import { readdir } from 'node:fs/promises'
import path from 'node:path'
import type { ExecutionRunRecord, ExecutionStart, ExecutionToolRecord } from '../../../shared/workbench/execution'
import type { AttachmentReader } from '../../../shared/workbench/attachments'
import { primaryHtmlReply, replyCodeBlocks } from '../../../shared/html/htmlReplyCandidates'
import { recordedPermissionMode } from '../../../shared/workbench/executionPermission'
import { toolRegistration } from '../../../core/tools/ToolCatalog'
import { committedFact, currentSave, saveFact, serviceToolOutcome } from '../../../core/tools/modelToolResult'
import { decodeHtmlEntities, indexHtmlElements, scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { authorPageRange, htmlAuthorRead, rawPageRange } from '../../../core/tools/htmlAuthorRead'
import { containsTarget, readTarget } from '../../../core/tools/ToolTargets'
import type { ToolTarget } from '../../../shared/workbench/tools'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import { isHtmlDocument } from '../../../shared/workbench/htmlDocumentExport'
import { fileResourceMime } from '../../../shared/document/fileResourceMime'
import { pageSources, referencedSources, type PageSource } from '../../../shared/html/pageSources'
import { createHtmlSourceLocator } from '../../../shared/html/htmlSourceLocator'
import { programTextLookup } from '../../../shared/html/programTextBindings'
import { authorTextHit, programTextOrigin, replaceProgramText } from '../../../core/course/programTextSource'
import type { ComponentAuthorField } from '../../../shared/contracts/component-platform'
import { webAuthorChanges } from '../../../core/course/webAuthorContent'
import { projectEntryDirectory } from '../../../core/projectFiles/componentPlatform'
import { programAuthorFiles } from './programSelectionContext'
import { continuesPage, ordinarySourceChanges, replyFragments, type ReplyFragment, type PageEdit } from './ordinarySourceChange'
import { pairedTextChange } from './reportedTextChange'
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
type ProgramChange = { path: string } & ({ content: string } | { edits: { old: string; new: string }[] })
type PageReplacement = { source: string; target: ToolTarget }
export type OrdinaryDelivery = { kind: 'chat' | 'applied' } | { kind: 'draft'; source: string } | { kind: 'file'; paths: string[] }
  | { kind: 'program'; change: ProgramChange | { operations: ProgramChange[] } }
  | ({ kind: 'replace'; related?: PageReplacement[]; document: NonNullable<ExecutionToolRecord['hostExpectedDocument']> } & PageReplacement)

function pageName({ binding }: DocumentSnapshot) {
  return binding.kind === 'file' ? path.basename(binding.path) : binding.suggestedName
}

/** The selected program is a page with its own source tree. The private
 * project paths stay with the host and never need to appear in the answer. */
function programPage(snapshot: DocumentSnapshot, selection: readonly ToolTarget[] = []) {
  if (snapshot.model.kind !== 'course-v10' || selection.some(target =>
    target.kind !== 'course-surface' && (target.kind !== 'course-instance' || !target.authorField)
    || 'stateId' in target && target.stateId)) return
  const entry = projectEntryDirectory(snapshot.model, selection)
  if (!entry || entry.workbook || entry.original && !('directory' in entry.original)) return
  const authored = programAuthorFiles(snapshot.model, entry, selection)
  if (!authored) return
  const { source, modules, instance } = authored
  const name = entry.original ? authored.name : path.basename(authored.path)
  const byName = new Map(modules.map(file => [file.name, file]))
  const { files, complete } = referencedSources(source, name, key => byName.get(key)?.text)
  if (!complete) return
  const paths = new Map([[name, authored.path], ...files.map(file => [file.path, byName.get(file.path)!.path] as const)])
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
    return [{ target, caption: origin !== undefined && binding ? { origin, binding } : undefined, material: {
      value: overrides.text ?? field.initialValue, element: hit ? source.slice(hit.elementSpan.start, hit.elementSpan.end) : binding?.path.at(-1)?.tag,
      ...(origin && { source: captionSource(origin, name) }),
      range: hit?.valueSpan ? { from: hit.valueSpan.start, to: hit.valueSpan.end } : undefined,
    } }]
  })
  const edits = webAuthorChanges(instance)
  const material = ['当前网页 ' + JSON.stringify(name),
    ...(picked.length ? ['选区 ' + JSON.stringify(picked.map(item => item.material))] : []),
    ...(edits ? ['手动修改 ' + JSON.stringify(edits)] : []), source,
    ...files.map(file => JSON.stringify(file.path) + '\n' + file.text)].join('\n')
  const selected = picked.length === 1 ? picked[0] : undefined
  return { material, paths, source, name, files, location: selected?.material.range, caption: selected?.caption,
    selected: selected?.target, selectedValue: selected?.material.value }
}

type CaptionOrigin = NonNullable<ReturnType<typeof programTextOrigin>>

function captionSource(origin: CaptionOrigin, entry: string) {
  return { file: origin.file.path || entry, field: origin.key, range: origin.range }
}

function htmlCaption(source: string, files: PageSource[], target: ToolTarget) {
  if (target.kind !== 'html-author-field' || target.field !== 'text' || target.source) return
  const { scope, binding, overrides } = target.record
  if (overrides.text !== undefined || binding.textSlot || (binding.textIndex ?? 0) !== 0
    || scope?.['document:path'] || scope?.['html:frame']) return
  return programTextLookup(source, files.filter(file => file.script))(authorTextHit(binding))
}

type SubmittedPage = {
  snapshot: DocumentSnapshot
  material: string
  files: PageSource[]
  names: string[]
  projectPaths?: string[]
}

/** Include the actual author source and edits, without inspector commands, handles or the editor runtime. */
function htmlMaterial(snapshot: DocumentSnapshot, view: ReturnType<typeof htmlAuthorRead>,
  files: PageSource[], selection: readonly ToolTarget[] = []): SubmittedPage {
  const { source, authoring } = view
  const picked = selection.map(item => {
    if (item.kind === 'markdown-range') {
      const range = authorPageRange(view, item)
      return { ...range, value: source.slice(range.from, range.to) }
    }
    const caption = htmlCaption(source, files, item)
    return { value: readTarget(snapshot.model, item), ...(caption && { source: captionSource(caption, pageName(snapshot)) }),
      ...(item.kind === 'html-author-field' && { path: item.record.binding.path, textIndex: item.record.binding.textIndex }) }
  })
  const material = ['当前网页 ' + JSON.stringify(pageName(snapshot)),
    ...(picked.length ? ['选区 ' + JSON.stringify(picked)] : []),
    ...(authoring ? ['手动修改 ' + JSON.stringify(authoring.edits)] : []), source,
    ...files.map(file => JSON.stringify(file.path) + '\n' + file.text)].join('\n')
  return { snapshot, material, files, names: [pageName(snapshot), ...files.map(file => file.path)] }
}

/** Source files outside the submitted page and oversized inputs need the existing file / read environment. */
export async function ordinaryPage(input: ExecutionStart, snapshot: DocumentSnapshot, runId: string,
  service?: AgentFileService): Promise<SubmittedPage | undefined> {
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
    return program && { snapshot, material: program.material, files: program.files, names: [pageName(snapshot), ...program.paths.keys()],
      projectPaths: [...program.paths.values()] }
  }
  if (!isHtmlDocument(snapshot) || snapshot.model.kind !== 'text'
    || page.selection?.some(item => item.kind !== 'html-author-field' && item.kind !== 'markdown-range')) return
  const view = htmlAuthorRead(snapshot.model.source)
  const { complete, files } = pageSources(view.source, snapshot.model.resources)
  if (!complete) return
  if (!files.length || snapshot.binding.kind === 'untitled') return htmlMaterial(snapshot, view, files, page.selection)
  if (!input.workspaceRoot || !service?.pageSource) return
  // Disk-bound scripts may already have their own unsaved edits. Freeze
  // those actual texts for this request, never mutate the entry's resources.
  const base = path.dirname(snapshot.binding.path)
  const assets = { ...snapshot.model.resources.assets }
  const current = new Set<string>()
  try {
    for (const file of files) {
      const held = await service.pageSource({ runId, workspaceRoot: input.workspaceRoot,
        permission: recordedPermissionMode(input.permission) }, path.resolve(base, file.path))
      current.add(file.path)
      if (held.source !== file.text) assets[file.path] = new TextEncoder().encode(held.source)
    }
  } catch { return }
  const resources = { ...snapshot.model.resources, assets }
  const graph = pageSources(view.source, resources)
  if (!graph.complete || graph.files.some(file => !current.has(file.path))) return
  return htmlMaterial({ ...snapshot, model: { ...snapshot.model, resources } }, view, graph.files, page.selection)
}

// The explicit text-rewrite action has its own receiver. In ordinary chat
// resolve a returned element or a diff against the sent value. Formatting
// the same conversation as a code block cannot make it a field update.
function selectedCopy(block: ReplyFragment, binding: ComponentAuthorField['binding'], before: unknown) {
  const content = block.source.trim()
  const tokens = scanHtmlSource(content).tokens
  if (tokens.some(t => t.kind === 'start-tag')) {
    if (!binding) return
    const [start, text, end] = tokens
    if (tokens.length !== 3 || start.kind !== 'start-tag' || text.kind !== 'text'
      || end?.kind !== 'end-tag' || start.name !== end.name || start.name !== binding.path.at(-1)?.tag) return
    const attrs = binding.path.at(-1)?.attributes
    if (start.attributes?.some(a => attrs?.[a.name] !== a.decodedValue)) return
    return decodeHtmlEntities(content.slice(text.span.start, text.span.end))
  }
  if (typeof before === 'string') return pairedTextChange(content, before)
}

function fieldCopy(reply: string, name: string, binding: ComponentAuthorField['binding'], before: unknown) {
  const parts = replyFragments(reply)
  if (parts.length === 1 && (!parts[0].name || parts[0].name === name)) return selectedCopy(parts[0], binding, before)
}

/** A rendered caption can sit in an empty tag. Replace its actual literal
 * through the same route editor as double click, never the empty placeholder. */
function captionEdit(value: string, origin: CaptionOrigin, files: PageSource[]) {
  const { file, range } = origin
  if (!range || value === origin.value) return
  const member = file.path ? files.find(item => item.path === file.path && item.text === file.text) : undefined
  if (file.path && !member) return
  const next = replaceProgramText(origin, value)
  if (next === undefined || next === file.text) return
  const { from, to } = range
  return { from, to, text: next.slice(from, to + next.length - file.text.length), member }
}

function sourceChanges(source: string, reply: string, name: string, files: PageSource[],
  location?: { from: number; to: number }, caption?: { origin: CaptionOrigin | null; binding: NonNullable<ComponentAuthorField['binding']> }) {
  return ordinarySourceChanges(source, reply, name, location, files, caption && (fragment => {
    const label = selectedCopy(fragment, caption.binding, caption.origin?.value)
    if (label === undefined) {
      // Never retry a conflicting or unresolved caption against some
      // unselected element. Independent script changes still use the AST.
      if (fragment.source.trimStart().startsWith('<')) return null
      return
    }
    if (!caption.origin) return null
    const edit = captionEdit(label, caption.origin, files)
    return edit ? { ...edit, context: caption.origin.context } : null
  }))
}

function projectChange(current: string, path: string, edit: PageEdit): ProgramChange {
  // Project edits apply in sequence. Work backwards so the next position
  // is still on the original revision and never include a gap as an edit.
  let stage = current, end = current.length
  const edits: { old: string; new: string }[] = []
  for (const part of [...edit.parts ?? [edit]].reverse()) {
    const span = [part, ...(part.context ?? [])].find(({ from, to }) => {
      const old = current.slice(from, to)
      return to <= end && old && stage.indexOf(old) === from && stage.lastIndexOf(old) === from
    })
    if (!span) return { path, content: current.slice(0, edit.from) + edit.text + current.slice(edit.to) }
    const { from, to } = span
    edits.push({ old: current.slice(from, to), new: current.slice(from, part.from) + part.text + current.slice(part.to, to) })
    stage = stage.slice(0, part.from) + part.text + stage.slice(part.to)
    end = from
  }
  return { path, edits }
}

function unwrappedPage(reply: string) {
  const raw = reply.trim()
  return /^(`{3,}|~{3,})(?:html?)?[ \t]*\r?\n([\s\S]+?)\r?\n\1$/i.exec(raw)?.[2] ?? raw
}

function pageEdit(input: ExecutionStart, snapshot: DocumentSnapshot, reply: string) {
  const { model } = snapshot
  if (model.kind !== 'text') return
  const page = input.documents[0]
  const allowed = (target: ToolTarget) => page.writable.some(scope => containsTarget(scope, target, model))
  // A page embedded in an explanation can be previewed in chat. Only a page
  // standing on its own can replace a submitted manuscript.
  const isolated = unwrappedPage(reply)
  const full = primaryHtmlReply(reply, 'replace')
  const view = htmlAuthorRead(model.source)
  const { source } = view
  if (full) {
    if (isolated.trim() !== full.trim()) return
    const hasRoot = (html: string) => scanHtmlSource(html).tokens.some(t => t.kind === 'start-tag' && t.name === 'html')
    if (hasRoot(source) && !hasRoot(full)) return
    const target = { kind: 'markdown-range' as const, from: 0, to: model.source.length }
    if (full !== source && allowed(target)) {
      // A pinned reference can accompany more than one commission. A new
      // complete work without an edit target can use it without consuming it.
      // Local edits below still resolve on the original revision.
      if (!input.contentOutput && (page.pinned || !continuesPage(source, full))) {
        if (page.selection?.length) return
        return { source: full, target: null }
      }
      return { source: full, target }
    }
    return
  }
  const selected = page.selection?.length === 1 ? page.selection[0] : undefined
  const files = pageSources(source, model.resources).files
  const caption = selected && htmlCaption(source, files, selected)
  if (caption === undefined && selected?.kind === 'html-author-field' && selected.field === 'text' && allowed(selected)) {
    const original = readTarget(model, selected)
    const replacement = fieldCopy(reply, pageName(snapshot), selected.source ? selected.record.binding : undefined, original)
    if (replacement && replacement !== original) return { source: replacement, target: selected }
  }
  const location = selected?.kind === 'html-author-field' && selected.source
    ? authorPageRange(view, selected.source) : undefined
  const changes = sourceChanges(source, reply, pageName(snapshot), files, location,
    caption !== undefined && selected?.kind === 'html-author-field' ? { origin: caption, binding: selected.record.binding } : undefined)
  if (changes?.length) {
    const replacements: PageReplacement[] = []
    for (const change of changes.flatMap(edit => !edit.member && edit.parts || [edit])) {
      const { from, to, text, member } = change
      const target: ToolTarget = member ? { kind: 'source-asset', path: member.path }
        : { kind: 'markdown-range', ...rawPageRange(view, change) }
      if (!allowed(target)) return
      replacements.push({ target, source: member ? member.text.slice(0, from) + text + member.text.slice(to) : text })
    }
    const [first, ...related] = replacements
    return { ...first, ...(related.length && { related }) }
  }
  if (!selected || !allowed(selected)) return
  if (selected.kind === 'markdown-range' && input.contentOutput?.htmlElement) {
    const fragment = isolated
    const single = (value: string) => {
      const { elements, roots } = indexHtmlElements(value)
      const first = elements[roots[0]]
      if (roots.length === 1 && first.full.start === 0 && first.full.end === value.length && (first.endTag || first.voidElement))
        return first
    }
    const previous = single(model.source.slice(selected.from, selected.to)), next = single(fragment)
    if (previous && next && previous.name === next.name && previous.id === next.id)
      return { source: fragment, target: selected }
    return
  }
  if (selected.kind !== 'markdown-range' || !input.contentOutput) return
  const original = readTarget(model, selected)
  const replacement = fieldCopy(reply, pageName(snapshot), undefined, original)
  if (replacement && replacement !== original) return { source: replacement, target: selected }
}

/** Both live completion and recovery consult the same frozen grant, actual writes and supplied revision. */
export function ordinaryDelivery(record: ExecutionRunRecord, reply: string | null, snapshot?: DocumentSnapshot): OrdinaryDelivery | undefined {
  const { input, tools } = record
  if (input.directOutput || record.workflow || record.steering?.length || record.continuedFrom || record.delegatedBy
    || record.frozenReview || !record.initialPayload) return
  const bound = input.documents.length === 1 ? input.documents[0] : undefined
  const binding = bound && record.initialPayload.automaticContext.find(({ provenance: p }) =>
    p.kind === 'document' && p.documentId === bound.documentId && p.revision === bound.revision
    && (p.id === FROZEN_HTML_DRAFT || p.id === FROZEN_HTML_INPUT))?.provenance.id
  // A plain source explicitly submitted without a write target can still
  // accompany a new work. Never apply the work to that source.
  const reference = bound && !bound.writable.length && snapshot?.model.kind === 'text'
    && input.selectionSource && !input.contentOutput && !input.skills?.length && !input.orchestration
  if (input.documents.length && !binding && !reference) return
  const paths: string[] = []
  let applied = false
  for (const tool of tools) {
    if (tool.state !== 'returned' || !tool.result) return
    const edit = committedFact(tool.call.name, tool.result)
    const save = saveFact(tool.call.name, tool.result)
    if (edit && (!bound || edit.documentId === bound.documentId)
      || save && currentSave(save) && (!bound || save.documentId === bound.documentId && save.epoch === bound.epoch)) applied = true
    paths.push(...copiedPages(tool))
    const data = tool.result.kind === 'read' ? tool.result.data as { path?: string; saved?: boolean } | null : null
    if (data?.saved && typeof data.path === 'string' && serviceToolOutcome(tool.call.name, tool.result)?.status === 'written'
      && /\.html?$/i.test(data.path)) paths.push(data.path)
  }
  if (applied) return { kind: 'applied' }
  if (paths.length) return { kind: 'file', paths: [...new Set(paths)] }
  if (!bound && !ordinaryInput(input, true)) return
  const chat = { kind: 'chat' } as const
  if (!reply || recordedPermissionMode(input.permission) === 'read-only') return chat
  if (bound && binding === FROZEN_HTML_DRAFT) {
    const { documentId, epoch, revision } = bound
    if (!epoch || revision === undefined || !snapshot || snapshot.documentId !== documentId
      || snapshot.epoch !== epoch || snapshot.revision !== revision) return
    if (snapshot.model.kind === 'course-v10') {
      const program = programPage(snapshot, bound.selection)
      if (!program) return chat
      const { source, name, files, paths, location, caption } = program
      const whole = bound.writable.some(item => item.kind === 'document')
      const target = program.selected
      if (target?.authorField?.kind === 'text' && (!caption && location || !whole && caption?.origin)
        && bound.writable.some(scope => containsTarget(scope, target, snapshot.model))) {
        const before = program.selectedValue
        const copy = fieldCopy(reply, name, target.authorField.binding, before)
        if (copy && copy !== before) return { kind: 'replace', source: copy, target, document: { documentId, epoch, revision } }
      }
      if (!whole) return chat
      const page = primaryHtmlReply(reply, 'replace')
      if (page) {
        if (bound.pinned || !continuesPage(source, page) || source === page) return chat
        const isolated = unwrappedPage(reply)
        return isolated.trim() === page.trim() ? { kind: 'program', change: { content: page, path: paths.get(name)! } } : chat
      }
      const changes = sourceChanges(source, reply, name, files, location, caption)
      if (!changes?.length) return chat
      // The entry can incorporate a local classic script during preparation.
      // Give it the new source from this answer, never the previous script.
      changes.sort((a, b) => Number(!!b.member) - Number(!!a.member))
      const operations = changes.map(edit => projectChange(edit.member?.text ?? source, paths.get(edit.member?.path ?? name)!, edit))
      return { kind: 'program', change: operations.length === 1 ? operations[0] : { operations } }
    }
    const edit = pageEdit(input, snapshot, reply)
    if (edit?.target === null) return { kind: 'draft', source: edit.source }
    return edit ? { kind: 'replace', ...edit, document: { documentId, epoch, revision } } : chat
  }
  const source = primaryHtmlReply(reply)
  return source ? { kind: 'draft', source } : chat
}

export function selectedHtmlField(documents: ExecutionStart['documents']) {
  const document = documents.length === 1 ? documents[0] : undefined
  const target = document?.selection?.length === 1 ? document.selection[0] : undefined
  return target?.kind === 'html-author-field' && target.field === 'text'
    ? { documentId: document!.documentId, epoch: document!.epoch, authorKey: target.authorKey } : undefined
}

/** Do not replace one field with a labelled example or a list of alternatives. */
export function hasTextAlternatives(reply: string) {
  return /^(?:以下(?:是|为)?|下面(?:是|为)?)?(?:示例|举例|例如|参考写法|改写建议|example)\s*(?:如下)?[：:]/i.test(reply.trim())
    || (reply.match(/^\s*(?:版本|方案|选项|version|option)\s*[一二三四五六七八九十\dA-Z]+[：:.、]/gmi)?.length ?? 0) > 1
}

export type WorkspaceReferences = { names: string[]; directory: boolean; source?: string; fileAccess?: boolean }

/** Existing, literally named entries can supply read context. Do not derive a write path, a permission,
 * a role for any file or a default save mode from the surrounding prose. */
export async function mentionedWorkspaceEntries(input: ExecutionStart, materials?: AttachmentReader,
  page?: SubmittedPage, history?: ReadonlySet<string>): Promise<WorkspaceReferences | undefined> {
  if (!input.workspaceRoot) return
  const root = path.resolve(input.workspaceRoot).toLowerCase().replaceAll('\\', '/')
  // A path used by a code sample belongs to the sample. Keep the full
  // instruction intact in the payload, scanning only the surrounding prose.
  let prose = '', cursor = 0
  for (const block of replyCodeBlocks(input.instruction)) {
    prose += input.instruction.slice(cursor, block.start) + '\n'
    cursor = block.end
  }
  const request = (prose + input.instruction.slice(cursor)).toLowerCase().replaceAll('\\', '/').replaceAll(root + '/', './')
  // Omit links including their query strings. A quoted sentence can contain
  // a literal path without referencing a file in this workspace.
  const local = request.replace(/\b[a-z]+:\/\/[^\s，。、；！“”‘’「」『』]+/gu, ' ')
  const quoted: string[] = []
  let text = local.replace(/“([^”\n]*)”|‘([^’\n]*)’|「([^」\n]*)」|『([^』\n]*)』|"([^"\n]*)"|'([^'\n]*)'/gu,
    (_, ...parts) => {
      const name = parts.slice(0, 6).find((part): part is string => typeof part === 'string')
      if (name && /^[\p{L}\d_./-]+\.[a-z][\da-z]*$/u.test(name)) quoted.push(name)
      return ' '
    })
  if (/(?:^|[\s（(])\.\/(?=$|[\s，。！；？,;!?）)])/u.test(text)) return { names: [], directory: true }
  const ids = new Set(history)
  for (const item of input.inputContext?.attachments ?? []) ids.add(item.attachmentId)
  const inline = new Set(await Promise.all([...ids].map(async id => (await materials?.readSnapshot?.(id))?.name.toLowerCase())))
  const bound = new Set(input.boundReadPaths?.map(file => path.relative(root, file).toLowerCase().replaceAll('\\', '/')))
  const supplied = new Set(bound)
  for (const name of page?.names ?? []) supplied.add(name.toLowerCase())
  const readable = recordedPermissionMode(input.permission) === 'read-only'
  const available = input.selection.connection.capabilities.tools !== 'unsupported'
  for (const name of inline) if (name) supplied.add(name)
  // A path inside an already supplied page need not disclose its parent
  // directory. An explicit root-relative path still addresses the workspace.
  for (const name of [...supplied].sort((a, b) => b.length - a.length)) {
    if (!name) continue
    // A bare attachment name already identifies supplied material. Do
    // not mask a longer path or an unsegmented name shared with a file.
    const token = inline.has(name) && available ? /[\p{L}\p{N}_./-]/u : /[\w./-]/
    text = text.replaceAll(name, (value, i) => token.test(text[i - 1] ?? '')
      || /[\w/-]/.test(text[i + value.length] ?? '') ? value : ' ')
  }
  const entries = await readdir(input.workspaceRoot, { withFileTypes: true }).catch(() => [])
  const explicit = quoted.filter(name => !supplied.has(name) && !entries.some(entry =>
    name !== entry.name.toLowerCase() && name.endsWith(entry.name.toLowerCase()) && !name.includes('/')))
  const matches = entries.filter(entry => {
    const name = entry.name.toLowerCase()
    if (bound.has(name)) return false
    if (explicit.includes(name) || explicit.includes('./' + name)) return true
    if (!path.extname(name) && !entry.isDirectory()) return text.includes('./' + name)
    for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + 1)) {
      if (/[\w./-]/.test(text[i - 1] ?? '') && !text.slice(0, i).endsWith('./')) continue
      const tail = text.slice(i + name.length)
      if (entry.isDirectory() ? tail.startsWith('/') : !/^(?:[\w/-]|\.\w)/.test(tail)) return true
    }
    return false
  })
  if (!matches.length && available) {
    const standalone = !input.documents.length && !inline.size && !cursor
    if (standalone && readable && entries.length) return { names: [], directory: true }
    if (readable) return
    const named = /(?:^|\s)\.\/[\p{L}\d_./-]+\.\w+/u.test(text)
    const fileAccess = named || explicit.length || standalone && local === request &&
      Array.from(text.matchAll(/(?:^|[\s，。])([\p{L}\d_-]+\.[a-z][\da-z]*)(?=$|[\s，。、；！,;!?])/gu))
        .some(([, name]) => fileResourceMime(name) !== 'application/octet-stream')
    if (fileAccess) return { names: [], directory: false, fileAccess: true }
  }
  if (!matches.length) return
  const directory = matches.some(entry => entry.isDirectory())
  return { names: matches.map(entry => entry.name), directory,
    source: matches.length === 1 && matches[0].isFile() ? matches[0].name : undefined }
}

/** A first desktop message that the selected API can receive in full.
 * An available workspace or a list of open tabs is not a file reference.
 * Recovery also checks the actual disclosure, since older runs sent tools. */
export function isOrdinaryReply(input: ExecutionStart, run?: Pick<ExecutionRunRecord,
  'continuedFrom' | 'delegatedBy' | 'frozenReview' | 'initialPayload' | 'steering' | 'tools'>): boolean {
  if (run && (run.continuedFrom || run.delegatedBy || run.frozenReview || run.steering?.length || run.tools.length
    || run.initialPayload?.tools.length !== 0 || run.initialPayload.automaticContext.some(item => item.provenance.kind !== 'history'))) return false
  return ordinaryInput(input, !!run) === 'inline'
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
