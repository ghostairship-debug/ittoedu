import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { DocumentCommand, DocumentDriver, DocumentModel, DocumentPersistence, DurableDocumentState, MediaBlobRef } from '../../shared/workbench/document'
import { sameWorkspacePath } from '../../shared/workspaceIdentity'
import { bindGlxDocument, bindGlxWorkspace, getGlxKey, unbindGlxDocument } from '../glx/auxiliary'
import { createGlxKey, GlxError, openGlx, openGlxBytes, serializeGlx, stageGlxMedia, writeGlx,
  type GlxContainer, type GlxInput, type GlxKey, type GlxWriteStats } from '../glx/container'
import type { GlxWorkspace } from '../glx/workspace'
import { TextDriver } from './TextDriver'
import { validateDocumentResources } from './resources'
import { expandSingleHtmlDeck } from '../v2/sharedPageImport'

const manifest = '.guoling/manifest.json'
const text = new TextDriver()
type Source = Extract<DocumentModel, { kind: 'text' }>
type GlxModel = Source & { resources: { glx: { media: Record<string, MediaBlobRef> } } }
type SaveInput = Parameters<DocumentPersistence['save']>[0]
interface ContainerPersistence {
  saveContainer(input: SaveInput & {
    writeContainer(temporary: string): Promise<{ version: string; key: GlxKey }>
  }): ReturnType<DocumentPersistence['save']>
}

export function isGlxV2Model(model: DocumentModel): model is GlxModel {
  return model.kind === 'text' && !!model.resources.glx
}

/** The manifest uses existing source edits and History. All other sources are
 * ordinary project files. Keys, file handles and ciphertext never enter a model. */
export function createGlxModel(input: {
  title: string; files?: Record<string, Uint8Array>; media?: Record<string, MediaBlobRef>; entry?: string
  canvas?: { width: number; height: number }
}): GlxModel {
  const entry = input.entry ?? Object.keys(input.files ?? {}).find(name => /\.html?$/i.test(name)) ?? 'index.html'
  const { width, height } = input.canvas ?? { width: 1280, height: 720 }
  if (![width, height].every(v => Number.isFinite(v) && v > 0)) throw new Error('页面尺寸无效')
  const json = (value: unknown) => Buffer.from(JSON.stringify(value))
  const model: GlxModel = {
    kind: 'text',
    source: JSON.stringify({ schemaVersion: 2, projectId: randomUUID(), title: input.title, entry, exportPolicy: 'safe',
      ...(input.media && { media: Object.keys(input.media) }) }),
    resources: {
      assets: {
        [entry]: Buffer.from('<!doctype html><meta charset="utf-8">'),
        '.guoling/deck.json': json({ pages: [{ id: 'start', title: input.title, path: entry, width, height }],
          toc: [{ pageIds: ['start'] }], navigation: 'authored', showToc: false, showControls: false }),
        '.guoling/canvas.json': json({ blocks: [], cameras: [], states: [] }),
        '.guoling/bindings.json': json({ links: [] }),
        ...input.files,
      },
      components: {}, glx: { media: input.media ?? {} },
    },
  }
  assertModel(model)
  return model
}

function projectEntries(model: GlxModel): GlxInput[] {
  const entries: GlxInput[] = [{ id: manifest, data: Buffer.from(model.source) }]
  for (const [id, data] of Object.entries(model.resources.assets)) entries.push({ id, data })
  return entries
}

/** The workspace owns file creation. No second session or journal for an initial manuscript. */
export async function createGlxBytes(model: DocumentModel): Promise<Uint8Array> {
  assertModel(model)
  if (Object.keys(model.resources.glx.media).length) throw new Error('含媒体的 GLX 请通过文档会话流式保存')
  return serializeGlx(await createGlxKey(), projectEntries(model), undefined, { revision: 0, media: {} })
}

export function createBlankGlxBytes(title: string, canvas?: { width: number; height: number }): Promise<Uint8Array> {
  return createGlxBytes(createGlxModel({ title: title.trim() || '未命名', canvas }))
}

function assertModel(model: DocumentModel): asserts model is GlxModel {
  if (model.kind !== 'text' || !model.resources.glx || Object.keys(model.resources.components).length)
    throw new GlxError('invalid-entry', 'GLX 仅接受标准工程文件与媒体句柄')
  validateDocumentResources(model.resources, true)
  const data = JSON.parse(model.source)
  if (data?.schemaVersion !== 2 || typeof data.projectId !== 'string' || typeof data.title !== 'string'
    || typeof data.entry !== 'string' || !Object.hasOwn(model.resources.assets, data.entry))
    throw new GlxError('invalid-entry', 'GLX 工程清单或入口无效')
  const names = new Set([manifest])
  for (const id of [...Object.keys(model.resources.assets), ...Object.values(model.resources.glx.media).map(ref => ref.storageRef)]) {
    const normalized = id.toLowerCase()
    if (names.has(normalized) || /(^|\/)source-guoling\./i.test(id))
      throw new GlxError('invalid-entry', 'GLX 工程文件路径冲突或包含软件运行时定义')
    names.add(normalized)
  }
}

/** Decode an already-open container. The caller retains ownership of its handle. */
export async function decodeGlxModel(container: GlxContainer): Promise<GlxModel> {
  return loadGlxModel(container)
}

async function loadGlxModel(container: GlxContainer, files?: ReadonlyMap<string, Buffer>): Promise<GlxModel> {
  const media = container.meta?.media ?? {}
  const assets: Record<string, Uint8Array> = Object.create(null)
  const resources = { glx: { media }, assets, components: {} }
  validateDocumentResources(resources)
  const blobs = new Set<string>()
  for (const ref of Object.values(media)) {
    const entry = container.entries.get(ref.storageRef)
    if (!entry || entry.digest !== ref.digest || entry.size !== ref.size || ref.storageRef === manifest)
      throw new GlxError('invalid-entry', 'GLX 媒体句柄与密文清单不一致')
    blobs.add(ref.storageRef)
  }
  for (const id of container.entries.keys())
    if (id !== manifest && !blobs.has(id)) assets[id] = files?.get(id) ?? await container.readEntry(id)
  const source = new TextDecoder('utf-8', { fatal: true }).decode(files?.get(manifest) ?? await container.readEntry(manifest))
  const model: GlxModel = { kind: 'text', source, resources }
  assertModel(model)
  expandSingleHtmlDeck(assets)
  return model
}

/** A pinned revision is a self-contained container. Never borrow a live key
 * for a historical workspace read or open a second editing session. */
export async function readGlxModel(source: string | Uint8Array, key?: GlxKey): Promise<DocumentModel> {
  const files = new Map<string, Buffer>()
  const container = typeof source === 'string' ? await openGlx(source, key, files) : await openGlxBytes(source, key, files)
  try { return await loadGlxModel(container, files) } finally { await container.close() }
}

type MediaStream = () => AsyncIterable<Uint8Array>
type MediaSource = { digest: string; stream: MediaStream; previous?: GlxContainer }

/** Per-document main-process codec. DocumentSession remains the only writer. */
export class GlxV2Driver implements DocumentDriver {
  readonly kind = 'text' as const
  private owner?: string
  private hasPublishedFile = false
  private readonly staged = new Map<string, MediaSource>()
  private readonly retained = new Set<GlxContainer>()
  workspace = ''
  mediaDirectory = ''
  lastWrite?: GlxWriteStats

  constructor(private currentKey: GlxKey, private readonly directories: GlxWorkspace, public container?: GlxContainer) {}
  get key() { return this.currentKey }
  get encryption() { return this.key.header.keySlots[0].type }
  get initialRevision() { return this.container?.meta?.revision ?? 0 }

  static async open(filename: string, directories: GlxWorkspace, passphrase?: string) {
    const files = new Map<string, Buffer>()
    const container = await openGlx(filename, passphrase, files)
    try { return { model: await loadGlxModel(container, files), glx: new GlxV2Driver(container.key, directories, container) } }
    catch (error) { await container.close(); throw error }
  }

  static async restore(state: DurableDocumentState, directories: GlxWorkspace, source = state.binding): Promise<GlxV2Driver> {
    const key = getGlxKey(state.documentId)
    if (!key) throw new GlxError('passphrase-required', '请先解锁 GLX 恢复记录')
    let container: GlxContainer | undefined
    if (source.kind === 'file') {
      try { container = await openGlx(source.path, key) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
    return new GlxV2Driver(key, directories, container)
  }

  async activate(state: DurableDocumentState) {
    if (this.owner) throw new Error('GLX 驱动已绑定文档')
    this.owner = state.documentId
    this.hasPublishedFile = !!(this.container || state.savedModel || state.binding.kind === 'file')
    this.workspace = await this.directories.create(this.owner)
    this.mediaDirectory = await this.directories.mediaDirectory(this.owner)
    bindGlxDocument(this.owner, this.key, state.binding.kind === 'file' ? state.binding.path : undefined)
    bindGlxWorkspace(this.owner, this.workspace)
    if (state.sequence > 0) {
      try {
        for (const entry of await fs.readdir(this.mediaDirectory, { withFileTypes: true })) {
          if (!entry.isFile() || !entry.name.endsWith('.glx')) continue
          try { this.retained.add(await openGlx(path.join(this.mediaDirectory, entry.name), this.key)) }
          catch (error) {
            // A crash between the atomic replacement and retiring the prior
            // staging set can leave both keys here. Never open the other set.
            if (!(error instanceof GlxError) || error.code !== 'invalid-slot') throw error
          }
        }
        for (const ref of Object.values(state.model.resources.glx!.media))
          if (!this.mediaSource(ref)) throw new GlxError('missing-entry', 'GLX 恢复媒体缺失，已保留原恢复记录')
        // Unbound recovery drops the locator. Persist surviving media separately
        // before acknowledging that change so a second crash remains recoverable.
        if (this.container && state.binding.kind === 'untitled') {
          for (const ref of Object.values(this.container.meta?.media ?? {}))
            this.retained.add(await this.keepMedia(this.container, ref.storageRef, this.key))
          await this.container.close()
          this.container = undefined
        }
      } catch (error) {
        const opened = [...this.retained]
        this.retained.clear()
        for (const source of opened) await source.close().catch(() => undefined)
        unbindGlxDocument(this.owner)
        this.owner = undefined
        throw error
      }
    }
  }

  registerMedia(ref: MediaBlobRef, stream: MediaStream, previous?: GlxContainer) {
    if (!this.owner) throw new GlxError('closed', 'GLX 会话未激活')
    this.staged.set(ref.storageRef, { digest: ref.digest, stream, previous })
    if (previous) this.retained.add(previous)
  }

  /** Only an unsubmitted import or a definite Session refusal can retire its staging file here. */
  async discardMediaImport(ref: MediaBlobRef, previous: GlxContainer) {
    if (this.staged.get(ref.storageRef)?.previous === previous) this.staged.delete(ref.storageRef)
    this.retained.delete(previous)
    await this.removeStaged(new Set([previous]))
  }

  mediaSource(ref: MediaBlobRef): GlxContainer | undefined {
    for (const source of [this.container, ...this.retained]) {
      const entry = source?.entries.get(ref.storageRef)
      if (entry?.digest === ref.digest && entry.size === ref.size) return source
    }
  }

  private async keepMedia(source: GlxContainer, id: string, key: GlxKey) {
    const { digest, size } = source.entries.get(id)!
    const file = path.join(this.mediaDirectory, randomUUID() + '.glx')
    try {
      await stageGlxMedia(file, key, { id, size, digest, previous: source })
      return await openGlx(file, key)
    } catch (error) {
      await fs.unlink(file).catch(() => undefined)
      throw error
    }
  }

  /** Called inside the Session queue. Never acknowledge a disk version while
   * its new media still belongs to a discarded observation reader. */
  async reconcile(filename: string, version: string | null, persist: (diskRevision: number) => Promise<void>) {
    const old = this.container
    if (old?.version === version) return persist(old.meta?.revision ?? 0)
    const next = await openGlx(filename, this.key)
    const retained = new Set<GlxContainer>()
    try {
      if (next.version !== version) throw new GlxError('invalid-container', '磁盘工程再次改变，请重新比较')
      if (old) for (const ref of Object.values(old.meta?.media ?? {})) {
        if (next.entries.get(ref.storageRef)?.digest !== ref.digest)
          retained.add(await this.keepMedia(old, ref.storageRef, this.key))
      }
      await persist(next.meta?.revision ?? 0)
    } catch (error) {
      await next.close()
      await this.removeStaged(retained)
      throw error
    }
    this.container = next
    for (const source of retained) this.retained.add(source)
    await old?.close()
  }

  private entries(model: GlxModel): GlxInput[] {
    const entries = projectEntries(model)
    for (const ref of Object.values(model.resources.glx.media)) {
      const previous = this.mediaSource(ref), staged = this.staged.get(ref.storageRef)
      const stream = staged?.digest === ref.digest ? staged.stream : undefined
      if (!previous && !stream) throw new GlxError('missing-entry', '找不到受控的 GLX 媒体来源，已保留当前稿')
      entries.push({ id: ref.storageRef, size: ref.size, digest: ref.digest, stream, previous })
    }
    return entries
  }

  validate(model: DocumentModel) { assertModel(model) }
  apply(model: DocumentModel, command: DocumentCommand): DocumentModel {
    const result = text.apply(model, command)
    assertModel(result)
    return result
  }
  // The text driver already detaches incoming resources. Session does not
  // need to clone both the outgoing and incoming project around this call.
  applyValidated(model: DocumentModel, command: DocumentCommand): DocumentModel {
    return this.apply(model, command)
  }
  withRevision(model: DocumentModel, revision: number): DocumentModel {
    assertModel(model)
    return text.withRevision(model, revision)
  }

  /** Small-document compatibility. Session uses saveContainer for every GLX. */
  async load(bytes: Uint8Array) {
    return readGlxModel(bytes, this.key)
  }
  async serialize(model: DocumentModel) {
    assertModel(model)
    const media = model.resources.glx.media
    if (Object.keys(media).length) throw new Error('含媒体的 GLX 请通过文档会话流式保存')
    return serializeGlx(this.key, this.entries(model), this.container, { revision: this.initialRevision, media })
  }

  /** Stream a detached project with its own key and history. Keep the open
   * document, staged media, save baseline and password protection intact. */
  async writeIndependentCopy(filename: string, model: DocumentModel) {
    assertModel(model)
    await writeGlx(filename, this.key.newFileKey(), this.entries(model), this.container,
      { revision: 0, media: model.resources.glx.media })
  }

  /** Called with the fixed revision captured in the existing Session save queue.
   * Publish through the journal's version check, intent and atomic replacement. */
  async saveContainer(persistence: DocumentPersistence, input: Omit<SaveInput, 'bytes'>, saveAs: boolean, passphrase?: string | null) {
    const { model, binding, revision, documentId } = input
    assertModel(model)
    if (binding.kind !== 'file' || !/\.glx$/i.test(binding.path) || this.owner !== documentId)
      throw new Error('GLX 工程需要当前会话与 .glx 保存目标')
    if (!('saveContainer' in persistence) || typeof persistence.saveContainer !== 'function')
      throw new Error('当前持久化服务不支持加密 GLX 保存')
    const key = passphrase !== undefined ? await createGlxKey(passphrase ?? undefined)
      : saveAs && this.hasPublishedFile ? await createGlxKey(this.key) : this.key
    const media = model.resources.glx.media
    let stats: GlxWriteStats | undefined
    const old = this.container
    const retained = new Set<GlxContainer>()
    const obsolete = new Set<GlxContainer>()
    const published = new Map(Object.values(media).map(ref => [ref.storageRef, ref.digest]))
    const retainImports = async () => {
      for (const source of this.retained) {
        if (obsolete.has(source)) continue
        const missing = [...source.entries.values()].filter(entry => published.get(entry.id) !== entry.digest)
        if (missing.length && key === this.key) continue
        for (const entry of missing) retained.add(await this.keepMedia(source, entry.id, key))
        obsolete.add(source)
      }
    }
    let release: Awaited<ReturnType<GlxContainer['pauseReads']>> | undefined
    const rollback = async () => {
      try { await release?.() } finally { await this.removeStaged(retained) }
    }
    try {
      const saved = await (persistence as DocumentPersistence & ContainerPersistence).saveContainer({
        ...input, bytes: new Uint8Array(), writeContainer: async temporary => {
          stats = await writeGlx(temporary, key, this.entries(model), old, { revision, media })
          // A removed blob can still be restored by Undo. Retain just its encrypted
          // blocks, never a second copy of an unchanged 150 MiB video.
          if (old) for (const ref of Object.values(old.meta?.media ?? {})) {
            if (published.get(ref.storageRef) !== ref.digest) retained.add(await this.keepMedia(old, ref.storageRef, key))
          }
          await retainImports()
          // Windows cannot atomically replace the target while this reader
          // holds it. Range requests wait here until publication or rollback.
          if (old && (!saveAs || sameWorkspacePath(old.path, binding.path))) release = await old.pauseReads()
          return { version: stats.version, key }
        },
      })
      const next = await openGlx(saved.path, key)
      if (!stats || next.version !== saved.version || next.version !== stats.version) {
        await next.close()
        throw new GlxError('authentication-failed', '已发布的 GLX 工程再次改变')
      }
      return { binding: saved, adopt: async () => {
        // Imports accepted during publication belong to the newer draft.
        // The session queue is held here, so catch up before rebinding recovery.
        if (key !== this.key) {
          try { await retainImports() }
          catch (error) {
            await next.close().catch(() => undefined)
            await rollback()
            throw error
          }
        }
        this.container = next
        this.hasPublishedFile = true
        this.currentKey = key
        this.lastWrite = stats
        bindGlxDocument(documentId, key, saved.path)
        for (const source of retained) this.retained.add(source)
        for (const source of obsolete) this.retained.delete(source)
        for (const [id, source] of this.staged)
          if (source.previous && obsolete.has(source.previous)) this.staged.delete(id)
        await release?.(next)
        await old?.close()
        return await this.removeStaged(obsolete) ? [] : ['GLX 已保存，部分旧加密媒体暂存将在关闭时继续清理']
      } }
    } catch (error) {
      await rollback()
      throw error
    }
  }

  private async removeStaged(readers: Set<GlxContainer>) {
    let complete = true
    for (const reader of readers) {
      try {
        await reader.close()
        if (path.dirname(reader.path) === this.mediaDirectory) await fs.rm(reader.path, { force: true })
      } catch { complete = false }
    }
    return complete
  }

  async close(finalized = true) {
    const owner = this.owner
    this.owner = undefined
    if (owner) unbindGlxDocument(owner)
    if (this.container) this.retained.add(this.container)
    this.container = undefined
    const readers = [...this.retained]
    this.retained.clear()
    this.staged.clear()
    try { await Promise.all(readers.map(reader => reader.close())) }
    finally { if (owner) await this.directories.close(owner, finalized) }
  }
}
