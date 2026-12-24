import type { BrowserWindow } from 'electron'
import { createHash } from 'node:crypto'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { Zip, ZipDeflate, ZipPassThrough, unzipSync } from 'fflate'
import { assertSourcePath, sourceIndex } from '../../../core/v2/projectPaths'
import { modelToProjectData } from '../../../core/v2/glxDocumentModel'
import { checkoutDependencies } from './glxExternalDependencies'
import { projectDocumentSchemas } from '../../../core/v2/guolingProject'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import type { DocumentSnapshot, MediaBlobRef } from '../../../shared/workbench/document'
import type { GlxExternalCommand, GlxExternalResult } from '../../../shared/workbench/glxExternal'
import type { DocumentHostService } from '../DocumentHostService'
import { compareExternal, decodeExternalFile } from './GlxExternal'
import { externalSessions, installExternalSession, type ExternalState } from './glxExternalSession'
import { persistExternal, retainedMedia } from './glxExternalHistory'
import { originals, originalBytes, type Originals } from './glxExternalMerge'

async function* projectArchive(owner: DocumentSession, files: Originals, media: Record<string, MediaBlobRef>) {
  const chunks: Uint8Array[] = []
  let size = 0
  const zip = new Zip((error, data) => {
    if (error) throw error
    size += data.byteLength
    if (size >= 0xffffffff) throw new Error('工程超过标准 ZIP 容量，请按原件取出。')
    chunks.push(data)
  })
  for (const [path, value] of Object.entries(files)) {
    const item = typeof value === 'string' ? new ZipDeflate(path, { level: 4 }) : new ZipPassThrough(path)
    zip.add(item)
    item.push(originalBytes(value), true)
    yield* chunks.splice(0)
  }
  for (const [path, ref] of Object.entries(media)) {
    const { streamGlxMedia } = await import('../media/glxMedia.js')
    const item = new ZipPassThrough(path)
    zip.add(item)
    const chunksOfMedia = owner.glx?.mediaSource(ref) ? streamGlxMedia(owner, ref) : retainedMedia(owner, ref)
    for await (const chunk of chunksOfMedia) {
      item.push(chunk, false)
      yield* chunks.splice(0)
    }
    item.push(new Uint8Array(), true)
    yield* chunks.splice(0)
  }
  zip.end()
  yield* chunks
}

export async function writeExternalFiles(owner: DocumentSession, files: Originals, destination: string,
  sourcePath?: string, media: Record<string, MediaBlobRef> = {}) {
  const { workbenchExportWriter } = await import('../workbenchDeliveryAdapters.js')
  if (sourcePath) {
    const value = files[sourcePath]
    if (value === undefined) throw new Error('所选版本不含这份原件。')
    await workbenchExportWriter.writeNew(destination, originalBytes(value))
  } else await workbenchExportWriter.writeStream(destination, projectArchive(owner, files, media), undefined)
}

const documents = new Set(Object.keys(projectDocumentSchemas).map(name => '.guoling/' + name + '.json'))
export async function readExternalFiles(filename: string, sourcePath?: string, directory = false,
  media: Record<string, MediaBlobRef> = {}): Promise<{ incoming: Originals; warnings: string[] }> {
  const incoming: Originals = Object.create(null), warnings: string[] = []
  const add = (path: string, bytes: Uint8Array) => {
    if (!documents.has(path)) assertSourcePath(path)
    if (Object.hasOwn(media, path)) {
      if (createHash('sha256').update(bytes).digest('hex') !== media[path]!.digest)
        warnings.push(path + ' 流式媒体已变化，请在画布中用媒体替换。')
      return
    }
    incoming[path] = decodeExternalFile(path, bytes)
  }
  if (sourcePath) {
    if (extname(sourcePath).toLowerCase() !== extname(filename).toLowerCase()) throw new Error('请选择同一格式的回件。')
    add(sourcePath, await readFile(filename))
  } else if (directory) {
    const visit = async (dir: string) => {
      for (const name of await readdir(join(filename, dir))) {
        const path = dir ? dir + '/' + name : name
        const file = join(filename, path), stat = await lstat(file)
        if (stat.isSymbolicLink()) throw new Error('回件目录包含外部链接，请改用实际文件：' + path)
        if (stat.isDirectory()) await visit(path)
        else if (stat.isFile()) add(path, await readFile(file))
      }
    }
    await visit('')
  } else {
    const paths = new Set<string>()
    const contents = unzipSync(await readFile(filename), { filter(entry) {
      if (entry.name.endsWith('/')) return false
      if (paths.has(entry.name)) throw new Error('压缩包存在重复文件：' + entry.name)
      paths.add(entry.name)
      return true
    } })
    const prefix = [...paths].find(path => path.endsWith('/.guoling/manifest.json'))?.slice(0, -'.guoling/manifest.json'.length)
    const wrapper = prefix && [...paths].every(path => path.startsWith(prefix)) ? prefix : ''
    for (const [path, bytes] of Object.entries(contents)) add(path.slice(wrapper.length), bytes)
  }
  sourceIndex(Object.keys(incoming).filter(path => !documents.has(path)))
  if (!Object.keys(incoming).length) throw new Error('回件中没有可比较的文件。')
  return { incoming, warnings }
}

function readVersion(owner: DocumentSession, snapshot: DocumentSnapshot, version: 'current' | 'saved') {
  const model = version === 'saved' ? owner.readSavedModel() : snapshot.model
  if (!model) throw new Error('尚无已保存版本，请选当前稿。')
  return model
}

export async function externalFiles(window: BrowserWindow, host: DocumentHostService, owner: DocumentSession,
  snapshot: DocumentSnapshot, command: GlxExternalCommand, state?: ExternalState): Promise<Partial<GlxExternalResult>> {
  const live = modelToProjectData(snapshot.model)
  const bundleEntry = command.action === 'checkout' && command.dependencies ? command.sourcePath : state?.info.bundleEntry
  if (bundleEntry) assertSourcePath(bundleEntry)
  const sourcePath = state ? state.info.sourcePath : (!bundleEntry && 'sourcePath' in command ? command.sourcePath : undefined)
  if (sourcePath) assertSourcePath(sourcePath)
  const version = command.action === 'checkout' ? command.version ?? 'current'
    : command.action === 'link' ? command.version ?? 'saved' : state?.info.version ?? 'saved'
  if (command.action === 'baseline' || command.action === 'checkout') {
    const model = command.action === 'checkout' ? readVersion(owner, snapshot, version) : undefined
    const project = model && (model === snapshot.model ? live : modelToProjectData(model))
    if (bundleEntry && project && !Object.hasOwn(project.files, bundleEntry)) throw new Error('所选版本不含这份原件。')
    const scope = project && bundleEntry && command.action === 'checkout'
      ? checkoutDependencies(project, bundleEntry, command.additionalFiles) : undefined
    const files = !project ? state?.initial : scope ? Object.fromEntries(Object.entries(project.files).filter(([path]) => scope.has(path)))
      : originals(project, sourcePath)
    if (!files || sourcePath && !Object.hasOwn(files, sourcePath)) throw new Error('没有这份原件的可用基稿。')
    const { dialog } = await import('electron')
    const choice = await dialog.showSaveDialog(window, {
      title: sourcePath ? '取出原件' : bundleEntry ? '取出原件与依赖' : '取出可维护工程',
      defaultPath: sourcePath ? basename(sourcePath) : bundleEntry ? basename(bundleEntry) + '-原件.zip' : live.manifest.title + '-工程.zip',
      filters: [{ name: sourcePath ? '原件' : '工程 ZIP', extensions: [sourcePath ? extname(sourcePath).slice(1) || '*' : 'zip'] }],
    })
    if (choice.canceled || !choice.filePath) return { cancelled: true }
    const allMedia = model?.resources.glx?.media ?? state?.media
    const media = sourcePath ? undefined : scope ? Object.fromEntries(Object.entries(allMedia ?? {}).filter(([path]) => scope.has(path))) : allMedia
    await writeExternalFiles(owner, files, choice.filePath, sourcePath, media)
    if (command.action === 'checkout') {
      const checkout = installExternalSession(owner, { version, origin: choice.filePath, sourcePath, bundleEntry,
        revision: version === 'current' || !snapshot.dirty ? snapshot.revision : undefined, linked: false }, files, media)
      const warning = await persistExternal(owner, checkout)
      if (warning) return { path: choice.filePath, message: '已取出。' + warning }
    }
    return { path: choice.filePath, message: '已取出，工程内的原件仍可继续编辑。' }
  }
  if (sourcePath && (command.action === 'link' || command.action === 'retarget') && !Object.hasOwn(live.files, sourcePath))
    throw new Error('当前稿中已没有待关联的原件。')
  const directory = command.action === 'review' && !!command.directory
  let filename = state?.info.origin, upstream = state?.upstream, incoming: Originals
  let warnings: string[] = []
  if (command.action === 'link' && command.upstream) {
    const other = host.registry.get(command.upstream.documentId)
    if (other === owner || !other.glx || other.readIdentity().epoch !== command.upstream.epoch) throw new Error('请选择仍打开的其他工程。')
    const project = modelToProjectData(other.read().model)
    const { binding } = other.readIdentity()
    upstream = { ...command.upstream, projectId: project.manifest.projectId, filename: binding.kind === 'file' ? binding.path : undefined }
    filename = project.manifest.title + ' / ' + upstream.sourcePath
  }
  if (command.action === 'retarget' || command.action === 'review') upstream = undefined
  if (upstream && sourcePath) {
    const other = upstream.filename ? host.registry.findOpenFile(upstream.filename)
      : host.registry.has(upstream.documentId) ? host.registry.get(upstream.documentId) : undefined
    if (!other?.glx || other === owner) throw new Error('请先打开原来的来源工程，当前稿已保留。')
    const current = await other.drain()
    if (!upstream.filename && current.epoch !== upstream.epoch) throw new Error('来源工程已重新打开，请核对工作簿后重连。')
    const project = modelToProjectData(readVersion(other, current, command.action === 'link' ? version : 'saved'))
    if (project.manifest.projectId !== upstream.projectId || !Object.hasOwn(project.files, upstream.sourcePath)
      || extname(sourcePath).toLowerCase() !== extname(upstream.sourcePath).toLowerCase()) throw new Error('所选上游原件已变化或格式不同。')
    incoming = { [sourcePath]: project.files[upstream.sourcePath]! }
  } else {
    if (command.action !== 'refresh') {
      const { dialog } = await import('electron')
      const choice = await dialog.showOpenDialog(window, { title: command.action === 'review' ? '选择修改后的回件' : '明确关联的来源',
        properties: [directory ? 'openDirectory' : 'openFile'], filters: directory ? [] : [
          { name: sourcePath ? '原件' : '工程 ZIP', extensions: [sourcePath ? extname(sourcePath).slice(1) || '*' : 'zip'] },
        ] })
      if (choice.canceled || !choice.filePaths[0]) return { cancelled: true }
      filename = choice.filePaths[0]
    }
    if (!filename) throw new Error('请选择回件。')
    const result = await readExternalFiles(filename, sourcePath, directory, { ...state?.media, ...snapshot.model.resources.glx?.media })
    incoming = result.incoming
    warnings = result.warnings
  }
  const replaced = command.action === 'retarget' ? state : undefined
  if (state && command.action === 'review' && (state.pending || state.info.linked))
    state = installExternalSession(owner, { sourcePath, bundleEntry, linked: false, origin: filename!, version }, state.initial, state.media)
  if (!state || replaced) {
    const linked = command.action === 'link' || command.action === 'retarget'
    state = installExternalSession(owner, { sourcePath, linked, origin: filename!, version }, undefined, undefined, upstream)
  }
  if (command.action === 'review') state.base = state.initial
  const review = compareExternal(state, snapshot, incoming)
  if (replaced) {
    replaced.stop?.()
    await persistExternal(owner, replaced, true)
    if (replaced.pending) replaced.info.linked = false
    else externalSessions(owner).delete(replaced.info.sessionId)
    if (replaced.pending) await persistExternal(owner, replaced)
  }
  await persistExternal(owner, state)
  return { review, message: [state.info.message, ...warnings].join('。') }
}
