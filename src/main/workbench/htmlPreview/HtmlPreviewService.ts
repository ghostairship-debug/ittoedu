import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { documentOperationDigest } from '../../../core/documents/documentDigest'
import { csvModule } from '../../../core/delivery/esbuildRuntime'
import type { HtmlSourceEditOutcome } from '../../../shared/html/sourceEditCommands'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { escapeHtmlAttribute } from '../../../shared/html/htmlSourceEscaping'
import { observeInlineText, observedTextSetup } from '../../../shared/html/observedText'
import { canvasRowObserver, observeCanvasRows } from '../../../shared/html/v2/glxCanvasRows'
import { refreshHtmlAuthoringConsumer } from '../../../shared/html/htmlAuthoringRecords'
import { isRawTextModule } from '../../../core/htmlImport/extractHtmlResources'
import { packageHtmlModules } from '../htmlImport/packagedModules'
import { htmlSaveAnalysis } from '../htmlImport/htmlSaveAnalysis'
import { LocalDevelopment, readViteDevScript, type ConfirmDevelopment } from './localDevelopment'
import type { ProjectSource } from '../viteProjectCopy'
import { developmentEntry, developmentResource, refreshDevelopmentStyles } from './developmentPreview'
import { locateJsxText, type ViteJsxMaps } from './viteJsxText'
import { decorateHtmlFrameAuthoring, type HtmlFrameSources } from '../../../shared/html/htmlFrameAuthoring'
import { mkdirSync, promises as fs, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { DocumentBinding, DocumentSnapshot } from '../../../shared/workbench/document'
import { normalizeWorkspacePath } from '../../../shared/workspaceIdentity'
import { htmlPreviewBindingVersion } from '../../../shared/workbench/htmlPreview'
import type {
  HtmlPreviewEditOutcome, HtmlPreviewHost, HtmlPreviewLease, HtmlPreviewRequest,
  HtmlPreviewResolvedTarget,
} from '../../../shared/workbench/htmlPreview'
import { mainPreviewNetworkPolicy, type PreviewNetworkDocumentOwner, type PreviewNetworkPolicy } from '../../previewNetworkPolicy'
import { registerHtmlPreviewFrameEntry } from '../../security'
import { HTML_PREVIEW_AGENT_PATH, htmlPreviewFileUrl, htmlPreviewOrigin, isContainedPath, parseHtmlPreviewProtocolUrl, siteRootTarget } from './htmlPreviewProtocol'
import { htmlPreviewResponse } from './htmlPreviewResponse'
import { sourceDocumentFormat } from '../documentSourceResources'
import type { HtmlResourceSource } from '../../../core/htmlImport/types'
import { projectCompiledHtmlPreviewAssets, type CompiledHtmlPreviewAsset } from './compiledHtmlPreviewAssets'
import { previewPageProjection } from './previewPageProjection'
import {
  createDraftHtmlPreviewResources, createHtmlPreviewResourceCollector, htmlPreviewContentType, normalizeCssPreviewMediaReferences,
  normalizeHtmlPreviewMediaReferences, resolveHtmlPreviewResource,
} from './htmlPreviewResources'

type OpenRequest = Extract<HtmlPreviewRequest, { type: 'html-preview.open' }>
type ReleaseRequest = Extract<HtmlPreviewRequest, { type: 'html-preview.release' }>
type ResolveRequest = Extract<HtmlPreviewRequest, { type: 'html-preview.resolve-target' }>
type EditRequest = Extract<HtmlPreviewRequest, { type: 'html-preview.edit' }>
type SourceEditRequest = Extract<HtmlPreviewRequest, { type: 'html-preview.edit-source' }>

export interface HtmlPreviewMainFrame {
  webContentsId: number
  processId: number
  frameToken: string
}

export interface HtmlPreviewEditContext {
  lease: HtmlPreviewLease
  tabId: string
  /** All three paths are empty for untitled documents. They have no disk root. */
  rootRealPath: string
  entryRealPath: string
  bindingPath: string
  snapshot: DocumentSnapshot
  /** Source bytes actually served by this lease; never a child-supplied filesystem path. */
  frameSources?: HtmlFrameSources
  readOpenedSource?: HtmlPreviewServiceOptions['readOpenedSource']
  /** Use the same preview lease for selected media as for playback. */
  readMedia?(source: string, kind: 'image' | 'video'): Promise<string | undefined>
  jsxMaps?: ViteJsxMaps
}

export interface HtmlPreviewDiagnostic { level: 'error' | 'warning'; message: string; source: string; line: number; sourceLine?: number }

/** The preview inserts scripts at multiple positions. Match an unchanged,
 * unique group of whole lines around the error instead of subtracting a delta. */
export function previewSourceLine({ source, body }: { source: string; body: string }, line: number) {
  if (!Number.isSafeInteger(line) || line < 2) return
  const lines = body.split(/\r\n?|\n/, line + 1)
  if (lines.length <= line || !lines[line - 1]?.trim()) return
  const context = '\n' + lines.slice(-3).join('\n') + '\n'
  const unique = (html: string) => {
    const normalized = '\n' + html.replace(/\r\n?/g, '\n') + '\n'
    const start = normalized.indexOf(context)
    if (start < 0 || normalized.indexOf(context, start + 1) >= 0) return
    return normalized.slice(0, start).split('\n').length + 1
  }
  if (unique(body) === line) return unique(source)
}

/** Main-only identity for a live HTML action session. It never grants document writes. */
export interface HtmlPreviewAutomationContext {
  lease: HtmlPreviewLease
  tabId: string
  webContentsId: number
  bindingPath: string
  source?: 'isolated'
  /** A dedicated task window starts recording before the page's first script. */
  loadDiagnostics?: HtmlPreviewDiagnostic[]
  sourceLine?(error: HtmlPreviewDiagnostic): number | undefined
  /** Current entry draft for main-process source mapping, never sent to the page. */
  inspectionSource?(): { source: string; dirty: boolean } | undefined
  resourcesChanged?(): boolean
}

export class HtmlPreviewUnavailableError extends Error {
  constructor(readonly reason: 'missing' | 'ambiguous') {
    super(reason === 'ambiguous' ? '同一 HTML 文档有多个预览，请指定当前标签页' : '没有当前版本的 HTML 预览，请打开并观察该文档')
  }
}

/** B4 supplies the canonical locator/transaction implementation at composition time. */
export interface HtmlPreviewEditPort {
  resolveTarget(request: ResolveRequest, context: HtmlPreviewEditContext): Promise<{ revision: number; targets: HtmlPreviewResolvedTarget[] }>
  edit(request: EditRequest, context: HtmlPreviewEditContext): Promise<HtmlPreviewEditOutcome>
  editSource(request: SourceEditRequest, context: HtmlPreviewEditContext): Promise<HtmlSourceEditOutcome>
  /** Drop ephemeral source locators and handles when their real realm exits. */
  releaseLease?(leaseId: string, loadId: string): void
}

export interface HtmlPreviewServiceOptions {
  /** Desktop profile only. Isolated task previews never bind a user's draft. */
  draftOriginsDirectory?: string
  confirmDevelopment?: ConfirmDevelopment
  captureProjectSources?(root: string): Promise<ProjectSource[]>
  readDocument(documentId: string): Promise<DocumentSnapshot>
  readOpenedSource?(filename: string): Promise<DocumentSnapshot | undefined>
  readDocumentIdentity?(documentId: string): Promise<Pick<DocumentSnapshot, 'documentId' | 'epoch' | 'revision' | 'binding'> & { kind: DocumentSnapshot['model']['kind'] }>
  readCapturedHtmlPreviewSources?(documentId: string, source: string, rootRealPath: string): Promise<{
    sources: HtmlResourceSource[]; dependencies: ReadonlyMap<string, string>; csvImports?: readonly string[]
  } | undefined>
  networkOwner(): PreviewNetworkDocumentOwner | null
  currentMainFrame(): HtmlPreviewMainFrame | null
  networkPolicy?: PreviewNetworkPolicy
  registerFrameEntry?: typeof registerHtmlPreviewFrameEntry
  /** Exact application-bundled B4 agent file, never a renderer-controlled path. */
  agentBundlePath?: string
  editPort?: HtmlPreviewEditPort
}

interface ActiveLease {
  styles?: Set<string>
  development?: LocalDevelopment
  developmentModels?: Map<string, string>
  jsxMaps?: ViteJsxMaps
  public: HtmlPreviewLease
  storageKey: string
  token: string
  tabId: string
  webContentsId: number
  owner: PreviewNetworkDocumentOwner
  rootRealPath: string
  entryRealPath: string
  binding: DocumentBinding
  entryName: string
  resourceSources: HtmlResourceSource[]
  collectResources(source: string, snapshot: DocumentSnapshot): Promise<HtmlResourceSource[]>
  csvImports(): readonly string[] | undefined
  readDraftResource?(snapshot: DocumentSnapshot, relativePath: string): Uint8Array | undefined
  missingDraftResource?: boolean
  openedSources?: ReadonlyMap<string, Uint8Array>
  loadedFiles: Set<string>
  resourcesChanged?: boolean
  frameSources: HtmlFrameSources
  snapshot: DocumentSnapshot
  snapshotRead?: { identity: string; promise: Promise<DocumentSnapshot> }
  embeddedAssets: ReadonlyMap<string, CompiledHtmlPreviewAsset>
  entryProjection?: { source: string; resourceUrls: readonly string[]; body: string; csvImports?: readonly string[];
    assets: ReadonlyMap<string, CompiledHtmlPreviewAsset> }
  unregisterFrame: () => void
}

function sameOwner(a: PreviewNetworkDocumentOwner, b: PreviewNetworkDocumentOwner | null): boolean {
  return b !== null && a.processId === b.processId && a.frameToken === b.frameToken && a.documentToken === b.documentToken
}

function sameBinding(a: DocumentBinding, b: DocumentBinding): boolean {
  return a.kind === 'file'
    ? b.kind === 'file' && a.path === b.path && a.bindingVersion === b.bindingVersion
    : b.kind === 'untitled' && a.suggestedName === b.suggestedName
}

function ownerMatchesFrame(owner: PreviewNetworkDocumentOwner | null, frame: HtmlPreviewMainFrame | null): owner is PreviewNetworkDocumentOwner {
  return owner !== null && frame !== null && Number.isSafeInteger(frame.webContentsId)
    && frame.processId === owner.processId && frame.frameToken === owner.frameToken
}

function notFound(method: string): Response { return htmlPreviewResponse('Not found', { status: 404, method }) }

// Chromium owns the records. Source revisions and file versions are not
// part of the site's identity.
function storageKeyFor({ binding, documentId, epoch }: Pick<DocumentSnapshot, 'documentId' | 'epoch' | 'binding'>) {
  const owner = binding.kind === 'file' ? normalizeWorkspacePath(binding.path) : [documentId, epoch]
  return createHash('sha256').update(JSON.stringify(['html-preview', owner])).digest('hex')
}

async function previewStorageKey(snapshot: DocumentSnapshot, directory?: string) {
  const key = storageKeyFor(snapshot)
  if (!directory || snapshot.binding.kind !== 'file') return key
  try {
    const saved = await fs.readFile(path.join(directory, key), 'utf8')
    if (/^[a-f0-9]{64}$/.test(saved)) return saved
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('无法读取网页预览记录的关联', error)
  }
  return key
}

// Save-and-close can release the tab immediately after the binding event.
// Finish this one local 64-byte association before returning from that event.
function bindDraftOrigin(directory: string, fileKey: string, draftKey: string) {
  const alias = path.join(directory, fileKey)
  const temporary = alias + '.' + randomUUID()
  try {
    mkdirSync(directory, { recursive: true })
    writeFileSync(temporary, draftKey)
    renameSync(temporary, alias)
  } catch (error) {
    try { unlinkSync(temporary) } catch { /* Ignore cleanup failure */ }
    console.warn('无法关联首次保存的网页预览记录', error)
  }
}

// Electron's protocol handler does not retain Request.destination. An import
// map allows a module and fetch() to use the same file without changing the
// author's source, raw CSV response or a project's own development loader.
function projectDataImports(html: string, lease: ActiveLease, files?: readonly string[]) {
  if (!files?.length) return html
  const imports = Object.fromEntries(files.flatMap((name, index) => {
    const file = name.split(/[?#]/, 1)[0]!
    const url = htmlPreviewFileUrl(lease.token, file)
    const requested = new URL(url + name.slice(file.length))
    // A root-relative script resolves even its relative imports at the site
    // root. Both URL spellings refer to the same version of the same table.
    const site = new URL(requested)
    site.pathname = site.pathname.slice(`/${lease.token}/file`.length)
    const module = url + (isRawTextModule(name) ? '?textModule=' : '?csv=') + lease.token + '&id=' + index
    return [[requested.href, module], [site.href, module]]
  }))
  const map = '<script type="importmap">' + JSON.stringify({ imports }).replaceAll('<', '\\u003c') + '</script>'
  // A locally edited frame lives in srcdoc and never requests a separate
  // document. Each such document needs its own map before its first script.
  function project(source: string): string {
    let result = '', cursor = 0, inserted = false
    for (const token of scanHtmlSource(source).tokens) {
      if (token.kind !== 'start-tag') continue
      if (!inserted && token.name === 'script' &&
        !token.attributes?.some(a => a.name === 'type' && a.decodedValue?.trim().toLowerCase() === 'importmap')) {
        result += source.slice(cursor, token.span.start) + map
        cursor = token.span.start
        inserted = true
      }
      if (token.name !== 'iframe') continue
      const frame = token.attributes?.find(a => a.name === 'srcdoc')
      if (!frame?.valueSpan || !frame.decodedValue) continue
      const child = project(frame.decodedValue)
      if (child === frame.decodedValue) continue
      result += source.slice(cursor, frame.valueSpan.start) + escapeHtmlAttribute(child, frame.quote)
      cursor = frame.valueSpan.end
    }
    return result + source.slice(cursor)
  }
  return project(html)
}

export function injectEarlyPreviewAgent(source: string, script: string, observe: boolean): string {
  // Author scripts must retain the same ordinals as in the document. Install
  // the preview-only frame bridge and writer lookup after instrumenting them.
  const author = refreshHtmlAuthoringConsumer(source, undefined, { editing: true })
  // The writer instrumentation wraps assignments such as title.textContent,
  // obscuring the program's original page table and guard.
  const pages = previewPageProjection(author)
  const instrument = observe && !pages.native
  const canvas = instrument && pages.html.includes('getContext')
    ? observeCanvasRows('index.html', { 'index.html': pages.html })?.['index.html'] : undefined
  const program = typeof canvas === 'string' ? canvas : pages.html
  const observed = instrument ? observeInlineText(program) : program
  const page = decorateHtmlFrameAuthoring(observed)
  const setup = (canvas ? `<script>globalThis.__glxCanvas=((__name)=>(${canvasRowObserver.toString()})())(fn=>fn)</script>` : '')
    + (observed === program ? '' : `<script>${observedTextSetup}</script>`)
  // Run before authored scripts so the agent can distinguish static DOM nodes
  // from nodes later created or replaced by page code. Doctype must stay first.
  let offset = page.charCodeAt(0) === 0xfeff ? 1 : 0
  const { tokens } = scanHtmlSource(page)
  for (const token of tokens) {
    if (token.span.end <= offset) continue
    if (token.kind === 'text' && /^\s*$/.test(page.slice(token.span.start, token.span.end))) {
      offset = token.span.end
      continue
    }
    if (token.kind === 'comment') { offset = token.span.end; continue }
    if (token.kind === 'doctype') offset = token.span.end
    break
  }
  return `${page.slice(0, offset)}${script}${setup}${pages.setup}${page.slice(offset)}`
}

export class HtmlPreviewService implements HtmlPreviewHost {
  private readonly leases = new Map<string, ActiveLease>()
  private readonly byOrigin = new Map<string, ActiveLease>()
  private readonly policy: PreviewNetworkPolicy
  private readonly registerFrame: typeof registerHtmlPreviewFrameEntry
  private editPort: HtmlPreviewEditPort | null
  private readonly editReceipts = new Map<string, { digest: string; leaseId: string } & (
    | { kind: 'light'; promise: Promise<HtmlPreviewEditOutcome> }
    | { kind: 'source'; promise: Promise<HtmlSourceEditOutcome> }
  )>()
  private disposed = false

  constructor(private readonly options: HtmlPreviewServiceOptions) {
    this.policy = options.networkPolicy ?? mainPreviewNetworkPolicy
    this.registerFrame = options.registerFrameEntry ?? registerHtmlPreviewFrameEntry
    this.editPort = options.editPort ?? null
  }

  setEditPort(port: HtmlPreviewEditPort | null): void {
    if (port !== this.editPort) for (const lease of this.leases.values())
      this.editPort?.releaseLease?.(lease.public.leaseId, lease.public.loadId)
    this.editPort = port
  }

  private currentOwner(): { owner: PreviewNetworkDocumentOwner; frame: HtmlPreviewMainFrame } | null {
    const owner = this.options.networkOwner()
    const frame = this.options.currentMainFrame()
    return ownerMatchesFrame(owner, frame) ? { owner, frame: frame! } : null
  }

  private async snapshotFor(lease: ActiveLease): Promise<DocumentSnapshot | null> {
    const current = this.currentOwner()
    if (!current || current.frame.webContentsId !== lease.webContentsId || !sameOwner(lease.owner, current.owner)) return null
    let reading: ActiveLease['snapshotRead']
    try {
      const identity = await this.options.readDocumentIdentity?.(lease.public.documentId)
      const cached = lease.snapshot
      let snapshot: DocumentSnapshot
      if (identity && identity.documentId === cached.documentId && identity.epoch === cached.epoch
        && identity.revision === cached.revision && identity.kind === cached.model.kind
        && sameBinding(identity.binding, cached.binding)
        && (identity.binding.kind === 'untitled' || (cached.binding.kind === 'file' && identity.binding.version === cached.binding.version))) snapshot = cached
      else if (identity) {
        const key = JSON.stringify([identity.documentId, identity.epoch, identity.revision, identity.kind,
          identity.binding.kind, ...(identity.binding.kind === 'file'
            ? [identity.binding.path, identity.binding.bindingVersion, identity.binding.version] : [identity.binding.suggestedName])])
        reading = lease.snapshotRead
        if (!reading || reading.identity !== key) {
          reading = { identity: key, promise: Promise.resolve().then(() => this.options.readDocument(lease.public.documentId)) }
          lease.snapshotRead = reading
        }
        snapshot = await reading.promise
      } else snapshot = await this.options.readDocument(lease.public.documentId)
      if (snapshot.documentId !== lease.public.documentId || snapshot.epoch !== lease.public.epoch
        || snapshot.model.kind !== 'text' || !sameBinding(snapshot.binding, lease.binding)) return null
      if (snapshot.binding.kind === 'file') {
        const root = await fs.realpath(path.dirname(snapshot.binding.path))
        const entry = await fs.realpath(snapshot.binding.path)
        if (root !== lease.rootRealPath || entry !== lease.entryRealPath) return null
        if (!(await fs.stat(entry)).isFile()) return null
      }
      if (this.leases.get(lease.public.leaseId) !== lease || !sameOwner(lease.owner, this.options.networkOwner())) return null
      if (snapshot !== cached && (!reading || lease.snapshotRead === reading) && snapshot.revision >= lease.snapshot.revision) lease.snapshot = snapshot
      return snapshot
    } catch { return null }
    finally {
      // Keep the shared read through path/owner validation too: the full clone
      // can finish before concurrent protocol requests reach these async checks.
      if (reading && lease.snapshotRead === reading) delete lease.snapshotRead
    }
  }

  private removeLease(lease: ActiveLease): void {
    if (this.leases.get(lease.public.leaseId) !== lease) return
    void lease.development?.stop().catch(error => console.warn('关闭网页时未能停止项目服务', error))
    this.leases.delete(lease.public.leaseId)
    if (this.byOrigin.get(lease.storageKey) === lease) this.byOrigin.delete(lease.storageKey)
    this.editPort?.releaseLease?.(lease.public.leaseId, lease.public.loadId)
    delete lease.entryProjection
    lease.embeddedAssets = new Map()
    lease.frameSources = {}
    for (const [operationId, receipt] of this.editReceipts) {
      if (receipt.leaseId === lease.public.leaseId) this.editReceipts.delete(operationId)
    }
    try { lease.unregisterFrame() }
    finally {
      try { this.policy.releasePreviewLease(lease.public.leaseId, lease.owner) } catch { /* A new top document already cleared its leases. */ }
    }
  }

  private async discoverDevelopment(root: string, entryName: string) {
    if (root && entryName.toLowerCase() === 'index.html' && this.options.confirmDevelopment && await readViteDevScript(root))
      return new LocalDevelopment(root, this.options.confirmDevelopment)
  }

  async open(request: OpenRequest): Promise<HtmlPreviewLease> {
    if (this.disposed) throw new Error('HTML preview service is disposed')
    const current = this.currentOwner()
    if (!current) throw new Error('HTML preview main document is not active')
    const snapshot = await this.options.readDocument(request.documentId)
    const binding = { ...snapshot.binding }
    if (snapshot.documentId !== request.documentId || snapshot.epoch !== request.epoch
      || snapshot.model.kind !== 'text' || sourceDocumentFormat(snapshot.model, binding) !== 'html'
      || htmlPreviewBindingVersion(binding) !== request.expectedBindingVersion) throw new Error('HTML preview document binding changed')
    let rootRealPath = '', entryRealPath = ''
    let collectResources: ActiveLease['collectResources'], readDraftResource: ActiveLease['readDraftResource']
    let csvImports: ActiveLease['csvImports']
    const openedSources = new Map<string, Uint8Array>()
    const openedDocuments = new Map<string, DocumentSnapshot>()
    let readLocalFiles: ReturnType<typeof createHtmlPreviewResourceCollector>['localFiles'] | undefined
    if (binding.kind === 'file') {
      rootRealPath = await fs.realpath(path.dirname(binding.path))
      entryRealPath = await fs.realpath(binding.path)
      const stat = await fs.stat(entryRealPath)
      if (!stat.isFile() || !isContainedPath(rootRealPath, entryRealPath)) throw new Error('HTML preview entry is outside its folder')
      const collect = createHtmlPreviewResourceCollector((source, root) =>
        this.options.readCapturedHtmlPreviewSources?.(snapshot.documentId, source, root) ?? Promise.resolve(undefined),
        this.options.readOpenedSource && { read: async filename => {
          const document = await this.options.readOpenedSource!(filename)
          if (document) openedDocuments.set(filename, document)
          return document
        }, files: openedSources }, htmlSaveAnalysis(binding.path))
      collectResources = source => collect(source, rootRealPath)
      csvImports = collect.csvImports
      readLocalFiles = collect.localFiles
    } else {
      const draft = createDraftHtmlPreviewResources()
      collectResources = draft.collect
      readLocalFiles = draft.localFiles
      csvImports = draft.csvImports
      readDraftResource = draft.read
    }
    const entryName = path.basename(binding.kind === 'file' ? binding.path : binding.suggestedName)
    const previous = Array.from(this.leases.values()).find(old => old.tabId === request.tabId
      && old.webContentsId === current.frame.webContentsId && sameOwner(old.owner, current.owner)
      && old.public.documentId === snapshot.documentId && old.public.epoch === snapshot.epoch
      && sameBinding(old.binding, binding) && old.rootRealPath === rootRealPath && old.entryRealPath === entryRealPath)
    const development = previous?.development ?? await this.discoverDevelopment(rootRealPath, entryName)
    if (development?.starting) await development.starting
    if (development?.draftEntry !== undefined) {
      // Reload can renew a frame, but cannot attach a newer HTML entry to an
      // older module graph or give that frame the newer edit identity.
      if (development.draftEntry !== snapshot.model.source)
        throw new Error('网页入口已修改。请点击“刷新当前稿”，一起载入新入口和项目代码。')
      const collect = createHtmlPreviewResourceCollector(), directory = development.previewRoot
      collectResources = source => collect(source, directory)
    }
    const resourceSources = await collectResources(snapshot.model.source, snapshot)
    const localFiles = development?.status.running ? undefined : await readLocalFiles?.()
    const localData = localFiles?.localData?.map(item => {
      const opened = openedDocuments.get(item.path)
      if (!opened || !openedSources.has(item.path)) return item
      const { documentId, epoch, revision, dirty } = opened
      return { ...item, opened: { documentId, epoch, revision, dirty } }
    })
    const openScripts = localFiles?.localScripts?.flatMap(({ name, path }) => {
      const opened = openedDocuments.get(path)
      if (!openedSources.has(path) || opened?.model.kind !== 'text') return []
      const { documentId, epoch, revision, dirty, undoDepth, redoDepth } = opened
      return [{ name, documentId, epoch, revision, dirty, undoDepth, redoDepth, source: opened.model.source }]
    })
    const resourceUrls = [...new Set(resourceSources.map(source => source.url))]
    const firstSave = binding.kind === 'file' && binding.bindingVersion === 1 ? Array.from(this.leases.values()).find(old =>
      old.binding.kind === 'untitled' && old.tabId === request.tabId
      && old.webContentsId === current.frame.webContentsId && sameOwner(old.owner, current.owner)
      && old.public.documentId === snapshot.documentId && old.public.epoch === snapshot.epoch) : undefined
    const preferred = previous?.storageKey ?? firstSave?.storageKey ?? await previewStorageKey(snapshot, this.options.draftOriginsDirectory)
    const ownerNow = this.currentOwner()
    const snapshotNow = await this.options.readDocument(request.documentId)
    if (!ownerNow || !sameOwner(current.owner, ownerNow.owner) || current.frame.webContentsId !== ownerNow.frame.webContentsId
      || snapshotNow.documentId !== snapshot.documentId || snapshotNow.epoch !== snapshot.epoch || snapshotNow.revision !== snapshot.revision
      || snapshotNow.model.kind !== 'text' || !sameBinding(snapshotNow.binding, binding)) throw new Error('HTML preview changed while opening')
    // A second live tab must have its own site for root-relative requests.
    const occupying = this.byOrigin.get(preferred)
    const storageKey = occupying && (occupying.tabId !== request.tabId || occupying.webContentsId !== current.frame.webContentsId)
      ? randomBytes(32).toString('hex') : preferred
    // Storage survives first save even when missing resources force a new frame.
    const source = snapshot.model.source
    const draft = firstSave && firstSave.storageKey === storageKey && this.leases.get(firstSave.public.leaseId) === firstSave
      && !firstSave.missingDraftResource
      && (firstSave.public.revision === snapshot.revision && firstSave.snapshot.model.kind === 'text' && firstSave.snapshot.model.source === source
        || request.liveDraft?.loadId === firstSave.public.loadId && request.liveDraft.revision === snapshot.revision) ? firstSave : undefined
    const token = draft ? draft.token : storageKey + '.' + randomBytes(32).toString('hex')
    const lease: HtmlPreviewLease = {
      leaseId: draft ? draft.public.leaseId : randomUUID(), documentId: snapshot.documentId, epoch: snapshot.epoch,
      // The script was loaded at the original revision. A live text patch
      // cannot stand in for running the new source in automation.
      revision: draft ? draft.public.revision : snapshot.revision, bindingVersion: htmlPreviewBindingVersion(binding),
      loadId: draft ? draft.public.loadId : randomUUID(), url: draft ? draft.public.url : htmlPreviewFileUrl(token, entryName),
      ...localFiles,
      ...(localData && { localData }),
      ...(openScripts?.length && { openScripts }),
      ...(development && { development: development.status }),
    }
    this.policy.replacePreviewLease({ leaseId: lease.leaseId, connectOrigins: [], remoteAssetUrls: resourceUrls }, current.owner)
    if (draft) {
      draft.public = lease
      draft.binding = binding
      draft.rootRealPath = rootRealPath
      draft.entryRealPath = entryRealPath
      draft.snapshot = snapshotNow
      draft.resourceSources = resourceSources
      draft.collectResources = collectResources
      draft.csvImports = csvImports
      draft.openedSources = openedSources
      draft.development = development
      delete draft.readDraftResource
      this.byOrigin.set(storageKey, draft)
      return lease
    }
    let unregisterFrame: () => void
    try { unregisterFrame = this.registerFrame(lease.url, current.frame.webContentsId) }
    catch (error) {
      this.policy.releasePreviewLease(lease.leaseId, current.owner)
      throw error
    }
    const afterRegistration = this.currentOwner()
    if (!afterRegistration || !sameOwner(current.owner, afterRegistration.owner)
      || current.frame.webContentsId !== afterRegistration.frame.webContentsId) {
      unregisterFrame()
      try { this.policy.releasePreviewLease(lease.leaseId, current.owner) } catch { /* Navigation cleared the owner. */ }
      throw new Error('HTML preview main document changed while opening')
    }
    const active: ActiveLease = { public: lease, development, storageKey, token, tabId: request.tabId, webContentsId: current.frame.webContentsId,
      developmentModels: lease.development?.running ? new Map() : undefined,
      jsxMaps: lease.development?.running ? new Map() : undefined,
      styles: lease.development?.currentDraft ? new Set() : undefined,
      owner: current.owner, rootRealPath, entryRealPath, binding, entryName,
      resourceSources, collectResources, csvImports, readDraftResource, openedSources, loadedFiles: new Set(), frameSources: {}, snapshot: snapshotNow, embeddedAssets: new Map(), unregisterFrame }
    for (const old of this.leases.values()) {
      if (old.tabId === request.tabId && old.webContentsId === current.frame.webContentsId) {
        if (old.development === development) delete old.development
        this.removeLease(old)
      }
    }
    this.leases.set(lease.leaseId, active)
    this.byOrigin.set(storageKey, active)
    return lease
  }

  async jsxText(request: Extract<HtmlPreviewRequest, { type: 'html-preview.jsx-text' }>) {
    const lease = this.leases.get(request.leaseId)
    if (!lease?.jsxMaps || !lease.development?.status.running
      || lease.public.development?.origin !== lease.development.status.origin
      || !await this.context(request.leaseId, request.loadId)) return null
    return locateJsxText(lease.rootRealPath, lease.jsxMaps, request)
  }

  async development(request: Extract<HtmlPreviewRequest, { type: 'html-preview.development' }>) {
    const lease = this.leases.get(request.leaseId)
    if (!lease || lease.tabId !== request.tabId || !sameOwner(lease.owner, this.options.networkOwner())
      || !lease.development && request.action !== 'status') {
      return { running: false, issue: '当前项目预览已关闭或已切换，请重新加载。' }
    }
    const session = lease.development
    // An external rename must not prevent the tab from stopping its process.
    if (request.action === 'stop' && session) return session.stop()
    if (!await this.snapshotFor(lease)) {
      if (lease.development === session) await session?.stop()
      this.removeLease(lease)
      return { running: false, issue: '网页入口已变化，开发服务已停止。请重新打开项目。' }
    }
    // package.json may arrive after a live index page. Attach only the controls, keeping the frame intact.
    if (!session) {
      const found = await this.discoverDevelopment(lease.rootRealPath, lease.entryName)
      if (!found) return { running: false, recognized: false }
      if (!lease.development) {
        lease.development = found
        lease.public.development = found.status
      }
      return { ...lease.development.status, recognized: true }
    }
    if (request.action === 'start') return session.start(async () => Boolean(await this.snapshotFor(lease)))
    if (request.action === 'current' || request.action === 'styles') {
      if (!this.options.captureProjectSources) throw new Error('未连接项目当前稿。')
      const sources = await this.options.captureProjectSources(lease.rootRealPath)
      if (request.action === 'styles') {
        if (!lease.styles || lease.public.development?.origin !== session.status.origin)
          return { ...session.status, issue: '当前稿预览已切换，请刷新当前稿。' }
        if (request.entryRevision !== undefined && sources.find(item => item.name === lease.entryName)?.revision !== request.entryRevision)
          return { ...session.status, issue: '网页入口已变化，请按最新稿重新更新样式。' }
        try {
          const result = await refreshDevelopmentStyles(session, lease.styles, sources)
          return { ...session.status, ...result }
        } catch (error) {
          return { ...session.status, issue: error instanceof Error ? error.message : '请检查样式后重试。' }
        }
      }
      return session.start(async () => Boolean(await this.snapshotFor(lease)), sources)
    }
    const status = { ...session.status }
    if (status.running && lease.developmentModels?.size)
      status.localModels = Array.from(lease.developmentModels, ([path, name]) => ({ name, path }))
    return { ...status, recognized: true }
  }

  async release(request: ReleaseRequest): Promise<{ released: boolean }> {
    const lease = this.leases.get(request.leaseId)
    if (!lease || lease.tabId !== request.tabId) return { released: false }
    this.removeLease(lease)
    return { released: true }
  }

  releaseDocument(documentId: string): void {
    for (const lease of this.leases.values()) if (lease.public.documentId === documentId) this.removeLease(lease)
  }

  /** Only automation needs a fresh frame. Keep the user's live tab and its inputs intact. */
  sourceChanged(filename: string): void {
    const key = normalizeWorkspacePath(filename)
    for (const lease of this.leases.values()) if (lease.loadedFiles.has(key)) lease.resourcesChanged = true
  }

  /** Document events may arrive for ordinary edits too; only a binding change revokes access. */
  releaseChangedBinding(snapshot: Pick<DocumentSnapshot, 'documentId' | 'epoch' | 'binding'>
    & ({ model: Pick<DocumentSnapshot['model'], 'kind'> } | { kind: DocumentSnapshot['model']['kind'] })): void {
    const kind = 'model' in snapshot ? snapshot.model.kind : snapshot.kind
    for (const lease of this.leases.values()) {
      if (lease.public.documentId !== snapshot.documentId) continue
      if (snapshot.epoch === lease.public.epoch && kind === 'text' && lease.binding.kind === 'untitled'
        && snapshot.binding.kind === 'file' && snapshot.binding.bindingVersion === 1) {
        // No file access until open() validates the new binding and directory.
        if (this.byOrigin.get(lease.storageKey) !== lease) continue
        this.byOrigin.delete(lease.storageKey)
        this.policy.releasePreviewLease(lease.public.leaseId, lease.owner)
        const directory = this.options.draftOriginsDirectory
        if (directory && lease.storageKey === storageKeyFor({ ...lease.public, binding: lease.binding }))
          bindDraftOrigin(directory, storageKeyFor(snapshot), lease.storageKey)
      } else if (snapshot.epoch !== lease.public.epoch || kind !== 'text' || !sameBinding(snapshot.binding, lease.binding)) this.removeLease(lease)
    }
  }

  releaseTab(tabId: string): void {
    for (const lease of this.leases.values()) if (lease.tabId === tabId) this.removeLease(lease)
  }

  releaseAll(): void {
    for (const lease of this.leases.values()) this.removeLease(lease)
  }
  dispose(): void { this.releaseAll(); this.disposed = true }

  private async context(leaseId: string, loadId: string): Promise<HtmlPreviewEditContext | null> {
    const lease = this.leases.get(leaseId)
    if (!lease || lease.public.loadId !== loadId) return null
    const snapshot = await this.snapshotFor(lease)
    if (!snapshot) { this.removeLease(lease); return null }
    return { lease: lease.public, tabId: lease.tabId, rootRealPath: lease.rootRealPath,
      entryRealPath: lease.entryRealPath, bindingPath: lease.binding.kind === 'file' ? lease.binding.path : '', snapshot,
      frameSources: { ...lease.frameSources }, jsxMaps: lease.jsxMaps,
      readMedia: async (source, kind) => {
        try {
          const url = new URL(source, lease.public.url).href
          const resource = parseHtmlPreviewProtocolUrl(url) ?? siteRootTarget(url)
          if (!resource || resource.kind === 'agent' ||
            resource.token !== (resource.kind === 'site' ? lease.token.split('.', 1)[0] : lease.token)) return
          const file = resource.kind === 'site' ? resource.file : resource
          if (!file || file.kind === 'file' && !htmlPreviewContentType(file.relativePath)?.startsWith(kind + '/')) return
          const response = await this.handleProtocolRequest(new Request(url))
          const type = response.headers.get('content-type')?.split(';')[0]
          if (!response.ok || !type?.startsWith(kind + '/')) return
          return 'data:' + type + ';base64,' + Buffer.from(await response.arrayBuffer()).toString('base64')
        } catch { return }
      },
      readOpenedSource: this.options.readOpenedSource?.bind(this.options) }
  }

  /** An action session must start from the exact source revision that created its frame.
   * A later source edit requires a fresh preview lease, even if the renderer kept a
   * patched frame mounted. This avoids claiming that arbitrary JS state survived. */
  async automationContext(leaseId: string, loadId: string, revision: number): Promise<HtmlPreviewAutomationContext> {
    const lease = this.leases.get(leaseId)
    if (!lease || lease.public.loadId !== loadId) throw new Error('HTML 预览会话已失效，请重新打开预览')
    const snapshot = await this.snapshotFor(lease)
    if (!snapshot) { this.removeLease(lease); throw new Error('HTML 预览来源已失效，请重新打开预览') }
    if (lease.public.revision !== revision || snapshot.revision !== revision)
      throw new Error('HTML 源码版本已变化，请重新打开预览并观察')
    return { lease: lease.public, tabId: lease.tabId, webContentsId: lease.webContentsId, resourcesChanged: () => !!lease.resourcesChanged,
      inspectionSource: () => {
        const { model, dirty, revision: current } = lease.snapshot
        if (!lease.development && current === revision && lease.public.loadId === loadId
          && model.kind === 'text' && lease.entryProjection?.source === model.source)
          return { source: model.source, dirty }
      },
      sourceLine: error => {
        const projected = lease.entryProjection
        if (error.level === 'error' && error.source === lease.public.url && !lease.development && projected
          && lease.public.loadId === loadId && lease.public.revision === revision)
          return previewSourceLine(projected, error.line)
      },
      bindingPath: lease.binding.kind === 'file' ? lease.binding.path : '' }
  }

  /** Select only an unambiguous, already mounted preview for a frozen document. */
  async automationContextForDocument(input: { documentId: string; epoch: string; revision: number;
    tabId?: string }): Promise<HtmlPreviewAutomationContext> {
    const matches = [...this.leases.values()].filter(lease => lease.public.documentId === input.documentId
      && lease.public.epoch === input.epoch && lease.public.revision === input.revision
      && (input.tabId === undefined || lease.tabId === input.tabId))
    if (matches.length !== 1) throw new HtmlPreviewUnavailableError(matches.length ? 'ambiguous' : 'missing')
    return this.automationContext(matches[0]!.public.leaseId, matches[0]!.public.loadId, input.revision)
  }

  async planTable(request: Extract<HtmlPreviewRequest, { type: 'html-preview.table-plan' }>) {
    const { prepareHtmlTableUpdate } = await import('./HtmlSourceEditService.js')
    return prepareHtmlTableUpdate(await this.options.readDocument(request.documentId), request)
  }

  async resolveTarget(request: ResolveRequest): Promise<{ revision: number; targets: HtmlPreviewResolvedTarget[] }> {
    const context = await this.context(request.leaseId, request.loadId)
    if (!context || request.revision !== context.snapshot.revision) throw new Error('HTML preview source changed')
    if (!this.editPort) throw new Error('HTML preview editor is not connected')
    return this.editPort.resolveTarget(request, context)
  }

  async edit(request: EditRequest): Promise<HtmlPreviewEditOutcome> {
    const digest = documentOperationDigest(request)
    const previous = this.editReceipts.get(request.operationId)
    if (previous) return previous.kind === 'light' && previous.digest === digest ? previous.promise : { status: 'rejected', reason: 'conflict' }
    const promise = (async (): Promise<HtmlPreviewEditOutcome> => {
      const context = await this.context(request.leaseId, request.loadId)
      if (!context || context.lease.documentId !== request.documentId || context.lease.epoch !== request.epoch) return { status: 'rejected', reason: 'lease-released' }
      if (context.lease.bindingVersion !== request.bindingVersion) return { status: 'rejected', reason: 'stale-binding' }
      if (context.snapshot.revision !== request.baseRevision) return { status: 'rejected', reason: 'stale-revision' }
      if (!this.editPort) return { status: 'rejected', reason: 'not-editable' }
      return this.editPort.edit(request, context)
    })()
    this.editReceipts.set(request.operationId, { kind: 'light', digest, leaseId: request.leaseId, promise })
    try {
      const outcome = await promise
      if (outcome.status !== 'applied' && outcome.status !== 'unchanged') this.editReceipts.delete(request.operationId)
      return outcome
    } catch (error) {
      this.editReceipts.delete(request.operationId)
      throw error
    }
  }

  async editSource(request: SourceEditRequest): Promise<HtmlSourceEditOutcome> {
    const digest = documentOperationDigest(request)
    const previous = this.editReceipts.get(request.operationId)
    if (previous) return previous.kind === 'source' && previous.digest === digest ? previous.promise : { status: 'rejected', reason: 'conflict' }
    const promise = (async (): Promise<HtmlSourceEditOutcome> => {
      const context = await this.context(request.leaseId, request.loadId)
      if (!context || context.lease.documentId !== request.documentId || context.lease.epoch !== request.epoch) return { status: 'rejected', reason: 'lease-released' }
      if (context.lease.bindingVersion !== request.bindingVersion) return { status: 'rejected', reason: 'stale-binding' }
      if (context.snapshot.revision !== request.baseRevision) return { status: 'rejected', reason: 'stale-revision' }
      if (!this.editPort) return { status: 'rejected', reason: 'not-editable' }
      return this.editPort.editSource(request, context)
    })()
    this.editReceipts.set(request.operationId, { kind: 'source', digest, leaseId: request.leaseId, promise })
    try {
      const outcome = await promise
      if (outcome.status !== 'applied' && outcome.status !== 'unchanged') this.editReceipts.delete(request.operationId)
      return outcome
    } catch (error) {
      this.editReceipts.delete(request.operationId)
      throw error
    }
  }

  /** Install this bound handler through setHtmlPreviewProtocolHandler in Main. */
  readonly handleProtocolRequest = async (request: Request): Promise<Response> => {
    const method = request.method.toUpperCase()
    if (method !== 'GET' && method !== 'HEAD') return htmlPreviewResponse('Method not allowed', { status: 405, method })
    let target = parseHtmlPreviewProtocolUrl(request.url) ?? siteRootTarget(request.url)
    if (!target) return notFound(method)
    const lease = this.byOrigin.get(target.token.split('.', 1)[0]!)
    if (!lease || (target.kind !== 'site' && target.token !== lease.token)) return notFound(method)
    if (lease.public.development?.running
      && lease.public.development.origin !== lease.development?.status.origin) return notFound(method)
    if (target.kind === 'site') {
      if (lease.development && lease.public.development?.running) {
        if (!await this.snapshotFor(lease)) return notFound(method)
        return developmentResource(lease.development, target.path, request, lease.resourceSources, lease.developmentModels, lease.jsxMaps, lease.styles)
      }
      target = target.file
      if (!target) return notFound(method)
    }
    const snapshot = await this.snapshotFor(lease)
    if (!snapshot) { this.removeLease(lease); return notFound(method) }
    if (target.kind === 'asset') {
      const asset = lease.embeddedAssets.get(target.assetId)
      if (!asset) return notFound(method)
      return htmlPreviewResponse(method === 'HEAD' ? null : asset.bytes,
        { contentType: asset.contentType, method, resourceSources: lease.resourceSources })
    }
    if (target.kind === 'agent') {
      if (!this.options.agentBundlePath) return notFound(method)
      try {
        const bytes = await fs.readFile(this.options.agentBundlePath)
        if (!(await this.snapshotFor(lease))) return notFound(method)
        return htmlPreviewResponse(new Uint8Array(bytes), { contentType: 'text/javascript; charset=utf-8', method,
          resourceSources: lease.resourceSources })
      } catch { return notFound(method) }
    }
    const isEntry = process.platform === 'win32'
      ? target.relativePath.toLowerCase() === lease.entryName.toLowerCase()
      : target.relativePath === lease.entryName
    const development = lease.public.development?.running ? lease.development : undefined
    if (isEntry && target.hasQuery) return notFound(method)
    if (isEntry) {
      const currentSource = snapshot.model.kind === 'text' ? snapshot.model.source : ''
      const source = development?.draftEntry ?? currentSource
      // Follow the selected project's entry for media and embedded assets too.
      const resourceSources = await lease.collectResources(source, snapshot)
      const resourceUrls = [...new Set(resourceSources.map(source => source.url))]
      const current = await this.snapshotFor(lease)
      if (!current || current.revision !== snapshot.revision || current.model.kind !== 'text'
        || current.model.source !== currentSource) return notFound(method)
      try {
        this.policy.replacePreviewLease({ leaseId: lease.public.leaseId, connectOrigins: [], remoteAssetUrls: resourceUrls }, lease.owner)
      } catch { return notFound(method) }
      lease.resourceSources = resourceSources
      let projected = lease.entryProjection
      const csvImports = development ? undefined : lease.csvImports()
      if (development || !projected || projected.source !== source || projected.csvImports !== csvImports || projected.resourceUrls.length !== resourceUrls.length
        || projected.resourceUrls.some((url, index) => url !== resourceUrls[index])) {
        const script = this.options.agentBundlePath
          ? `<script src="/${lease.token}/_agent/${HTML_PREVIEW_AGENT_PATH}"></script>` : ''
        const runtime = development ? source : await packageHtmlModules(source, undefined, lease.entryRealPath, {
          readModule: async relative => {
            const file = lease.readDraftResource ? relative : await resolveHtmlPreviewResource(lease.rootRealPath, relative)
            if (!file) return
            const bytes = lease.readDraftResource ? lease.readDraftResource(snapshot, relative)
              : lease.openedSources?.get(file) ?? await fs.readFile(file)
            if (bytes) return new TextDecoder().decode(bytes)
          },
        })
        const assets = projectCompiledHtmlPreviewAssets(runtime, id =>
          `${htmlPreviewOrigin(lease.token)}/${lease.token}/_embedded/asset-${encodeURIComponent(id)}`)
        const entry = development ? await developmentEntry(development, assets.source) : assets.source
        const normalized = normalizeHtmlPreviewMediaReferences(entry, resourceUrls)
        // A preview reads the recording through this document's resource
        // lease. Portable pages already carry the audio and need no fetch.
        const reader = !development && runtime.includes('guoling/voice')
          ? '<script>window[Symbol.for("guoling.preview.voice")]=src=>fetch(src,{mode:"same-origin"}).then(r=>r.arrayBuffer())</script>' : ''
        const body = script || reader ? injectEarlyPreviewAgent(normalized, script + reader, !development) : normalized
        projected = { source, resourceUrls, assets: assets.assets, csvImports,
          body: projectDataImports(body, lease, csvImports) }
        lease.entryProjection = projected
      }
      lease.embeddedAssets = projected.assets
      if (!(await this.snapshotFor(lease))) return notFound(method)
      return htmlPreviewResponse(projected.body, { contentType: 'text/html; charset=utf-8', method, resourceSources: lease.resourceSources })
    }
    if (development) {
      const url = new URL(request.url)
      return developmentResource(development, url.pathname.slice(`/${lease.token}/file`.length) + url.search, request, lease.resourceSources, lease.developmentModels, lease.jsxMaps, lease.styles)
    }
    const filename = lease.readDraftResource ? target.relativePath : await resolveHtmlPreviewResource(lease.rootRealPath, target.relativePath)
    let contentType = filename && htmlPreviewContentType(filename)
    if (!filename || !contentType) return notFound(method)
    try {
      const held = lease.readDraftResource?.(snapshot, target.relativePath) ?? lease.openedSources?.get(filename)
      if (lease.readDraftResource && !held) { lease.missingDraftResource = true; return notFound(method) }
      let bytes: Uint8Array | null = method === 'HEAD' ? null : held ?? new Uint8Array(await fs.readFile(filename))
      const query = target.hasQuery ? new URL(request.url).searchParams : undefined
      const id = query?.get('id')
      const binding = id && lease.csvImports()?.[Number(id)]
      if (binding && query?.get('textModule') === lease.token && isRawTextModule(binding)
        && binding.split('?', 1)[0] === target.relativePath) {
        contentType = 'text/javascript; charset=utf-8'
        if (bytes) bytes = new TextEncoder().encode('export default ' + JSON.stringify(new TextDecoder('utf-8', { fatal: true }).decode(bytes)))
      } else if (contentType.startsWith('text/csv') && query?.get('csv') === lease.token) {
        contentType = 'text/javascript; charset=utf-8'
        if (bytes) {
          const { contents } = await csvModule(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
          bytes = new TextEncoder().encode('export default JSON.parse(' + JSON.stringify(contents) + ')')
        }
      }
      if (bytes && contentType.startsWith('text/css')) {
        try {
          const original = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
          const normalized = normalizeCssPreviewMediaReferences(original, lease.resourceSources.map(source => source.url))
          if (normalized !== original) bytes = new TextEncoder().encode(normalized)
        } catch { /* Keep unsupported CSS bytes intact; they do not gain remote access. */ }
      }
      const frameImports = contentType.startsWith('text/html') ? lease.csvImports() : undefined
      if (bytes && contentType.startsWith('text/html') && (this.options.agentBundlePath || frameImports?.length)) {
        try {
          const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
          // A local edit can fork this exact source into the selected iframe's
          // native srcdoc. Keep both the bridge and the import map out of it.
          let frame = source
          if (this.options.agentBundlePath) {
            lease.frameSources[target.relativePath] = { html: source, base: target.relativePath }
            frame = decorateHtmlFrameAuthoring(source)
          }
          // Import maps belong to a document and do not propagate to frames.
          bytes = new TextEncoder().encode(projectDataImports(frame, lease, frameImports))
        } catch { /* Unsupported encodings keep their original response bytes. */ }
      }
      const current = await this.snapshotFor(lease)
      if (!current || (lease.readDraftResource && current.revision !== snapshot.revision)) return notFound(method)
      if (!lease.readDraftResource && await resolveHtmlPreviewResource(lease.rootRealPath, target.relativePath) !== filename) return notFound(method)
      if (bytes && !lease.readDraftResource) lease.loadedFiles.add(normalizeWorkspacePath(filename))
      return htmlPreviewResponse(bytes, { contentType, method, resourceSources: lease.resourceSources })
    } catch { return notFound(method) }
  }
}
