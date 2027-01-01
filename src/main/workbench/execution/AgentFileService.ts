import { isNativeProjectFilename, nativeProjectFilename, nativeProjectStem } from '../../../shared/nativeProjectFile'
import { linkAuthorizedGlxSource } from '../glx/glxExternalSession'
import { FileBrowsePages } from './FileBrowsePages'
import { FileGrepPages } from './FileGrepPages'
import { AgentFileText } from './AgentFileText'
import { captureHtmlClosure } from '../htmlImport/readHtmlClosure'
import { analyzeHtmlResources } from '../htmlImport/htmlResourceAnalysis'
import { resourcePath, sourceResourceFiles } from '../documentSourceResources'
import { resolveJobArtifactSource } from '../../../core/tools/HostArtifactTools'
import { sourceFileKind } from '../../../shared/workbench/sourceFileKind'
import path from 'node:path'
import { promises as fs, realpathSync } from 'node:fs'
import type { AgentFileContext, AgentFileMutationName, AgentFileOutcome, AgentFileService as AgentFilePort, AgentFileToolName } from '../../../core/tools/AgentFileTools'
import { AgentFileMissingParent, AgentFileOutcomeUnknown, agentFileSchemas, officeFileFormat, namedFile, sourceDraft, textPageEnd } from '../../../core/tools/AgentFileTools'
import { sameWorkspacePath } from '../../../shared/workspaceIdentity'
import { scopedArtifactParent } from './HostArtifactDeliveryService'
import { docxToolInspection, officeContentSchemas, type OfficeContentToolName } from '../../../core/tools/OfficeContentTools'
import type { FileArtifactBinding } from '../../../shared/workbench/mediaFiles'
import type { ExecutionFileContext, ExecutionFileReference } from '../../../shared/workbench/fileContext'
import { xlsxSelectionRectangles } from '../../../shared/workbench/xlsxSelection'
import { cellName } from '../../../shared/workbench/xlsxCoordinates'
import type { OfficeContentInspection, OfficeFormat } from '../../../shared/workbench/officeFiles'
import { blankOfficeContent } from '../office/blankOfficeContent'
import { chartFacts } from '../office/officeChartFacts'
import { sketch } from '../../../shared/workbench/pptxCreation'
import type { OfficeFileResult, OfficeFileService } from '../office/OfficeFileService'
import type { WordPreviewPdf } from '../office/WordPreviewService'
import type { OfficeObjectSourceInspection } from '../../../shared/workbench/officeObjectEdit'
import { findXlsxMatches } from '../../../shared/workbench/xlsxProductivity'
import { rememberOfficeTargets, resolveOfficeEdit, resolveOfficeObjectEdit, type OfficeImageReader } from '../office/resolveOfficeEdit'
import type { FieldObservation } from './officeFieldTools'
import { bindOfficeCardEdit } from './officeCardScope'
import { officeDraftSession } from '../office/OfficeDrafts'
import { projectEmbeddedWorkbookOffThread } from '../office/officeContentWorker'
import { isSourceDocumentModel, sourceDocumentVersion, type DocumentSnapshot } from '../../../shared/workbench/document'
import { isHtmlDocument } from '../../../shared/workbench/htmlDocumentExport'
import { reconcileHtmlRewrite } from '../../../shared/html/htmlRewrite'
import { isInsideRoot } from '../../../shared/workbench/executionPermission'
import type { DocumentHostService } from '../DocumentHostService'
import { documentDigest } from '../../../core/documents/documentDigest'
import { createBlankGlxBytes, createGlxBytes, createGlxModel, isGlxV2Model } from '../../../core/drivers/GlxV2Driver'
import { projectSummary } from '../../../core/v2/guolingProject'
import { modelToProjectData } from '../glx/GlxV2ProjectAdapter'
import { transferEntryName, validateWorkspaceEntryName } from '../WorkspaceFiles'
import { currentFileSpelling, fileEntryKey, refersToFileEntry } from '../fileEntry'

export function startDirectory(context: Pick<AgentFileContext, 'workspaceRoot' | 'conversationHomeRoot' | 'conversationHome'>): { directory: string; fallback: boolean } {
  return { directory: context.workspaceRoot, fallback: false }
}

type CreationKind = NonNullable<ReturnType<typeof namedFile.parse>['kind']>
function createKind(name: string, requested?: CreationKind): CreationKind {
  const detected = isNativeProjectFilename(name) ? 'glx-v2'
    : /\.html?$/i.test(name) ? 'html' : sourceFileKind(name) === 'markdown' ? 'markdown' : 'text'
  const kind = requested ?? detected
  if (kind !== detected && !(kind === 'text' && detected === 'html')) throw new Error(`文件名与${kind}格式不符`)
  return kind
}
function creationInput(raw: unknown) {
  const input = namedFile.parse(raw)
  validateWorkspaceEntryName(input.name)
  const project = input.kind === 'glx-v2'
  const extension = input.kind === 'markdown' ? '.md' : input.kind === 'html' ? '.html' : ''
  if ((project && path.extname(input.name) === '') || ((project || !input.kind) && isNativeProjectFilename(input.name)))
    return { ...input, name: nativeProjectFilename(input.name) }
  return extension && path.extname(input.name) === '' ? { ...input, name: input.name + extension } : input
}
function officeFormat(filename: string): OfficeFormat {
  const format = path.extname(filename).slice(1).toLowerCase()
  if (format !== 'docx' && format !== 'xlsx' && format !== 'pptx') throw new Error('Office 内容操作只支持 .docx、.xlsx 和 .pptx 原格式文件')
  return format
}

/** Resolve the named target of file.write(create) before content is available.
 * An untitled draft has no workspace path. */
export function resolveFileCreation(input: { path?: string; name?: string; kind?: string }) {
  const format = officeFileFormat(input)
  if (!input.name && !input.path && !format) return
  const directory = input.path && !input.name ? path.dirname(input.path) : input.path
  let filename = input.name ?? (input.path ? path.basename(input.path) : '新建')
  if (format) {
    if (!path.extname(filename)) filename += '.' + format
    validateWorkspaceEntryName(filename)
    if (officeFormat(filename) !== format || (input.kind && input.kind !== format)) throw new Error('Office 文件名与指定格式不符。')
    return { directory, filename, kind: format }
  }
  const target = creationInput({ name: filename, kind: input.kind })
  return { directory, filename: target.name, kind: createKind(target.name, target.kind) }
}

type CapturedOfficeTarget = { session?: string; references: ExecutionFileReference[] }
type WorkbookValues = Extract<OfficeContentInspection, { format: 'xlsx' }>
/** Use only an unambiguous native object. A multi-area focus stays intact on the original file. */
function officeReadObject(format: OfficeFormat, reference?: ExecutionFileReference) {
  const focus = reference?.focus
  if (!focus) return
  if (format === 'xlsx' && reference.scope === 'range' && focus.sheet && (focus.range || focus.ranges)) {
    const areas = xlsxSelectionRectangles(focus), area = areas[0]!
    if (areas.length === 1 && area.first.row === area.last.row && area.first.column === area.last.column)
      return { format, target: { sheet: focus.sheet, cell: cellName(area.first) } }
  }
  if (format === 'docx' && reference.scope === 'paragraph' && focus.paragraph !== undefined)
    return { format, target: { kind: 'paragraph', paragraph: focus.paragraph } }
  if (format === 'pptx' && reference.scope === 'object' && focus.page !== undefined && focus.shapeIds?.length === 1)
    return { format, target: { slide: focus.page, shapeId: focus.shapeIds[0] } }
}

/** Stable code from the existing read-authority owner; messages remain diagnostic only. */
class AgentFilePermissionError extends Error {
  readonly code = 'file-not-authorized'
}

// realpath loses both a linked filename and any junctions in its parents.
async function inspectPath(wanted: string) {
  const leaf = await fs.lstat(wanted)
  let linked = leaf.isSymbolicLink()
  for (let parent = path.dirname(wanted); parent !== path.dirname(parent); parent = path.dirname(parent))
    if ((await fs.lstat(parent)).isSymbolicLink()) linked = true
  const resolved = await fs.realpath(wanted)
  const stat = leaf.isSymbolicLink() ? await fs.stat(resolved) : leaf
  return { resolved, stat, linked: linked || !!path.relative(wanted, resolved) }
}

// Directories and archive members use lexical names, not live file bindings.
function sameLexicalPath(left: string, right: string): boolean {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

// A live owner can keep its original spelling across an external case rename.
// Reuse that observation only if the old spelling still opens this entry.
async function observedEntry<T>(entries: ReadonlyMap<string, T> | undefined, resolved: string) {
  if (!entries) return
  const direct = entries.get(fileEntryKey(resolved))
  if (direct !== undefined || process.platform !== 'win32') return direct
  for (const [prior, value] of entries) if (await refersToFileEntry(prior, resolved)) return value
}

/** Main-only file tools. Paths are rechecked at use time, including symlink resolution. */
export class AgentFileService implements AgentFilePort {
  private readonly pages = new FileBrowsePages()
  private readonly grepPages = new FileGrepPages()
  private readonly text: AgentFileText
  private office?: Promise<OfficeFileService>
  private readonly workbookViews = new Map<string, Map<string, { version: string; values: Promise<WorkbookValues> }>>()
  // Retain only the last print per run. Subsequent page requests reuse the
  // physical layout, never the anchors of a previous inspect or a stale write.
  private readonly lastPrint = new Map<string, { path: string; version: string; pdf?: WordPreviewPdf }>()
  // The job's input can differ from the latest inspection. Capturing a job
  // source must not change the version used by later ordinary edits.
  private readonly officeInputs = new Map<string, Map<string, { binding: FileArtifactBinding; bytes: Uint8Array }[]>>()
  captureOfficeInputs(runId: string, jobId: string, file?: { binding: FileArtifactBinding; bytes: Uint8Array }) {
    const jobs = this.officeInputs.get(runId) ?? new Map()
    // A job without a file input can also have been generated from a single
    // inspected original. Resolve that relationship before it starts, never
    // from a later inspection (in particular not during a continuation).
    if (!file && jobs.has(jobId)) return
    const inputs = jobs.get(jobId) ?? []
    if (file) inputs.push(file)
    else {
      const originals = this.officeBindings.get(runId)
      if (originals?.size !== 1) return
      const [original] = originals.values()
      const captured = original.observed.get(original.latest.fileVersion)
      if (!captured?.bytes || original.observed.size !== 1) return
      inputs.push({ binding: captured.binding, bytes: captured.bytes })
    }
    jobs.set(jobId, inputs)
    this.officeInputs.set(runId, jobs)
  }
  private readonly officeBindings = new Map<string, Map<string, {
    latest: FileArtifactBinding
    createdHere?: boolean
    editedDraftVersion?: string
    printOnRead?: boolean
    observed: Map<string, FieldObservation>
    linkSources?: Map<string, string>
  }>>()
  private readonly capturedOfficeDrafts = new Map<string, Map<string, CapturedOfficeTarget>>()
  private readonly officeCards = new Map<string, NonNullable<ExecutionFileContext['officeCard']>>()
  /** Only the tuple from an explicit comparison is retained, never a second disk model. */
  private readonly fileObservations = new Map<string, Map<string, { documentId: string; epoch: string; baseRevision: number; bindingVersion: number; version: string | null }>>()
  private readonly hostReadOnlyRoots: readonly string[]
  constructor(private readonly host: DocumentHostService, readOnlyRoots: readonly string[] = []) {
    // Main supplies only the actual installed reference library. Canonical roots
    // survive callers that omit per-run roots and cannot be bypassed by a file alias.
    this.hostReadOnlyRoots = Object.freeze([...new Set(readOnlyRoots.map(root => realpathSync(root)))])
    this.text = new AgentFileText(host)
  }
  private readOnlyRoots(context: AgentFileContext): readonly string[] {
    return [...this.hostReadOnlyRoots, ...(context.readOnlyRoots ?? [])]
  }
  get referenceIndex() {
    const root = this.hostReadOnlyRoots[0]
    return root && path.join(root, 'creative-reference', 'README.md').replaceAll('\\', '/')
  }
  // The caller has already scoped write parents. Check the destination itself
  // lexically so an as-yet uncreated file is protected as well.
  hostReadOnlyRoot(absolutePath: string) {
    return this.hostReadOnlyRoots.find(root => isInsideRoot(root, absolutePath))
  }
  async readHostReference(runId: string, absolutePath: string, kind: 'source' | 'image', signal: AbortSignal) {
    const workspaceRoot = this.hostReadOnlyRoot(absolutePath)
    if (!workspaceRoot) return
    const context: AgentFileContext = { runId, workspaceRoot, permission: 'read-only', signal, assertActive: () => signal.throwIfAborted() }
    if (kind === 'image') return { file: await this.filenameOrDirectory(context, absolutePath, false, true) }
    const file = await this.resolveReadPath(context, absolutePath)
    const { source, dirty } = await this.text.searchable(file, context)
    return { file, source, dirty }
  }
  releaseRun(runId: string): void {
    this.workbookViews.delete(runId)
    this.lastPrint.delete(runId)
    this.pages.releaseRun(runId); this.grepPages.releaseRun(runId); this.text.releaseRun(runId)
    this.officeBindings.delete(runId); this.capturedOfficeDrafts.delete(runId); this.fileObservations.delete(runId)
    this.officeCards.delete(runId)
    this.officeInputs.delete(runId)
  }
  hasOfficeDraftReference(filename: string): boolean {
    const key = fileEntryKey(filename)
    return [...this.officeCards.values()].some(card => fileEntryKey(card.path) === key)
      || [...this.capturedOfficeDrafts.values()].some(targets => targets.get(key)?.session)
      || [...this.officeInputs.values()].some(jobs => [...jobs.values()].some(inputs =>
        inputs.some(({ binding }) => fileEntryKey(binding.path) === key && officeDraftSession(binding.fileVersion))))
      || [...this.officeBindings.values()].some(bindings => officeDraftSession(bindings.get(key)?.latest.fileVersion))
  }
  captureOfficeDraftTargets(runId: string, fileContext: ExecutionFileContext | undefined): void {
    if (!fileContext) return
    if (fileContext.officeCard) this.officeCards.set(runId, structuredClone(fileContext.officeCard))
    const targets = new Map<string, CapturedOfficeTarget>()
    for (const target of fileContext.references) {
      const session = officeDraftSession(target.fileVersion), key = fileEntryKey(target.path)
      if (!session && !/\.(?:docx|xlsx|pptx)$/i.test(target.path)) continue
      const captured: CapturedOfficeTarget = targets.get(key) ?? { references: [], session }
      captured.session ??= session
      captured.references.push(structuredClone(target))
      targets.set(key, captured)
    }
    if (targets.size) this.capturedOfficeDrafts.set(runId, targets)
  }
  private officeService(): Promise<OfficeFileService> { return this.office ??= import('../office/OfficeFileService.js').then(module => new module.OfficeFileService(this.host)) }
  async verifyOfficeDraftTarget(target: FileArtifactBinding): Promise<string> {
    return (await this.officeService()).verifyDraftSession(target)
  }
  // Formula caches can predate unsaved changes. Compute from the authorized
  // bytes once per revision so volatile values also agree with the slide data.
  workbookValues(runId: string, source: { path: string; version: string; bytes: Uint8Array }, signal?: AbortSignal) {
    const key = fileEntryKey(source.path)
    let views = this.workbookViews.get(runId)
    if (!views) this.workbookViews.set(runId, views = new Map())
    const previous = views.get(key)
    if (previous?.version === source.version) return previous.values
    const values = projectEmbeddedWorkbookOffThread({ id: runId, bytes: source.bytes }, signal).then(({ snapshot }) =>
      snapshot.diagnostics?.length ? { ...snapshot.inspection, diagnostics: snapshot.diagnostics } : snapshot.inspection)
    views.set(key, { version: source.version, values })
    values.catch(() => { if (views.get(key)?.values === values) views.delete(key) })
    return values
  }
  private rememberOfficeBinding(runId: string, binding: FileArtifactBinding, bytes?: Uint8Array,
    inspection?: OfficeContentInspection | OfficeObjectSourceInspection,
    { printOnRead, editedDraft, createdHere }: { printOnRead?: boolean; editedDraft?: boolean; createdHere?: boolean } = {}): void {
    let bindings = this.officeBindings.get(runId)
    if (!bindings) { bindings = new Map(); this.officeBindings.set(runId, bindings) }
    const key = fileEntryKey(binding.path)
    const previous = bindings.get(key)
    const observed = previous?.observed ?? new Map<string, FieldObservation>()
    if (bytes || inspection?.format === 'pptx' || inspection?.format === 'docx') {
      const revision = { ...observed.get(binding.fileVersion), binding, ...(bytes ? { bytes } : {}) }
      if (inspection) rememberOfficeTargets(revision, inspection)
      if (inspection && 'workspaceFields' in inspection) revision.fields = inspection.workspaceFields
      observed.set(binding.fileVersion, revision)
    }
    // Reading another author's later edits must not grant permission to publish them.
    const editedDraftVersion = editedDraft ? binding.fileVersion : previous?.editedDraftVersion
    bindings.set(key, { latest: binding, editedDraftVersion, observed, printOnRead, linkSources: previous?.linkSources,
      createdHere: createdHere || previous?.createdHere })
  }
  private async capturedOfficeSession(runId: string, filename: string) {
    return (await observedEntry(this.capturedOfficeDrafts.get(runId), filename))?.session
      ?? officeDraftSession((await observedEntry(this.officeBindings.get(runId), filename))?.latest.fileVersion)
  }
  async openOfficeDraftForRun(runId: string, filename: string) {
    const binding = await this.bindOfficeForRun(runId, await this.officeService(), filename, true)
    const targets = this.capturedOfficeDrafts.get(runId) ?? new Map<string, CapturedOfficeTarget>()
    const key = fileEntryKey(binding.path)
    targets.set(key, { session: officeDraftSession(binding.fileVersion), references: targets.get(key)?.references ?? [] })
    this.capturedOfficeDrafts.set(runId, targets)
  }
  private async bindOfficeForRun(runId: string, service: OfficeFileService, filename: string, open = false): Promise<FileArtifactBinding> {
    const binding = await service.bindWorking(filename, open), captured = await this.capturedOfficeSession(runId, filename)
    if (captured && officeDraftSession(binding.fileVersion) !== captured)
      throw new Error('本次任务引用的 Office 草稿已关闭或重新打开，请从当前标签重新发起。')
    return binding
  }
  private inWriteRoot(context: AgentFileContext, resolved: string): boolean {
    return isInsideRoot(context.workspaceRoot, resolved)
      || !!context.assemblyRoot && isInsideRoot(context.assemblyRoot, resolved)
  }
  private async mayRead(context: AgentFileContext, resolved: string): Promise<boolean> {
    if (context.permission === 'full' || this.inWriteRoot(context, resolved)) return true
    for (const candidate of context.boundPaths ?? []) {
      const filename = await fs.realpath(candidate).catch(() => null)
      if (filename && fileEntryKey(filename) === fileEntryKey(resolved)) return true
    }
    for (const candidate of this.readOnlyRoots(context)) {
      const root = await fs.realpath(candidate).catch(() => null)
      if (root && isInsideRoot(root, resolved)) return true
    }
    return false
  }
  private async writeExclusions(context: AgentFileContext): Promise<string[]> {
    const roots = this.readOnlyRoots(context)
    const excluded = [...roots]
    for (const root of roots) {
      const real = await fs.realpath(root).catch(() => null)
      if (real && real !== root) excluded.push(real)
    }
    return excluded
  }
  private async mayWrite(context: AgentFileContext, resolved: string, exclusions?: string[]): Promise<boolean> {
    if ((exclusions ?? await this.writeExclusions(context)).some(root => isInsideRoot(root, resolved))) return false
    return context.permission !== 'read-only' && (context.permission === 'full' || this.inWriteRoot(context, resolved)
      || (context.approvedOutsidePaths ?? []).some(approved => isInsideRoot(approved, resolved)))
  }
  private async directory(context: AgentFileContext, raw?: string, allowOutside = false): Promise<{ directory: string; fallback: boolean }> {
    const preferred = startDirectory(context)
    const wanted = raw ? path.resolve(context.workspaceRoot, raw) : preferred.directory
    let target, fallback = false
    try { target = await inspectPath(wanted) }
    catch (error) {
      if (raw || wanted === context.workspaceRoot || !error || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT') throw error
      target = await inspectPath(context.workspaceRoot); fallback = true
    }
    const directory = target.resolved
    if (target.linked || !target.stat.isDirectory()) throw new Error('目标不是可访问文件夹')
    if (!allowOutside && !await this.mayRead(context, directory)) throw new AgentFilePermissionError('当前权限不允许访问工作空间外文件夹')
    return { directory, fallback }
  }
  private async fileTarget(context: AgentFileContext, raw: string, access: 'read' | 'write' | 'preflight', kind: 'source' | 'office') {
    const { resolved: filename, linked, stat } = await inspectPath(path.resolve(context.workspaceRoot, raw))
    if (linked && (access !== 'read' || kind !== 'office')) throw new AgentFilePermissionError('不能通过符号链接修改文件或打开源文。')
    if (!stat.isFile()) throw new Error('目标不是可访问文件')
    // The gateway holds the original frozen grant. A successful create adds
    // read access to this exact Office file for this run, never to its directory.
    const createdHere = access === 'read' && kind === 'office' && (await observedEntry(this.officeBindings.get(context.runId), filename))?.createdHere
    const writable = !linked && await this.mayWrite(context, filename)
    if (access === 'read' ? !createdHere && !await this.mayRead(context, filename) : access === 'write' && !writable)
      throw new AgentFilePermissionError('当前权限不允许访问工作空间外文件')
    if (kind === 'office') officeFormat(filename)
    else sourceFileKind(filename) // Binary and structured formats use their actual importers.
    return { filename, writable }
  }
  private async filename(context: AgentFileContext, raw: string, access: 'read' | 'write' = 'read', preflight = false): Promise<string> {
    return (await this.fileTarget(context, raw, preflight ? 'preflight' : access, 'source')).filename
  }
  /** Canonical path lookup for an existing authorized source; no content read or new grant. */
  async resolveReadPath(context: AgentFileContext, raw: string): Promise<string> {
    context.assertActive?.()
    const filename = await this.filename(context, raw)
    context.assertActive?.()
    return filename
  }
  async pageResources(context: AgentFileContext, page: DocumentSnapshot) {
    const { binding, documentId, epoch, revision } = page
    if (binding.kind !== 'file') return
    // Binding an outside entry does not grant access to its neighbours.
    const base = path.dirname(binding.path)
    if (!isInsideRoot(context.workspaceRoot, base)) return
    const actual = await fs.realpath(base).catch(() => undefined)
    if (!actual || path.relative(base, actual)) return
    const { closure } = await this.host.captureHtmlExport({ type: 'html-document', documentId, epoch, revision,
      bindingVersion: binding.bindingVersion })
    return { ...page.model.resources, assets: Object.fromEntries(closure.siblingFiles) }
  }
  private async prepareHtmlCopy(context: AgentFileContext, from: string, content: string): Promise<AgentFileContext> {
    const target = await this.host.tools.resolveWholeDocumentHandle(context.runId, from, 'read')
    const page = this.host.registry.get(target.documentId).read()
    if (page.epoch !== target.epoch || page.revision !== target.revision
      || (page.binding.kind === 'file' ? page.binding.bindingVersion : null) !== target.bindingVersion)
      throw new Error('网页副本来源版本已改变，请重新读取当前稿。')
    if (page.model.kind !== 'text' || !isHtmlDocument(page)) throw new Error('网页副本需要原网页的整稿 target。')
    const draftResources = await this.pageResources(context, page) ?? page.model.resources
    return { ...context, draftResources, htmlCopy: reconcileHtmlRewrite(page.model.source, content) }
  }
  async pageSource(context: AgentFileContext, requested: string, edit = false) {
    const filename = await this.filename(context, requested, edit ? 'write' : 'read')
    if (!isInsideRoot(context.workspaceRoot, filename) || path.relative(requested, filename))
      throw new AgentFilePermissionError('网页引用的源文件位置已改变。')
    if (edit) await this.host.open(filename)
    const { source, version, snapshot } = await this.text.searchable(filename)
    if (edit && !snapshot) throw new Error('源文件未在编辑器中打开，未执行修改。')
    return { source, version }
  }
  /** Called on explicit discovery only. No imports, code reads or global index. */
  async workspaceScripts(context: AgentFileContext): Promise<string[]> {
    try {
      const { directory } = await this.directory(context, 'tools')
      if (!isInsideRoot(context.workspaceRoot, directory)) return []
      const files = await fs.readdir(directory, { withFileTypes: true })
      return files.filter(file => file.isFile() && /\.py$/i.test(file.name)).map(file => 'tools/' + file.name)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }
  async preflightCreate(context: AgentFileContext, raw: unknown): Promise<{ directory: string; outside: boolean }> {
    const input = creationInput(raw)
    if (context.permission === 'read-only') throw new Error('只读任务不能创建文件')
    validateWorkspaceEntryName(input.name)
    createKind(input.name, input.kind)
    if (input.prepareParent && input.path) {
      const directory = await scopedArtifactParent(context.workspaceRoot, path.resolve(context.workspaceRoot, input.path))
      await this.requireMutationScope(context, [path.join(directory, input.name)])
      return { directory, outside: false }
    }
    const { directory } = await this.directory(context, input.path, true)
    return { directory, outside: !this.inWriteRoot(context, directory) }
  }
  async preflightMutation(context: AgentFileContext, name: AgentFileMutationName, raw: unknown): Promise<{ paths: string[]; outside: boolean; prepareParent?: true }> {
    if (context.permission === 'read-only') throw new Error('只读任务不能修改文件')
    let paths: string[]
    if (name === 'file.create') {
      if (sourceDraft.safeParse(raw).success) return { paths: [], outside: false }
      const input = creationInput(raw), preflight = await this.preflightCreate(context, input)
      paths = [path.join(preflight.directory, input.name)]
    } else if (name === 'file.archive') {
      const { destination } = agentFileSchemas[name].parse(raw)
      const { directory } = await this.directory(context, path.dirname(destination))
      if (!isInsideRoot(context.workspaceRoot, directory)) throw new AgentFilePermissionError('历史文件只能另存到当前工作空间。')
      validateWorkspaceEntryName(path.basename(destination))
      paths = [path.join(directory, path.basename(destination))]
    } else if (name === 'file.write') {
      const input = agentFileSchemas[name].parse(raw)
      if (input.mode === 'create') {
        const target = resolveFileCreation(input)
        if (!target) {
          if (input.kind !== 'glx-v2') sourceDraft.parse(input)
          return { paths: [], outside: false }
        }
        const { directory, filename, kind } = target
        if (kind === 'glx-v2' && input.content !== '')
          throw new Error('新建果铃工程请传空正文，不能把普通源文写入工程归档')
        const wanted = path.resolve(context.workspaceRoot, directory ?? '.', filename)
        try { paths = [path.join((await this.directory(context, path.dirname(wanted), true)).directory, filename)] }
        catch (error) {
          if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error
          if (input.prepareParent === false || !isInsideRoot(context.workspaceRoot, wanted))
            throw new AgentFileMissingParent(error instanceof Error ? error.message : String(error), wanted)
          const directory = await scopedArtifactParent(context.workspaceRoot, path.dirname(wanted))
          paths = [path.join(directory, path.basename(wanted))]
          await this.requireMutationScope(context, paths)
          return { paths, outside: false, prepareParent: true }
        }
      } else paths = [await this.filename(context, input.path, 'write', true)]
    } else if (name === 'file.reconcile') {
      const input = agentFileSchemas[name].parse(raw)
      paths = [await this.documentFilename(context, input.path, true)]
    } else if (name === 'file.patch') {
      const input = agentFileSchemas[name].parse(raw)
      const file = await this.filename(context, input.path, 'write', true)
      paths = [file]
      if (!context.operationCall && !input.expectedVersion && (context.permission === 'ask'
        || context.permission === 'workspace' && !this.inWriteRoot(context, file)) && await this.mayRead(context, file))
        context.patchAtApproval = { path: file, source: (await this.text.searchable(file)).source }
    } else if (name === 'file.mkdir') {
      const input = agentFileSchemas[name].parse(raw)
      validateWorkspaceEntryName(input.name)
      paths = [path.join((await this.directory(context, input.path, true)).directory, input.name)]
    } else if (name === 'file.rename' || name === 'file.trash') {
      const inputs = name === 'file.rename' ? [agentFileSchemas[name].parse(raw).path] : agentFileSchemas[name].parse(raw).paths
      paths = await Promise.all(inputs.map(value => this.filenameOrDirectory(context, value, true)))
      if (name === 'file.rename') {
        const input = agentFileSchemas[name].parse(raw)
        validateWorkspaceEntryName(input.name)
        paths.push(path.join(path.dirname(paths[0]!), input.name))
      }
    } else {
      const input = agentFileSchemas[name].parse(raw)
      const singleFile = name === 'file.copy' && 'prepareParent' in input && input.prepareParent !== undefined
      if (singleFile && input.sources.length !== 1) throw new Error('创建父目录时仅可指定单个源文件。')
      const sources = await Promise.all(input.sources.map(value => this.filenameOrDirectory(context, value, name === 'file.move', singleFile)))
      const copyName = 'name' in input && typeof input.name === 'string' ? input.name : undefined
      const prepareParent = singleFile ? input.prepareParent : name === 'file.copy' && context.htmlCopyFrom
      const destination = prepareParent
        ? await scopedArtifactParent(context.workspaceRoot, path.resolve(context.workspaceRoot, input.destination))
        : (await this.directory(context, input.destination, true)).directory
      paths = [...sources, ...sources.map(source => path.join(destination, transferEntryName(source, sources.length, copyName)))]
      if (prepareParent) {
        await this.requireMutationScope(context, paths, sources.length)
        return { paths, outside: false, prepareParent: true }
      }
    }
    return { paths, outside: paths.some(value => !this.inWriteRoot(context, value)) }
  }
  private async filenameOrDirectory(context: AgentFileContext, raw: string, forWrite: boolean, fileOnly = false): Promise<string> {
    const { resolved: value, stat, linked } = await inspectPath(path.resolve(context.workspaceRoot, raw))
    if (fileOnly && !stat.isFile()) throw new Error('请指定单个源文件，不能复制整个目录。')
    if (linked || !stat.isFile() && !stat.isDirectory()) throw new Error('目标不是可访问文件或文件夹')
    if (forWrite ? !await this.mayWrite(context, value) && !(context.permission !== 'read-only' && !isInsideRoot(context.workspaceRoot, value))
      : !await this.mayRead(context, value)) throw new AgentFilePermissionError('当前权限不允许访问工作空间外文件')
    return value
  }
  private async requireMutationScope(context: AgentFileContext, paths: string[], copySources = 0, destructiveSources = 0): Promise<void> {
    if (context.permission === 'read-only') throw new Error('只读任务不能修改文件')
    const exclusions = await this.writeExclusions(context)
    for (let i = 0; i < paths.length; i++) {
      if (i < copySources && await this.mayRead(context, paths[i]!)) continue
      // Renaming, moving or trashing a directory also mutates its protected
      // descendants. A normal create/copy target in their parent does not.
      if (i < destructiveSources && exclusions.some(root => isInsideRoot(paths[i]!, root)))
        throw new Error('当前操作不能移动、重命名或删除包含只读资料的目录')
      if (!await this.mayWrite(context, paths[i]!, exclusions)) {
        if (exclusions.some(root => isInsideRoot(root, paths[i]!)))
          throw new AgentFilePermissionError(this.inWriteRoot(context, paths[i]!) ? '这是只读原件，请保留原件并另建副本。'
            : '工作空间外修改需要当前操作的明确批准。只读原件即使获批也不能覆盖，请另建副本。')
        throw new Error('工作空间外修改需要当前操作的明确批准')
      }
    }
  }

  private async documentFilename(context: AgentFileContext, raw: string, forWrite = false): Promise<string> {
    try { return await this.filename(context, raw, forWrite ? 'write' : 'read', forWrite) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      // A deleted/moved file can still be compared through its existing formal binding.
      const wanted = path.resolve(context.workspaceRoot, raw)
      if (!this.host.registry.findOpenFile(wanted) || !await this.mayRead(context, wanted)) throw error
      return wanted
    }
  }
  private async openedFile(context: AgentFileContext, filename: string, snapshot: DocumentSnapshot): Promise<NonNullable<AgentFileOutcome['opened']>> {
    return { documentId: snapshot.documentId, kind: snapshot.model.kind, name: filename, writable: await this.mayWrite(context, filename) }
  }
  private glxInfo(snapshot: DocumentSnapshot) {
    if (!isGlxV2Model(snapshot.model)) return
    return { kind: 'glx-v2', epoch: snapshot.epoch, revision: snapshot.revision,
      project: projectSummary(modelToProjectData(snapshot.model), snapshot.revision) }
  }
  private async openFile(context: AgentFileContext, filename: string): Promise<AgentFileOutcome> {
    const snapshot = await this.host.open(filename)
    return { data: { path: filename, documentId: snapshot.documentId, kind: snapshot.model.kind, ...this.glxInfo(snapshot) },
      opened: await this.openedFile(context, filename, snapshot) }
  }
  async observeFile(context: AgentFileContext, raw: unknown): Promise<AgentFileOutcome> {
    const input = agentFileSchemas['file.observe'].parse(raw)
    const filename = await this.documentFilename(context, input.path)
    context.assertActive?.()
    const opened = this.host.registry.findOpenFile(filename) ?? await this.host.open(filename)
    const current = await this.host.registry.get(opened.documentId).drain()
    const disk = await this.host.observeFile(current.documentId)
    context.assertActive?.()
    let observations = this.fileObservations.get(context.runId)
    if (!observations) { observations = new Map(); this.fileObservations.set(context.runId, observations) }
    const key = fileEntryKey(current.binding.kind === 'file' ? current.binding.path : filename)
    observations.set(key, { documentId: current.documentId, epoch: current.epoch,
      baseRevision: current.revision, bindingVersion: disk.bindingVersion, version: disk.version })
    const summary = (model: DocumentSnapshot['model'] | null) => {
      if (!model) return null
      if (isGlxV2Model(model)) return { kind: 'glx-v2', pages: modelToProjectData(model).deck.pages.map(({ id, title, path }) => ({ id, title, path })) }
      if (!isSourceDocumentModel(model)) return null
      const end = textPageEnd(model.source, 0, input.limit ?? 8000)
      return { kind: model.kind, source: model.source.slice(0, end), total: model.source.length, truncated: end < model.source.length }
    }
    const openedFile = await this.openedFile(context, filename, current)
    return { data: { path: filename, current: { ...summary(current.model), revision: current.revision, dirty: current.dirty },
      disk: { ...summary(disk.model), version: disk.version, exists: !!disk.model },
      changed: current.binding.kind === 'file' && current.binding.version !== disk.version,
      choices: disk.model && openedFile.writable ? ['disk', 'local'] : [], observation: 'current-and-disk-compared' },
      opened: openedFile }
  }
  async reconcileFile(context: AgentFileContext, raw: unknown): Promise<AgentFileOutcome> {
    const input = agentFileSchemas['file.reconcile'].parse(raw)
    const filename = await this.documentFilename(context, input.path, true)
    await this.requireMutationScope(context, [filename])
    const compared = await observedEntry(this.fileObservations.get(context.runId), filename)
    if (!compared) throw new Error('请先比较当前文件与磁盘版本，再选择采纳磁盘或保留当前稿')
    if (input.expectedVersion !== undefined && input.expectedVersion !== compared.version)
      throw new Error('指定磁盘版本不属于最近的比较，请重新比较')
    const current = await this.host.registry.get(compared.documentId).drain()
    if (current.binding.kind !== 'file' || !await refersToFileEntry(current.binding.path, filename))
      throw new Error('比较的文档文件位置已改变，请重新比较')
    context.assertActive?.()
    const reconciled = await this.host.reconcileFile({ ...compared, choice: input.choice }, context.assertActive)
    this.fileObservations.get(context.runId)?.delete(fileEntryKey(current.binding.path))
    return { data: { path: filename, documentId: reconciled.documentId, epoch: reconciled.epoch,
      choice: input.choice, status: 'reconciled', saved: !reconciled.dirty, dirty: reconciled.dirty,
      revision: reconciled.revision, undoDepth: reconciled.undoDepth, persistence: 'recoverable',
      diskVersion: reconciled.binding.kind === 'file' ? reconciled.binding.version : null },
      opened: await this.openedFile(context, filename, reconciled) }
  }
  /** Original bytes for material import, browser upload, computation and component packages. */
  async authorizeTaskInput(context: AgentFileContext, raw: string): Promise<string> {
    context.assertActive?.()
    const requested = path.resolve(context.workspaceRoot, raw)
    let actual: string
    try { actual = await fs.realpath(requested) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      // An opened current draft survives deletion of its former disk file.
      // Resolve the existing ancestor for the same realpath read boundary.
      let ancestor = path.dirname(requested)
      for (;;) {
        try { actual = path.resolve(await fs.realpath(ancestor), path.relative(ancestor, requested)); break }
        catch (cause) {
          if ((cause as NodeJS.ErrnoException).code !== 'ENOENT' || path.dirname(ancestor) === ancestor) throw cause
          ancestor = path.dirname(ancestor)
        }
      }
      const bound = (context.boundPaths ?? []).some(value => fileEntryKey(value) === fileEntryKey(requested))
      if (!await this.mayRead(context, actual) && !bound)
        throw new AgentFilePermissionError('当前权限不允许访问工作空间外文件')
      context.assertActive?.()
      return requested
    }
    if (!await this.mayRead(context, actual)) throw new AgentFilePermissionError('当前权限不允许访问工作空间外文件')
    context.assertActive?.()
    return actual
  }
  /** Enumerate task inputs without sending a directory to the single-file artifact owner. */
  async taskInputDirectory(context: AgentFileContext, raw: string, signal?: AbortSignal): Promise<{
    files: readonly string[]; verify(): Promise<void>
  } | undefined> {
    const active = () => { signal?.throwIfAborted(); context.assertActive?.() }
    active()
    const root = await this.authorizeTaskInput(context, raw)
    const initial = await fs.lstat(root).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined // An opened current draft may no longer exist on disk.
      throw error
    })
    active()
    if (!initial?.isDirectory()) return undefined
    if (!sameLexicalPath(path.resolve(context.workspaceRoot, raw), root))
      throw new Error('目录来源包含链接或位置已改变；未冻结来源')
    const scan = async () => {
      const files: string[] = [], entries: string[] = []
      const visit = async (filename: string): Promise<void> => {
        active()
        const stat = await fs.lstat(filename, { bigint: true })
        const resolved = await fs.realpath(filename)
        if (stat.isSymbolicLink() || !isInsideRoot(root, resolved)
          || !sameLexicalPath(resolved, filename))
          throw new Error('目录来源包含链接或越界成员；未冻结来源')
        if (!stat.isDirectory() && !stat.isFile()) throw new Error('目录来源只支持普通文件和目录')
        if (!await this.mayRead(context, resolved)) throw new AgentFilePermissionError('当前权限不允许读取目录来源成员')
        entries.push(JSON.stringify([path.relative(root, filename), stat.isDirectory() ? 'directory' : 'file',
          String(stat.dev), String(stat.ino), String(stat.size), String(stat.mtimeNs), String(stat.ctimeNs)]))
        if (stat.isDirectory()) {
          for (const name of (await fs.readdir(filename)).sort()) await visit(path.join(filename, name))
        } else files.push(filename)
        active()
      }
      await visit(root)
      return { files, identity: entries.join('\n') }
    }
    const before = await scan()
    return { files: before.files, verify: async () => {
      const after = await scan()
      if (before.identity !== after.identity) throw new Error('目录来源在冻结期间改变；请重新读取后重试')
      active()
    } }
  }
  /** A path chosen as material follows the same live source as file.read.
   * Explicit disk inputs and already delivered attachments keep their own versions. */
  async readCurrentMaterial(context: AgentFileContext, raw: string,
    expected?: Pick<ExecutionFileReference, 'fileVersion' | 'bindingVersion'>) {
    const filename = await this.authorizeTaskInput(context, raw)
    const opened = await this.host.readOpenedSource(filename, { refresh: true, assertActive: context.assertActive })
    context.assertActive?.()
    if (opened && isSourceDocumentModel(opened.model)) {
      return { path: filename, name: path.basename(filename), version: sourceDocumentVersion(opened),
        bytes: new TextEncoder().encode(opened.model.source) }
    }
    return await this.readCurrentMedia(context, filename, expected) ?? this.readAuthorizedFile(context, filename)
  }
  async readCurrentMedia(context: AgentFileContext, filename: string,
    expected?: Pick<ExecutionFileReference, 'fileVersion' | 'bindingVersion'>) {
    if (!/\.(?:pdf|png|jpe?g|webp|avif)$/i.test(filename)) return
    const source = await this.filenameOrDirectory(context, filename, false)
    context.assertActive?.()
    const material = await this.host.readCurrentMediaMaterial(source, expected, context.assertActive)
    context.assertActive?.()
    return { path: source, name: path.basename(source), ...material }
  }
  async readAuthorizedFile(context: AgentFileContext, raw: string, jobId?: string): Promise<{ path: string; name: string; version: string; bytes: Uint8Array }> {
    context.assertActive?.()
    const filename = await this.filenameOrDirectory(context, raw, false)
    if (/\.(?:docx|xlsx|pptx)$/i.test(filename)) {
      const office = await this.officeService(), binding = await this.bindOfficeForRun(context.runId, office, filename)
      const bytes = await office.readWorking(binding, { actor: 'ai', assertActive: context.assertActive })
      context.assertActive?.()
      if (jobId) this.captureOfficeInputs(context.runId, jobId, { binding, bytes })
      return { path: binding.path, name: path.basename(binding.path), version: binding.fileVersion, bytes }
    }
    const binding = await this.host.artifacts.bind(filename)
    const bytes = await this.host.artifacts.read(binding)
    context.assertActive?.()
    return { path: binding.path, name: path.basename(binding.path), version: binding.fileVersion, bytes }
  }
  async preflightOffice(context: AgentFileContext, name: OfficeContentToolName, raw: unknown): Promise<{ paths: string[]; outside: boolean; sourcePath?: string; writable?: boolean }> {
    if (name !== 'office.inspect' && context.permission === 'read-only') throw new Error('只读任务不能修改 Office 文件')
    let filename: string
    if (name === 'office.save') {
      const input = officeContentSchemas[name].parse(raw)
      const { filename: sourcePath } = await this.fileTarget(context, input.path, input.action === 'copy' ? 'read' : 'preflight', 'office')
      filename = sourcePath
      if (input.action === 'copy') {
        const copyName = path.basename(input.destination)
        validateWorkspaceEntryName(copyName)
        if (officeFormat(copyName) !== officeFormat(sourcePath)) throw new Error('Office 副本必须保留原文件格式。')
        filename = path.join((await this.directory(context, path.dirname(input.destination), true)).directory, copyName)
        if (await refersToFileEntry(filename, sourcePath)) throw new Error('请为副本指定新文件名，不能覆盖原件。')
      }
      return { paths: [filename], outside: !this.inWriteRoot(context, filename), sourcePath }
    }
    if (name === 'office.create') {
      const input = officeContentSchemas[name].parse(raw)
      validateWorkspaceEntryName(input.name)
      if (officeFormat(input.name) !== input.content.format) throw new Error('Office 文件名与内容格式不符')
      filename = path.join((await this.directory(context, input.path, true)).directory, input.name)
    } else {
      const input = officeContentSchemas[name].parse(raw)
      const target = await this.fileTarget(context, input.path, name === 'office.inspect' ? 'read' : 'preflight', 'office')
      filename = target.filename
      if (name === 'office.inspect') return { paths: [filename], outside: !this.inWriteRoot(context, filename), writable: target.writable }
      if ('content' in input && input.content && officeFormat(filename) !== input.content.format)
        throw new Error('Office 文件原格式与修改内容不符')
    }
    return { paths: [filename], outside: !this.inWriteRoot(context, filename) }
  }
  private assemblyOutcome(context: AgentFileContext, outcome: AgentFileOutcome): AgentFileOutcome {
    const data = outcome.data
    return context.assemblyRoot && data && typeof data === 'object' && 'path' in data && typeof data.path === 'string'
      && isInsideRoot(context.assemblyRoot, data.path)
      ? { ...outcome, data: { ...data, purpose: 'assembly' as const } } : outcome
  }
  async executeOffice(context: AgentFileContext, name: OfficeContentToolName, raw: unknown, operationId: string, candidateBytes?: Uint8Array, readImage?: OfficeImageReader): Promise<AgentFileOutcome> {
    const outcome = this.assemblyOutcome(context, await this.executeOfficeWithinScope(context, name, raw, operationId, candidateBytes, readImage))
    // Inline image bytes belong to the renderer snapshot, not the model's text
    // context or repeated tool journal. Keep their original identity and geometry.
    const data = outcome.data
    if (data && typeof data === 'object' && 'inspection' in data) {
      const inspection = data.inspection as OfficeContentInspection | undefined
      if (inspection?.format === 'pptx') {
        const facts = chartFacts(inspection)
        if (facts) return { ...outcome, data: { ...data, chartFacts: facts } }
      }
      if (inspection?.format === 'xlsx') {
        const textFormulas = inspection.sheets.flatMap(sheet => sheet.cells
          .filter(cell => !cell.formula && typeof cell.value === 'string' && cell.value.startsWith('='))
          .map(cell => ({ sheet: sheet.name, cell: cell.cell })))
        if (textFormulas.length) return { ...outcome, data: { ...data, formulaText: { cells: textFormulas,
          notice: '这些格以 = 开头，但保存的是文字，不会重算。若意在计算，请用 office.edit 的 {sheet,cell,value:{formula:"A1+B1"}}。原本要展示公式文字则保留。' } } }
      }
      if (inspection?.format === 'docx') return { ...outcome, data: { ...data, inspection: docxToolInspection(inspection) } }
    }
    return outcome
  }
  private async executeOfficeWithinScope(context: AgentFileContext, name: OfficeContentToolName, raw: unknown, operationId: string, candidateBytes?: Uint8Array, readImage?: OfficeImageReader): Promise<AgentFileOutcome> {
    if (!context.workspaceRoot || !path.isAbsolute(context.workspaceRoot)) throw new Error('任务缺少已冻结的工作空间位置')
    context.assertActive?.()
    const scope = await this.preflightOffice(context, name, raw)
    const service = await this.officeService()
    const print = async (binding: FileArtifactBinding, bytes: Uint8Array, preview: true | { pages: number[] }, inspection?: OfficeContentInspection) => {
      const previous = this.lastPrint.get(context.runId)
      const snapshot = previous?.path === binding.path && previous.version === binding.fileVersion
        ? previous : { path: binding.path, version: binding.fileVersion }
      if (!context.signal?.aborted) this.lastPrint.set(context.runId, snapshot)
      const { officePrintProof } = await import('../office/officeProof.js')
      return officePrintProof(bytes, officeFormat(binding.path), preview, inspection, context.signal, snapshot)
    }
    if (name === 'office.inspect') {
      const filename = scope.paths[0]!, binding = await this.bindOfficeForRun(context.runId, service, filename)
      const { object, find, preview: requested, trial, links } = officeContentSchemas[name].parse(raw)
      // Consume the new design's first proof on a whole-document read, even
      // if the author first looked up a cell or fixed a formula in this run.
      const last = this.officeBindings.get(context.runId)?.get(fileEntryKey(binding.path))
      const pending = last?.printOnRead && last.latest.fileVersion === binding.fileVersion
      const focused = !!(object || find || trial || links)
      const preview = requested ?? (!focused && pending)
      const keepPending = pending && focused && !preview
      if (trial && officeFormat(filename) !== 'xlsx') throw new Error('trial 仅用于 XLSX 工作表。')
      const inspect = async (observedBytes: Uint8Array, data: object, inspection?: OfficeContentInspection) => {
        const [result, calculation] = await Promise.all([
          preview && print(binding, observedBytes, preview, inspection),
          trial && import('../office/xlsxTrial.js').then(({ trialXlsx }) => trialXlsx(observedBytes, trial, inspection, context.signal))
            .catch(error => ({ status: 'unavailable', error: error instanceof Error ? error.message : '未能完成试算' })),
        ])
        context.assertActive?.()
        if (officeDraftSession(binding.fileVersion)) service.verifyDraftSession(binding)
        return { data: { path: filename, ...(result ? { preview: result.preview } : {}),
          ...(calculation ? { trial: calculation } : {}), ...data, writable: scope.writable },
          ...(result && result.proofImages?.length ? { proofImages: result.proofImages } : {}) }
      }
      if (find && officeFormat(filename) !== 'xlsx') throw new Error('find 仅用于 XLSX 工作表。')
      if (links) {
        const { fieldRead, fieldSourceKey, fieldSummary, runFieldTool } = await import('./officeFieldTools.js')
        const request = await fieldRead(links, this.host.files, context, binding)
        const result = await runFieldTool(this.host.files, service, context, binding, request, {})
        const { observedBytes, inspection } = result.officeResult
        if (!observedBytes) throw new Error('未取得关联目标版本，请重新读取文稿。')
        this.rememberOfficeBinding(context.runId, binding, observedBytes, inspection, { printOnRead: keepPending })
        const known = this.officeBindings.get(context.runId)!.get(fileEntryKey(binding.path))!
        const sourceKey = fieldSourceKey(request)
        if (sourceKey && result.sourceVersion) (known.linkSources ??= new Map()).set(sourceKey, result.sourceVersion)
        return inspect(observedBytes, { binding, links: fieldSummary(result, request) }, inspection)
      }
      if (object) {
        if (officeFormat(filename) !== object.format) throw new Error('对象原生结构的格式与当前文件不符。')
        const { inspectOfficeObjectSourceOffThread } = await import('../office/officeContentWorker.js')
        const observedBytes = await service.readWorking(binding, { actor: 'ai', assertActive: context.assertActive })
        const source = await inspectOfficeObjectSourceOffThread(observedBytes, object)
        context.assertActive?.()
        if (officeDraftSession(binding.fileVersion)) service.verifyDraftSession(binding)
        this.rememberOfficeBinding(context.runId, binding, observedBytes, source, { printOnRead: keepPending })
        return inspect(observedBytes, { binding, object: source })
      }
      const { observedBytes, ...inspected } = await service.inspect(binding, officeFormat(filename),
        { actor: 'ai', signal: context.signal, assertActive: context.assertActive },
        bytes => this.workbookValues(context.runId, { path: binding.path, version: binding.fileVersion, bytes }, context.signal))
      const matches = find && inspected.inspection.format === 'xlsx' ? findXlsxMatches(inspected.inspection.sheets, find) : undefined
      this.rememberOfficeBinding(context.runId, binding, observedBytes, inspected.inspection, { printOnRead: keepPending })
      return inspect(observedBytes, matches ? { binding, matches } : inspected, inspected.inspection)
    }
    await this.requireMutationScope(context, scope.paths)
    if (name === 'office.save') {
      const input = officeContentSchemas[name].parse(raw), sourcePath = scope.sourcePath!
      const known = await observedEntry(this.officeBindings.get(context.runId), sourcePath)
      if (!known?.editedDraftVersion || known.editedDraftVersion !== known.latest.fileVersion)
        throw new Error('只能保存本任务实际修改过的当前 Office 草稿。')
      const source = known.latest
      if (input.expectedVersion !== undefined && input.expectedVersion !== source.fileVersion)
        throw new Error('Office 草稿版本已改变，请核对当前内容。')
      const target = scope.paths[0]!
      const root = input.action === 'copy' ? await this.host.files.registerRoot(path.dirname(target)) : undefined
      const binding = await service.saveTaskDraft(source, root && {
        workspaceId: root.workspaceId, targetDirectoryId: root.rootEntryId, operationId, name: path.basename(target),
      }, { actor: 'ai', assertActive: context.assertActive, signal: context.signal })
      return { data: { status: 'saved', saved: true, path: binding.path, binding, sourcePath,
        sourceVersion: source.fileVersion, action: input.action } }
    }
    const writeOutcome = async (result: OfficeFileResult, preview: boolean | { pages: number[] } | undefined,
      printOnRead?: boolean, previous?: FileArtifactBinding): Promise<AgentFileOutcome> => {
      const { observedBytes, ...saved } = result
      const applied = previous && (saved.applied ?? saved.binding.fileVersion !== previous.fileVersion)
      const editedDraft = saved.status === 'draft' && applied === true
      const data = { ...saved, path: saved.binding.path, saved: saved.status === 'saved',
        ...(previous ? { applied } : {}),
        ...(editedDraft && { saveHint: '修改已应用到当前草稿，原件尚未保存。' }) }
      // Only draft edits need a retained merge base. A proof consumes the pending
      // first print and uses the receipt bytes without another file read.
      if (!context.signal?.aborted) this.rememberOfficeBinding(context.runId, saved.binding,
        saved.status === 'draft' || name === 'office.acceptCandidate' ? observedBytes : undefined, saved.inspection,
        { printOnRead: printOnRead && !preview, editedDraft })
      if (!preview) return { data }
      try {
        if (!observedBytes) throw new Error('缺少此次写入的印样快照')
        const proof = await print(saved.binding, observedBytes, preview, saved.inspection)
        context.signal?.throwIfAborted()
        return { data: { ...data, preview: proof.preview }, ...(proof.proofImages?.length ? { proofImages: proof.proofImages } : {}) }
      } catch (error) {
        // Cancellation or a missing renderer after commit must preserve the write receipt.
        const unavailable = context.signal?.aborted ? '印样生成已取消' : error instanceof Error ? error.message : '未能生成实际印样'
        return { data: { ...data, preview: { unavailable } } }
      }
    }
    if (name === 'office.create') {
      const input = officeContentSchemas[name].parse(raw), directory = path.dirname(scope.paths[0]!)
      const content = input.content
      if (content.format === 'pptx') {
        const sources = new Map<string, Promise<string>>()
        const read = async (source: string) => {
          const filename = await this.resolveReadPath(context, source)
          const { data } = await this.text.read(context, filename, Number.MAX_SAFE_INTEGER)
          return (data as { text: string }).text.replace(/^\uFEFF/, '')
        }
        const load = (source: string) => {
          const cached = sources.get(source) ?? read(source)
          sources.set(source, cached)
          return cached
        }
        await Promise.all(content.slides.map(async slide => {
          const [pens, artwork] = await Promise.all([slide.sketchFrom && load(slide.sketchFrom), slide.svgFrom && load(slide.svgFrom)])
          if (pens !== undefined) {
            try { slide.sketch = [...sketch.parse(JSON.parse(pens)), ...(slide.sketch ?? [])] }
            catch { throw new Error('题图文件应为 sketch 笔画数组，请核对 ' + slide.sketchFrom) }
            delete slide.sketchFrom
          }
          if (artwork !== undefined) {
            if (slide.svg) Object.assign(slide, { svgLibrary: artwork })
            else slide.svg = artwork
            delete slide.svgFrom
          }
        }))
      }
      const root = await this.host.files.registerRoot(directory)
      const saved = await service.create({ operationId, workspaceId: root.workspaceId, targetDirectoryId: root.rootEntryId, name: input.name },
        { ...content, operation: 'create' }, { assertActive: context.assertActive })
      const printOnRead = content.format === 'docx' ? !!content.page
        : content.format === 'xlsx' ? content.sheets.some(sheet => sheet.regions?.some(region => region.role))
        : !!content.design || content.slides.some(slide => !!slide.design || !!slide.highlights?.length || !!slide.sketch?.length || !!slide.svg || !!slide.table || !!slide.labels?.length)
      return writeOutcome(saved, input.preview, printOnRead)
    }
    const input = officeContentSchemas[name].parse(raw), filename = scope.paths[0]!
    const known = await observedEntry(this.officeBindings.get(context.runId), filename)
    const card = this.officeCards.get(context.runId)
    const restricted = card?.restrictToSelection || input.onlySelection
    const selection = restricted ? card?.selection : undefined
    if (name === 'office.acceptCandidate') {
      const candidate = officeContentSchemas[name].parse(raw)
      const job = resolveJobArtifactSource(candidate.source)?.job
      const inputs = job && this.officeInputs.get(context.runId)?.get(job)
      let original: FieldObservation | undefined
      if (inputs) {
        for (const file of inputs) if (await refersToFileEntry(file.binding.path, filename)) { original = file; break }
      } else if (candidate.content && candidate.expectedVersion) original = known?.observed.get(candidate.expectedVersion)
      if (!candidateBytes || !original?.bytes) throw new Error('无法确定成果所依据的原稿，已保留成果和当前稿。')
      const { binding, bytes } = original
      if (candidate.expectedVersion && candidate.expectedVersion !== binding.fileVersion)
        throw new Error('候选的实际原稿与指定版本不符，未覆盖当前稿。')
      if (restricted && !selection) throw new Error('候选缺少可证明的冻结选区')
      const result = await service.acceptFileCandidate(binding, candidateBytes, candidate.content ?? { format: officeFormat(filename) },
        { assertActive: context.assertActive, expectedVersion: binding.fileVersion, observedBytes: bytes,
          actor: 'ai', operationId, historyGroup: context.runId, selection })
      return writeOutcome(result, false, false, binding)
    }
    // Workspace copies label the same disk digest that Office bindings store bare.
    const expectedVersion = input.expectedVersion?.replace(/^sha256:([a-f0-9]{64})$/, '$1')
    if (!expectedVersion && !known) throw new Error('请先使用 office.inspect 读取当前 Office 内容和可编辑位置，再执行局部修改')
    const observed = known?.observed.get(expectedVersion ?? known.latest.fileVersion)
    const current = expectedVersion || await this.capturedOfficeSession(context.runId, filename)
      ? await this.bindOfficeForRun(context.runId, service, filename) : undefined
    const binding = observed?.binding ?? (expectedVersion ? current! : known!.latest)
    const editContext = { assertActive: context.assertActive, expectedVersion, observedBytes: observed?.bytes,
      actor: 'ai' as const, operationId, historyGroup: context.runId, selection }
    let result
    if (name === 'office.deepEdit') {
      const edit = officeContentSchemas[name].parse(raw)
      const content = resolveOfficeObjectEdit(edit.content, observed)
      if (content.format === 'pptx' && card && restricted)
        bindOfficeCardEdit(card, { name, input: { ...edit, content } }, true)
      result = await service.editObject(binding, content, editContext)
    } else {
      const edit = officeContentSchemas[name].parse(raw)
      if ('field' in edit.content) {
        if (!observed) throw new Error('请先用 office.inspect 的 links 读取要关联的文稿。')
        const { fieldChange, runFieldTool } = await import('./officeFieldTools.js')
        const { request, sourceVersion } = await fieldChange(edit.content.field, this.host.files, context, binding, known?.linkSources)
        const { officeResult, conflicts, notices, range } = await runFieldTool(this.host.files, service, context, binding,
          request, { ...editContext, sourceVersion }, { observed, card, onlySelection: edit.onlySelection })
        const outcome = await writeOutcome(officeResult, edit.preview, known?.printOnRead && known.latest.fileVersion === binding.fileVersion, binding)
        return { ...outcome, data: { ...outcome.data as object, links: { conflicts, notices, ...(range && { cells: range.cells }) } } }
      }
      const content = await resolveOfficeEdit(edit.content, observed?.slides, readImage)
      if (content.format === 'pptx' && card && restricted)
        bindOfficeCardEdit(card, { name, input: { ...edit, content } }, true)
      result = await service.edit(binding, { ...content, operation: 'edit' }, editContext)
    }
    return writeOutcome(result, 'preview' in input ? input.preview : undefined,
      known?.printOnRead && known.latest.fileVersion === binding.fileVersion, binding)
  }
  async execute(context: AgentFileContext, name: AgentFileToolName, raw: unknown, operationId: string): Promise<AgentFileOutcome> {
    return this.assemblyOutcome(context, await this.executeWithinScope(context, name, raw, operationId))
  }
  private async executeWithinScope(context: AgentFileContext, name: AgentFileToolName, raw: unknown, operationId: string): Promise<AgentFileOutcome> {
    context = { ...context, operationCall: { name, input: structuredClone(raw) } }
    // The engine may have prepared the content of a new, untitled draft
    // after admitting the original call. Only disk requests retain the raw identity here.
    if (name === 'file.patch' || name === 'file.write' && !sourceDraft.safeParse(raw).success)
      this.host.tools.captureHostOperation(context.runId, operationId, context.operationCall!)
    if (!context.workspaceRoot || !path.isAbsolute(context.workspaceRoot)) throw new Error('任务缺少已冻结的工作空间位置')
    if (name === 'file.list') {
      const input = agentFileSchemas[name].parse(raw), { directory, fallback } = await this.directory(context, input.path)
      const page = input.query === undefined
        ? await this.pages.list(context.runId, directory, input.limit ?? 50, input.cursor)
        : await this.pages.search(context.runId, directory, input.query, input.limit ?? 50,
          async wanted => (await this.directory(context, wanted)).directory, input.cursor)
      return { data: { path: directory, ...page, homeMissingFallback: fallback } }
    }
    if (name === 'file.observe') return this.observeFile(context, raw)
    if (name === 'file.versions' || name === 'file.archive') {
      const { operateWorkspaceVersions } = await import('../workspaceVersions.js')
      const root = await this.host.files.registerRoot(context.workspaceRoot)
      const workspaceId = root.workspaceId
      context.assertActive?.()
      if (name === 'file.versions') {
        const input = agentFileSchemas[name].parse(raw)
        const { versions } = await operateWorkspaceVersions(this.host.files, {
          type: 'workspace-versions', workspaceId, request: { action: 'list' },
        })
        // Keep the original spelling for exact lookup. An unrelated file in
        // the same commit is not part of this request.
        return { data: { path: input.path, versions: versions.flatMap(version => {
          const file = version.files.find(item => sameLexicalPath(item.path, input.path))
          return file ? [{ commit: version.commit, name: version.name, createdAt: version.createdAt,
            path: file.path, bytes: file.bytes }] : []
        }) } }
      }
      const { commit, paths } = agentFileSchemas[name].parse(raw)
      const scope = await this.preflightMutation(context, name, raw)
      await this.requireMutationScope(context, scope.paths)
      const destination = scope.paths[0]!
      const identity = { runId: context.runId, operationId, requestDigest: documentDigest(context.operationCall!) }
      const previous = await this.host.files.lookupCreation(identity)
      if (previous) return { data: { ...previous.details, path: previous.path, operation: previous.operation,
        historical: true, currentContentVerified: false } }
      const selected = [...new Set(paths)]
      const { bytes } = await operateWorkspaceVersions(this.host.files, {
        type: 'workspace-versions', workspaceId, request: { action: 'archive', commit, paths: selected },
      })
      const targetDirectoryId = await this.entryId(root, path.dirname(destination))
      const details = { commit, paths: selected }
      context.assertActive?.()
      const operation = await this.host.files.createFile({ workspaceId, operationId, targetDirectoryId,
        name: path.basename(destination), format: 'file', bytes, exclusive: true,
        creationReceipt: { runId: context.runId, requestDigest: identity.requestDigest, details } }, context.assertActive)
        .catch(error => { throw new AgentFileOutcomeUnknown(error instanceof Error ? error.message : String(error)) })
      return { data: { ...details, operation, ...(operation.status === 'success' && { path: destination }) } }
    }
    if (name === 'file.reconcile') return this.reconcileFile(context, raw)
    if (name === 'file.read' || name === 'file.open') {
      const input = name === 'file.read' ? agentFileSchemas[name].parse(raw) : undefined
      const requested = input?.path ?? agentFileSchemas['file.open'].parse(raw).path
      // Host reopen uses an absolute binding. Relative workspace opens retain
      // the source-file contract. The ordinary Office opener is file.read(detail=object).
      if (officeFileFormat({ path: requested }) && (input || path.isAbsolute(requested))) {
        const targets = this.capturedOfficeDrafts.get(context.runId)
        const target = targets && await observedEntry(targets, await currentFileSpelling(path.resolve(context.workspaceRoot, requested)))
        const references = target?.references ?? []
        const pins = references.filter(reference => reference.pinned)
        const selected = pins.length ? pins : references
        const reference = selected.length === 1 ? selected[0] : undefined
        const object = officeReadObject(officeFormat(requested), reference)
        const result = await this.executeOffice(context, 'office.inspect', { path: requested, object, preview: false }, operationId)
        const data = result.data as { path: string; writable: boolean }
        const format = officeFormat(data.path)
        // detail=object is the ordinary wire's explicit file.open. Reading
        // a reference alone must not change the run's capabilities.
        const openedOffice = !input || input.detail === 'object'
          ? { path: data.path, format, writable: data.writable } : undefined
        return { openedOffice, data: { ...data, format, ...(reference?.focus && { focus: reference.focus }),
          ...(selected.length > 1 && { references: selected }) } }
      }
      const filename = await this.filename(context, requested)
      if (!input || isNativeProjectFilename(filename)) return this.openFile(context, filename)
      const document = input.detail === 'object' ? await this.openFile(context, filename) : undefined
      const page = await this.text.read(context, filename, input.limit, input.cursor, operationId, input.view, input.offset)
      return document ? { ...document, data: { ...document.data as object, ...page.data as object } } : page
    }
    if (name === 'file.grep') {
      const input = agentFileSchemas[name].parse(raw)
      const wanted = input.path ? path.resolve(context.workspaceRoot, input.path) : startDirectory(context).directory
      const { resolved, stat, linked } = await inspectPath(wanted)
      if (linked) throw new Error('搜索目标不能是符号链接')
      if (stat.isFile()) await this.filename(context, resolved)
      else if (stat.isDirectory()) await this.directory(context, resolved)
      else throw new Error('搜索目标不是文件或目录')
      return { data: { path: resolved, query: input.query, ...await this.grepPages.search({ runId: context.runId, root: resolved, view: input.view,
        kind: stat.isFile() ? 'file' : 'directory', query: input.query, limit: input.limit ?? 50, cursor: input.cursor,
        verifyDirectory: async directory => (await this.directory(context, directory)).directory,
        readFile: async (filename, view) => this.text.searchable(await this.filename(context, filename), context, view) }) } }
    }
    if (name === 'file.write') {
      const input = agentFileSchemas[name].parse(raw)
      const scope = await this.preflightMutation(context, name, input)
      await this.requireMutationScope(context, scope.paths)
      const filename = scope.paths[0]
      if (input.mode === 'create' && input.from) {
        if (filename ? !/\.html?$/i.test(filename) : input.kind !== 'html') throw new Error('from 仅用于新建网页副本。')
        // The built-in caller already merges the submitted snapshot into the named copy or draft.
        if (!(filename ? context.htmlCopy : context.draftResources))
          context = await this.prepareHtmlCopy(context, input.from, input.content)
      }
      if (!filename) {
        if (input.mode === 'create' && input.kind === 'glx-v2') {
          context.assertActive?.()
          const snapshot = await this.host.createGlx(context.glxDraft?.model ?? createGlxModel({ title: '未命名' }))
          const { documentId, binding, dirty, epoch, revision } = snapshot
          try { context.assertActive?.() } catch (error) {
            await this.host.operate({ type: 'close', documentId, discardDirty: true, expected: { epoch, revision } })
            throw error
          }
          const name = binding.kind === 'untitled' ? binding.suggestedName : path.basename(binding.path)
          return { data: { documentId, name, saved: false, dirty, status: 'created', ...this.glxInfo(snapshot) },
            opened: { documentId, name, kind: snapshot.model.kind, writable: true } }
        }
        const draft = sourceDraft.parse(input)
        return this.createDraft(context, context.htmlCopy ? { ...draft, content: context.htmlCopy.source } : draft, operationId)
      }
      if (input.mode === 'create' && officeFileFormat(input)) {
        const directory = path.dirname(filename), format = officeFormat(filename)
        if (scope.prepareParent) await scopedArtifactParent(context.workspaceRoot, directory, () => context.assertActive?.())
        const root = await this.host.files.registerRoot(directory)
        // Same blank package and exclusive writer as createBlankOfficeFile, without the desktop save dialog.
        const { observedBytes, ...saved } = await (await this.officeService()).create({
          workspaceId: root.workspaceId, targetDirectoryId: root.rootEntryId, name: path.basename(filename), operationId, exclusive: true,
        }, blankOfficeContent(format), { actor: 'ai', assertActive: context.assertActive, signal: context.signal })
        if (!context.signal?.aborted) this.rememberOfficeBinding(context.runId, saved.binding, observedBytes, saved.inspection, { createdHere: true })
        const openedOffice = { path: saved.binding.path, format, writable: await this.mayWrite(context, saved.binding.path) }
        return { openedOffice, data: { ...saved, ...openedOffice, saved: true } }
      }
      if (input.mode === 'create' && isNativeProjectFilename(filename))
        return this.createBlankFile(context, { name: path.basename(filename), path: path.dirname(filename),
          kind: 'glx-v2', prepareParent: scope.prepareParent }, operationId)
      if (input.mode === 'create' && context.draftResources) {
        const directory = path.dirname(filename)
        let resources = context.draftResources
        if (!input.from && context.htmlCopyFrom) {
          // Independent pages keep their own local files. Fill only missing
          // references shared with the page submitted at the start of this turn.
          const shared = sourceResourceFiles(resources)
          const closure = await captureHtmlClosure({ html: input.content, portableData: true, extractResources: analyzeHtmlResources,
            readRelative: async relative => {
              if (!shared.has(relative)) return
              if (!scope.prepareParent) {
                const local = await resourcePath(directory, relative, { rejectSymlinks: true })
                if (!await fs.lstat(local).then(() => false, error => error.code === 'ENOENT')) return
              }
              return shared.get(relative)
            } })
          resources = { assets: Object.fromEntries(closure.siblingFiles), components: {} }
        }
        await this.requireMutationScope(context, Object.keys(resources.assets).map(name => path.resolve(directory, name)))
        context = { ...context, draftResources: resources }
      }
      const result = await this.text.write(context, filename, input.content, input.mode,
        input.mode === 'replace' ? input.expectedVersion : undefined, operationId, scope.prepareParent)
      if (input.mode === 'create' && input.name && (result.data as { saved?: boolean }).saved)
        return this.openCreatedFile(context, filename, { ...result.data as object, homeMissingFallback: false })
      return result
    }
    if (name === 'file.patch') {
      const input = agentFileSchemas[name].parse(raw)
      const scope = await this.preflightMutation(context, name, input)
      await this.requireMutationScope(context, scope.paths)
      return this.text.patch(context, scope.paths[0]!, input, operationId)
    }
    if (name === 'file.mkdir' || name === 'file.copy' || name === 'file.move' || name === 'file.rename' || name === 'file.trash') {
      const scope = await this.preflightMutation(context, name, raw)
      const sourceCount = name === 'file.copy' ? agentFileSchemas[name].parse(raw).sources.length : 0
      const destructiveSources = name === 'file.rename' ? 1 : name === 'file.trash' ? scope.paths.length
        : name === 'file.move' ? agentFileSchemas[name].parse(raw).sources.length : 0
      await this.requireMutationScope(context, scope.paths, sourceCount, destructiveSources)
      if (scope.prepareParent)
        await scopedArtifactParent(context.workspaceRoot, path.dirname(scope.paths[sourceCount]!), () => context.assertActive?.())
      return this.organize(context, name, raw, operationId, scope.paths, sourceCount)
    }
    const draft = sourceDraft.safeParse(raw)
    if (draft.success) return this.createDraft(context, draft.data, operationId)
    return this.createBlankFile(context, raw, operationId)
  }
  private async createDraft(context: AgentFileContext, draft: ReturnType<typeof sourceDraft.parse>, operationId: string): Promise<AgentFileOutcome> {
    if (context.permission === 'read-only') throw new Error('只读任务不能创建草稿')
    const snapshot = await this.host.createSourceDraft(draft.kind, draft.content,
      context.draftResources ?? { assets: {}, components: {} }, context.runId, operationId, () => context.assertActive?.())
    const { documentId, model, binding } = snapshot
    const documentResult = this.host.registry.get(documentId).lookupOperation(operationId)!
    const name = binding.kind === 'untitled' ? binding.suggestedName : path.basename(binding.path)
    return { data: { documentId, name, operationId, saved: false, dirty: true, status: documentResult.status, documentResult },
      opened: { documentId, kind: model.kind, name, writable: true } }
  }
  private async createBlankFile(context: AgentFileContext, raw: unknown, operationId: string): Promise<AgentFileOutcome> {
    const input = creationInput(raw)
    const kind = createKind(input.name, input.kind)
    let bytes: Uint8Array
    if (kind === 'glx-v2') {
      bytes = context.glxDraft ? await createGlxBytes(context.glxDraft.model) : await createBlankGlxBytes(nativeProjectStem(input.name))
    } else bytes = Buffer.from('', 'utf8')
    return this.createPreparedFile(context, input, kind, bytes, operationId)
  }
  /** The PPTX converter supplies a complete GLX v2 file. The owner retains exclusive publication. */
  async createPreparedCourse(context: AgentFileContext, input: { path?: string; name: string; bytes: Uint8Array }, operationId: string,
    receipt?: { requestDigest: string; issues: readonly { page?: number; type: string; message: string }[] }): Promise<AgentFileOutcome> {
    if (receipt) {
      const previous = await this.lookupPreparedCourse(context.runId, operationId, receipt.requestDigest)
      if (previous) return previous
    }
    return this.createPreparedFile(context, { path: input.path, name: input.name, kind: 'glx-v2' }, 'glx-v2', input.bytes, operationId, receipt)
  }
  async lookupPreparedCourse(runId: string, operationId: string, requestDigest: string): Promise<AgentFileOutcome | null> {
    const receipt = await this.host.files.lookupCreation({ runId, operationId, requestDigest })
    return receipt ? { data: { ...receipt.details, status: 'saved', path: receipt.path, operation: receipt.operation,
      historical: true, currentContentVerified: false } } : null
  }
  private async createPreparedFile(context: AgentFileContext, input: ReturnType<typeof creationInput>,
    kind: CreationKind, bytes: Uint8Array, operationId: string,
    creation?: { requestDigest: string; issues: readonly { page?: number; type: string; message: string }[] }): Promise<AgentFileOutcome> {
    if (context.permission === 'read-only') throw new Error('只读任务不能创建文件')
    input = creationInput(input)
    const preflight = await this.preflightCreate(context, input)
    if (input.prepareParent && input.path)
      await scopedArtifactParent(context.workspaceRoot, preflight.directory, () => context.assertActive?.())
    const { directory, fallback } = await this.directory(context, input.path, true)
    if (directory !== preflight.directory) throw new Error('目标文件夹已改变，请重新确认')
    if (preflight.outside && context.permission !== 'full' && context.approvedOutsideDirectory !== directory
      && !(context.approvedOutsidePaths ?? []).some(approved => isInsideRoot(approved, path.join(directory, input.name))))
      throw new Error('工作空间外新建文件需要明确批准')
    const target = path.join(directory, input.name)
    // Preserve the existing exact-directory approval for this creation only,
    // then use the same final write boundary as patch/write/office operations.
    await this.requireMutationScope(context.approvedOutsideDirectory === directory
      ? { ...context, approvedOutsidePaths: [...(context.approvedOutsidePaths ?? []), target] } : context, [target])
    const root = await this.host.files.registerRoot(directory)
    context.assertActive?.()
    const receipt = await this.host.files.createFile({ operationId, workspaceId: root.workspaceId, targetDirectoryId: root.rootEntryId, exclusive: true,
      name: input.name, format: kind === 'glx-v2' ? 'glx-v2' : kind === 'markdown' && /\.md$/i.test(input.name) ? 'markdown' : 'file', bytes,
      ...(creation ? { creationReceipt: { runId: context.runId, requestDigest: creation.requestDigest,
        details: { issues: creation.issues, homeMissingFallback: fallback } } } : {}) }, context.assertActive)
      .catch(error => { throw new AgentFileOutcomeUnknown(error instanceof Error ? error.message : String(error)) })
    const created = receipt.items.find(item => item.status === 'success' && item.targetPath)
    if (!created?.targetPath) return { data: { operation: receipt, homeMissingFallback: fallback } }
    // A cold replay carries no live entry handle and must not reopen a later version of the file.
    if (creation && !created.entryId) return (await this.lookupPreparedCourse(context.runId, operationId, creation.requestDigest))!
    return this.openCreatedFile(context, created.targetPath, { operation: receipt, path: created.targetPath, saved: true, homeMissingFallback: fallback,
      ...(kind === 'glx-v2' && context.glxDraft && { operations: context.glxDraft.operations, operationId: operationId + ':assemble',
        ...(context.glxDraft.sourceDiagnostics && { sourceDiagnostics: context.glxDraft.sourceDiagnostics }) }) })
  }
  private async openCreatedFile(context: AgentFileContext, filename: string, data: object): Promise<AgentFileOutcome> {
    const snapshot = await this.host.open(filename).catch(() => null)
    if (!snapshot) return { data: { ...data, openError: '文件已创建，但暂时无法打开，请检查目录后重试' } }
    const link = context.glxDraft?.liveWorkbook
    if (link) {
      // The file is already created. Report a link problem on that receipt,
      // preserving the embedded workbook instead of replaying file creation.
      try {
        context.assertActive?.()
        const sessionId = await linkAuthorizedGlxSource(this.host.registry.get(snapshot.documentId), link.path, link.filename)
        data = { ...data, linkedWorkbook: { sessionId, path: link.path, version: 'saved' } }
      } catch (error) {
        const message = error instanceof Error ? error.message : '暂时无法关联原表'
        data = { ...data, sourceDiagnostics: [...context.glxDraft?.sourceDiagnostics ?? [],
          '已保留内嵌表，尚未跟随保存。请从原件关联已有表格。' + message] }
      }
    }
    return { data: { ...data, documentId: snapshot.documentId, ...this.glxInfo(snapshot) },
      opened: await this.openedFile(context, filename, snapshot) }
  }
  private async rootFor(context: AgentFileContext, paths: string[]) {
    const workspace = await fs.realpath(context.workspaceRoot)
    if (paths.every(value => isInsideRoot(workspace, value))) return this.host.files.registerRoot(workspace)
    if (context.assemblyRoot && paths.every(value => isInsideRoot(context.assemblyRoot!, value)))
      return this.host.files.registerRoot(context.assemblyRoot)
    const drive = path.parse(paths[0]!).root
    if (!paths.every(value => path.parse(value).root.toLowerCase() === drive.toLowerCase()))
      throw new Error('当前文件整理不支持跨磁盘复制或移动；请分别选择同一磁盘的目标')
    return this.host.files.registerRoot(drive)
  }
  private async entryId(root: { workspaceId: string; rootEntryId: string; resolvedPath: string }, target: string): Promise<string> {
    const relative = path.relative(root.resolvedPath, target)
    if (relative === '') return root.rootEntryId
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error('文件项不属于当前授权根')
    let current = root.rootEntryId
    for (const segment of relative.split(path.sep)) {
      let cursor: string | undefined, found: string | undefined
      do {
        const page = await this.host.files.listChildren({ workspaceId: root.workspaceId, directoryEntryId: current, cursor, limit: 200 })
        const matching = page.entries.find(item => item.status === 'accessible' && (process.platform === 'win32'
          ? item.name.toLowerCase() === segment.toLowerCase() : item.name === segment))
        found = matching?.status === 'accessible' ? matching.entryId : undefined
        cursor = page.nextCursor
      } while (!found && cursor)
      if (!found) throw new Error(`文件项已改变或不可访问：${target}`)
      current = found
    }
    return current
  }
  private async organize(context: AgentFileContext, name: 'file.mkdir' | 'file.copy' | 'file.move' | 'file.rename' | 'file.trash',
    raw: unknown, operationId: string, scoped: string[], copySources: number): Promise<AgentFileOutcome> {
    // Installed examples may live on a different volume. Keep both handles
    // inside their own roots after the ordinary read and write checks above.
    const library = copySources && scoped.slice(copySources).every(target => isInsideRoot(context.workspaceRoot, target))
      ? this.hostReadOnlyRoots.find(root => scoped.slice(0, copySources).every(source => source !== root && isInsideRoot(root, source)))
      : undefined
    const root = library ? await this.host.files.registerRoot(library) : await this.rootFor(context, scoped)
    if (name === 'file.mkdir') {
      const input = agentFileSchemas[name].parse(raw), target = scoped[0]!
      const parent = await this.entryId(root, path.dirname(target))
      context.assertActive?.()
      return { data: { operation: await this.host.files.mkdir({ operationId, workspaceId: root.workspaceId,
        targetDirectoryId: parent, name: input.name }, context.assertActive) } }
    }
    if (name === 'file.rename') {
      const input = agentFileSchemas[name].parse(raw), source = await this.entryId(root, scoped[0]!)
      context.assertActive?.()
      return { data: { operation: await this.host.files.rename({ operationId, workspaceId: root.workspaceId,
        sourceEntryId: source, name: input.name }, context.assertActive) } }
    }
    const sources = name === 'file.trash' ? scoped : scoped.slice(0, agentFileSchemas[name].parse(raw).sources.length)
    const targetRoot = library ? await this.host.files.registerRoot(context.workspaceRoot) : root
    const destination = name === 'file.trash' ? undefined : await this.entryId(targetRoot, path.dirname(scoped[sources.length]!))
    const copy = name === 'file.copy' ? agentFileSchemas[name].parse(raw) : undefined
    const sourceVersion = copy?.sourceVersion ?? (context.htmlCopyFrom || copy?.flushFirst ? 'current' : 'disk')
    const items: Array<{ status: 'success' | 'partial' | 'failed' | 'cancelled'; sourcePath?: string; targetPath?: string;
      affectedPaths: string[]; copied?: 'disk-version' | 'current-draft'; error?: { code: string; message: string } }> = []
    const entries: string[] = []
    const resourcePolicy = name === 'file.move' ? agentFileSchemas[name].parse(raw).resourcePolicy
      : copy?.resourcePolicy ?? (context.htmlCopyFrom ? 'copy' : undefined)
    for (const source of sources) {
      try {
        entries.push(await this.entryId(root, source))
      } catch (error) {
        items.push({ status: 'failed', sourcePath: source, affectedPaths: [source],
          error: { code: 'file-operation-failed', message: error instanceof Error ? error.message : String(error) } })
      }
    }
    if (entries.length) {
      context.assertActive?.()
      const receipt = name === 'file.trash'
        ? await this.host.files.trash({ operationId, workspaceId: root.workspaceId, entryIds: entries }, context.assertActive)
        : name === 'file.copy'
          ? await this.host.files.copy({ operationId, workspaceId: root.workspaceId, sourceEntryIds: entries,
            ...(library ? { targetWorkspaceId: targetRoot.workspaceId } : {}), targetDirectoryId: destination!, name: copy?.name, sourceVersion, resourcePolicy }, context.assertActive)
          : await this.host.files.move({ operationId, workspaceId: root.workspaceId, sourceEntryIds: entries, targetDirectoryId: destination!, resourcePolicy }, context.assertActive)
      const bindings = name === 'file.copy' && sourceVersion === 'disk' ? this.host.registry.listIdentities() : []
      items.push(...receipt.items.map(item => ({ ...item,
        ...(item.status === 'success' && bindings.some(snapshot => snapshot.binding.kind === 'file'
          && sameWorkspacePath(snapshot.binding.path, item.sourcePath) && snapshot.dirty) ? { copied: 'disk-version' as const } : {}) })))
    }
    const status = items.every(item => item.status === 'success') ? 'success'
      : items.some(item => item.status === 'success' || item.status === 'partial') ? 'partial' : 'failed'
    const anyDiskVersion = items.some(item => item.copied === 'disk-version')
    const anyCurrentDraft = items.some(item => item.copied === 'current-draft')
    return { data: { operation: { operationId, status, items, affectedPaths: [...new Set(items.flatMap(item => item.affectedPaths))] },
      ...(name === 'file.copy' && (anyCurrentDraft || anyDiskVersion) ? { copied: anyCurrentDraft ? 'current-draft' as const : 'disk-version' as const } : {}) } }
  }
}
