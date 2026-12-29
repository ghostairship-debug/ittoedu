import { fileResourceMime } from '../../../shared/document/fileResourceMime'
import { studioChunkBytes, studioGeneratedName, type StudioFilesAPI } from '../../../shared/workbench/studioFiles'
import { emptyStory, validateStory, type Story, type StoryProject, type StoryShot } from './storyboard'
import { readVtt, writeVtt } from './storyboardCaptions'

export type StoryDraft = StoryProject & { revision: string | null }

/** Bound to one authorized workspace. A write publishes one complete file on close. */
export interface StudioWorkspace {
  read(name: string): Promise<Blob | undefined>
  size?(name: string): Promise<number | undefined>
  write(name: string, data: Blob): Promise<void>
  /** Only private storage may reclaim generated copies after publication. */
  removeGenerated?(name: string): Promise<void>
}

export function directoryWorkspace(root: FileSystemDirectoryHandle): StudioWorkspace {
  return {
    async read(name) {
      try { return await (await root.getFileHandle(name)).getFile() }
      catch (error) {
        if (error instanceof DOMException && error.name === 'NotFoundError') return undefined
        throw error
      }
    },
    async write(name, data) {
      const handle = await root.getFileHandle(name, { create: true })
      const writer = await handle.createWritable()
      try {
        await writer.write(data)
        await writer.close()
      } catch (error) {
        await writer.abort().catch(() => {})
        throw error
      }
    },
  }
}

export function desktopStudioWorkspace(workspaceId: string, request: StudioFilesAPI): StudioWorkspace {
  return {
    async size(name) { return (await request({ type: 'size', workspaceId, name }))?.size },
    async read(name) {
      const parts: Blob[] = []
      let offset = 0, size: number | undefined
      do {
        const chunk = await request({ type: 'read', workspaceId, name, offset })
        if (!chunk && !offset) return
        if (!chunk?.bytes || size !== undefined && chunk.size !== size || !chunk.bytes.length && offset < chunk.size)
          throw new Error('工作区文件读取中断。')
        size = chunk.size
        parts.push(new Blob([chunk.bytes as Uint8Array<ArrayBuffer>]))
        offset += chunk.bytes.length
      } while (offset < size)
      return new Blob(parts)
    },
    async write(name, data) {
      const upload = crypto.randomUUID()
      try {
        for (let offset = 0; !offset || offset < data.size; offset += studioChunkBytes) {
          const bytes = new Uint8Array(await data.slice(offset, offset + studioChunkBytes).arrayBuffer())
          await request({ type: 'write', workspaceId, name, upload, offset, bytes, final: offset + bytes.length === data.size })
        }
      } catch (error) {
        await request({ type: 'abort', workspaceId, name, upload }).catch(() => {})
        throw error
      }
    },
    async removeGenerated(name) { await request({ type: 'remove', workspaceId, name }) },
  }
}

async function browserWorkspace(workspace: string, create = true): Promise<StudioWorkspace> {
  const root = await navigator.storage.getDirectory()
  const directory = await root.getDirectoryHandle('studio-' + encodeURIComponent(workspace), { create })
  const files = directoryWorkspace(directory)
  return {
    ...files,
    async read(name) {
      const file = await files.read(name)
      // A first create leaves an empty entry until close publishes the bytes.
      // Only this private directory owns those placeholders. Never reinterpret
      // a damaged file in a caller-supplied folder as a missing revision.
      if (file?.size === 0 && (name === 'story.json' || name === 'design.json')) return
      return file
    },
    removeGenerated: name => directory.removeEntry(name),
  }
}

type StudioManifest = 'story.json' | 'design.json' | 'clip.json'
const manifests: StudioManifest[] = ['story.json', 'design.json', 'clip.json']
interface FileReferences {
  media?: Record<string, string>
  subtitles?: string
  originals?: { file: string }[]
  boards?: { svg: string; layers: { image?: string }[] }[]
  original?: string
  sourceTrack?: { file: string }
}
function references(data: FileReferences) {
  const names = [data.original, data.sourceTrack?.file, data.subtitles,
    ...Object.values(data.media ?? {}), ...(data.originals ?? []).map(item => item.file),
    ...(data.boards ?? []).flatMap(board => [board.svg, ...board.layers.map(layer => layer.image)])]
  return new Set(names.filter((name): name is string => typeof name === 'string' && studioGeneratedName.test(name)))
}

// Old desktop builds stored standard files in Chromium's origin-private
// directory. Copy the referenced files before publishing the first manifest.
async function localWorkspace(workspace: string): Promise<StudioWorkspace> {
  const api = globalThis.window?.desktopAPI?.studioFiles
  if (!api) return browserWorkspace(workspace)
  const files = desktopStudioWorkspace(workspace, api)
  return {
    ...files,
    async read(name) {
      const file = await files.read(name)
      if (file || !manifests.some(key => key === name) || !navigator.storage?.getDirectory) return file
      const legacy = await browserWorkspace(workspace, false).catch(error => {
        // Chromium file:// origins can expose getDirectory but disallow OPFS.
        // Such origins could not have created files with the browser adapter.
        if (!(error instanceof DOMException && (error.name === 'NotFoundError' || error.name === 'SecurityError'))) throw error
      })
      const original = await legacy?.read(name)
      if (!legacy || !original) return
      for (const ref of references(JSON.parse(await original.text()))) {
        const data = await legacy.read(ref)
        if (!data) throw new Error('工作区旧素材缺失，原稿已保留。')
        if (await files.size!(ref) === undefined) await files.write(ref, data)
      }
      await files.write(name, original)
      return original
    },
  }
}

const queues = new Map<string, Promise<unknown>>()
export function withStudioWorkspace<T>(workspace: string, files: StudioWorkspace | undefined,
  action: (files: StudioWorkspace) => Promise<T>): Promise<T> {
  if (!workspace) return Promise.reject(new Error('请先打开工作区。'))
  const work = async () => action(files ?? await localWorkspace(workspace))
  // File replacement is atomic. Serialize the entire revision check + publication
  // across windows, including a concurrent first import of a legacy draft.
  if (globalThis.navigator?.locks) return navigator.locks.request('guoling.studio:' + workspace, work)
  const run = (queues.get(workspace) ?? Promise.resolve()).catch(() => {}).then(work)
  queues.set(workspace, run)
  const release = () => { if (queues.get(workspace) === run) queues.delete(workspace) }
  void run.then(release, release)
  return run
}

/** Never initialize, upgrade, change or delete an old database. */
export async function readLegacyStudio<T>(name: string, stores: string[], read: (tx: IDBTransaction) => () => T) {
  if (typeof indexedDB === 'undefined') return
  if (indexedDB.databases && !(await indexedDB.databases()).some(db => db.name === name)) return
  return new Promise<T | undefined>((resolve, reject) => {
    const open = indexedDB.open(name)
    open.onupgradeneeded = () => { open.transaction!.abort(); resolve(undefined) }
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      try {
        const tx = db.transaction(stores, 'readonly')
        const result = read(tx)
        tx.onabort = () => { db.close(); reject(new Error('无法读取旧工程，原记录已保留。')) }
        tx.oncomplete = () => {
          db.close()
          try { resolve(result()) } catch (error) { reject(error) }
        }
      } catch (error) { db.close(); reject(error) }
    }
  })
}

const mediaTypes = new Map(['png', 'jpg', 'webp', 'mp3', 'wav', 'ogg', 'm4a', 'mp4', 'webm']
  .map(ext => [ext, fileResourceMime(ext)] as const))
mediaTypes.set('avif', 'image/avif')
mediaTypes.set('ogv', 'video/ogg')
const handles = new WeakMap<Blob, { workspace: string; name: string }>()

export async function readStudioFile(files: StudioWorkspace, name: string, extension: string) {
  if (typeof name !== 'string' || !studioGeneratedName.test(name) || !name.endsWith('.' + extension)) throw new Error('工作区素材引用无效。')
  const file = await files.read(name)
  if (!file) throw new Error('缺少工作区文件 ' + name)
  return file
}

export async function loadStudioMedia(workspace: string, files: StudioWorkspace, name: string) {
  if (typeof name !== 'string') throw new Error('工作区素材引用无效。')
  const extension = name.split('.').pop()!
  const type = mediaTypes.get(extension)
  if (!type) throw new Error('工作区素材类型无效。')
  const file = await readStudioFile(files, name, extension)
  if (!file.size) throw new Error('工作区素材为空。')
  const blob = file.slice(0, file.size, type)
  handles.set(blob, { workspace, name })
  return blob
}

/** A replaced Blob gets a fresh name even when an imported project reuses an asset ID. */
export async function storeStudioMedia(workspace: string, files: StudioWorkspace, blob: Blob) {
  const known = handles.get(blob)
  if (known?.workspace === workspace) {
    const size = files.size ? await files.size(known.name) : (await files.read(known.name))?.size
    if (size === blob.size) return known.name
  }
  const extension = [...mediaTypes].find(([, type]) => type === blob.type)?.[0]
  if (!blob.size || !extension) throw new Error('工作区素材为空或类型不支持。')
  const name = crypto.randomUUID() + '.' + extension
  await files.write(name, blob)
  handles.set(blob, { workspace, name })
  return name
}

export async function writeStudioText(files: StudioWorkspace, text: string, extension: 'svg' | 'vtt') {
  const name = crypto.randomUUID() + '.' + extension
  await files.write(name, new Blob([text], { type: extension === 'svg' ? 'image/svg+xml' : 'text/vtt' }))
  return name
}

export async function publishStudio(files: StudioWorkspace, file: StudioManifest, manifest: FileReferences, prior?: FileReferences) {
  // New sidecars use fresh names. Failed publication leaves the previous draft intact.
  await files.write(file, new Blob([JSON.stringify(manifest)], { type: 'application/json' }))
  if (!files.removeGenerated || !prior) return
  try {
    const obsolete = references(prior)
    for (const name of references(manifest)) obsolete.delete(name)
    if (!obsolete.size) return
    // An image or recording can also be in use by another editor.
    for (const sibling of manifests) if (sibling !== file) {
      const other = await files.read(sibling)
      if (other) for (const name of references(JSON.parse(await other.text()))) obsolete.delete(name)
    }
    for (const name of obsolete) await files.removeGenerated(name)
  } catch {
    // A missing or unreadable sibling must not invalidate the published save.
  }
}

export type ClipTrim = {
  duration: number; trimStart: number; trimEnd: number
  rate?: number; volume?: number; muted?: boolean
}

export function trimClip<T extends ClipTrim>(clip: T): T {
  const { duration, trimStart, trimEnd } = clip
  if (![duration, trimStart, trimEnd].every(Number.isFinite) || trimStart < 0 || trimStart >= trimEnd || trimEnd > duration)
    throw new Error('裁剪区间须在原片时长内，且结束时间晚于开始时间。')
  if (clip.rate !== undefined && (!Number.isFinite(clip.rate) || clip.rate < .25 || clip.rate > 4))
    throw new Error('播放倍速须在 0.25 至 4 之间。')
  if (clip.volume !== undefined && (!Number.isFinite(clip.volume) || clip.volume < 0 || clip.volume > 1) ||
    clip.muted !== undefined && typeof clip.muted !== 'boolean') throw new Error('片段音量或静音设置无效。')
  return { ...clip }
}

/** Offset on the source clock, clip the intersections, then rebase to the cut. */
export function alignVtt(text: string, clip: ClipTrim, offsetSeconds = 0): string {
  const { trimStart, trimEnd, rate = 1 } = trimClip(clip)
  if (!Number.isFinite(offsetSeconds)) throw new Error('字幕偏移量无效。')
  const { cues } = readVtt(text)
  const stamp = (ms: number) => String(Math.floor(ms / 3600000)).padStart(2, '0') + ':' +
    new Date(ms % 3600000).toISOString().slice(14, 23)
  const lines = cues.flatMap(cue => {
    const start = Math.round(1000 * (Math.max(trimStart, cue.start + offsetSeconds) - trimStart) / rate)
    const end = Math.round(1000 * (Math.min(trimEnd, cue.end + offsetSeconds) - trimStart) / rate)
    return start < end ? [{ start, end, text: cue.text }] : []
  })
  return 'WEBVTT\n\n' + lines.sort((a, b) => a.start - b.start).map(cue =>
    stamp(cue.start) + ' --> ' + stamp(cue.end) + '\n' +
    cue.text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') + '\n\n').join('')
}

/** A standalone cut has no storyboard or video-only shot fields. Each exported
 * JSON file refers to the immutable original and a playable, rebased track. */
export async function writeStudioClip(workspace: string, files: StudioWorkspace, media: Blob,
  clip: ClipTrim, captions?: { vtt: string; offsetSeconds?: number }, draft?: { revision: string | null; name: string }) {
  if (!/^(audio|video)\//.test(media.type)) throw new Error('请选择音频或视频片段。')
  const previous = draft && await files.read('clip.json')
  const prior = previous && JSON.parse(await previous.text())
  if (draft && (prior?.revision ?? null) !== draft.revision) throw new Error('另一窗口已更新片段，未覆盖。请重新打开。')
  const { duration, trimStart, trimEnd, rate, volume, muted } = trimClip(clip)
  const vtt = captions && alignVtt(captions.vtt, clip, captions.offsetSeconds)
  const original = await storeStudioMedia(workspace, files, media)
  const subtitles = vtt && await writeStudioText(files, vtt, 'vtt')
  const sourceTrack = captions && { file: await writeStudioText(files, captions.vtt, 'vtt'),
    offsetSeconds: captions.offsetSeconds ?? 0 }
  const data = { original, duration, trimStart, trimEnd, rate, volume, muted, subtitles, sourceTrack }
  if (draft) {
    const manifest = { ...data, revision: crypto.randomUUID(), name: draft.name }
    await publishStudio(files, 'clip.json', manifest, prior)
    return manifest.revision
  }
  const name = crypto.randomUUID() + '.json'
  await files.write(name, new Blob([JSON.stringify(data)], { type: 'application/json' }))
  return name
}

export async function readStudioClip(workspace: string, files: StudioWorkspace, name: string) {
  return openClip(workspace, files, await readStudioFile(files, name, 'json'))
}

async function openClip(workspace: string, files: StudioWorkspace, file: Blob) {
  const data = JSON.parse(await file.text())
  const { duration, trimStart, trimEnd, rate, volume, muted } = data as ClipTrim
  const clip = trimClip({ duration, trimStart, trimEnd, rate, volume, muted })
  const media = await loadStudioMedia(workspace, files, data.original)
  if (!/^(audio|video)\//.test(media.type)) throw new Error('片段未指向音频或视频原件。')
  const vtt = data.subtitles === undefined ? undefined : await (await readStudioFile(files, data.subtitles, 'vtt')).text()
  const track = data.sourceTrack
  if (track !== undefined && !Number.isFinite(track?.offsetSeconds)) throw new Error('字幕偏移量无效。')
  const captions = track === undefined ? undefined : {
    vtt: await (await readStudioFile(files, track.file, 'vtt')).text(), offsetSeconds: track.offsetSeconds as number,
  }
  return { ...clip, media, playbackVtt: vtt, captions, revision: data.revision as string | undefined, name: data.name as string | undefined }
}

export function loadCurrentClip(workspace: string) {
  return withStudioWorkspace(workspace, undefined, async files => {
    const file = await files.read('clip.json')
    return file && openClip(workspace, files, file)
  })
}

export function saveCurrentClip(workspace: string, draft: ClipTrim & {
  media: Blob; name: string; revision: string | null; captions?: { vtt: string; offsetSeconds: number }
}) {
  return withStudioWorkspace(workspace, undefined, files =>
    writeStudioClip(workspace, files, draft.media, draft, draft.captions, draft))
}

type StoredShot = Omit<StoryShot, 'start' | 'end'> & { trimStart: number; trimEnd: number }
interface StoryManifest {
  revision: string
  story: Omit<Story, 'shots' | 'vttSources'> & { shots: StoredShot[] }
  media: Record<string, string>
  subtitles: string
  originals?: { name: string; file: string }[]
}

async function readManifest(files: StudioWorkspace): Promise<StoryManifest | undefined> {
  const file = await files.read('story.json')
  if (!file) return
  const data: StoryManifest = JSON.parse(await file.text())
  if (typeof data?.revision !== 'string' || !data.revision || !Array.isArray(data.story?.shots))
    throw new Error('分镜记录损坏，已保留原数据。')
  return data
}

async function writeStory(workspace: string, files: StudioWorkspace, next: StoryDraft, prior?: StoryManifest) {
  if (!next.revision || next.revision === prior?.revision) throw new Error('分镜保存版本无效。')
  const { story, media } = validateStory(next.story, next.media)
  const { shots, vttSources, ...metadata } = story
  const handles: Record<string, string> = {}
  for (const [id, blob] of media) handles[id] = await storeStudioMedia(workspace, files, blob)
  const originals = vttSources && await Promise.all(vttSources.map(async source =>
    ({ name: source.name, file: await writeStudioText(files, source.text, 'vtt') })))
  // Keep source-clock cues for lossless re-trimming. The plain .vtt is the playable cut.
  const visible = shots.some(s => s.caption.trim() || s.cues?.some(c => c.text.trim() &&
    Math.round((Math.min(c.end, s.end) - s.start) * 1000 / (s.rate ?? 1)) >
    Math.round((Math.max(c.start, s.start) - s.start) * 1000 / (s.rate ?? 1))))
  const subtitles = await writeStudioText(files, visible ? writeVtt(story) : 'WEBVTT\n\n', 'vtt')
  const data: StoryManifest = {
    revision: next.revision, media: handles, subtitles, originals,
    story: { ...metadata, shots: shots.map(({ start, end, ...shot }) => ({ ...shot, trimStart: start, trimEnd: end })) },
  }
  await publishStudio(files, 'story.json', data, prior)
  return data
}

async function importLegacy(workspace: string, files: StudioWorkspace) {
  const draft = await readLegacyStudio('guoling.studio.storyboard', ['projects', 'media'], tx => {
    const request = tx.objectStore('projects').get(workspace)
    const media = new Map<string, Blob>()
    request.onsuccess = () => {
      const old = request.result as { revision: string; story: Story } | undefined
      if (!old) return
      try {
        for (const id of new Set(old.story.shots.map(shot => shot.asset))) {
          const file = tx.objectStore('media').get([workspace, id])
          file.onsuccess = () => media.set(id, file.result)
        }
      } catch { tx.abort() }
    }
    return () => {
      const data = request.result
      if (data === undefined) return
      if (typeof data?.revision !== 'string' || !data.revision) throw new Error('旧分镜版本损坏，原记录已保留。')
      return { revision: data.revision, ...validateStory(data.story, media) }
    }
  })
  if (draft) return writeStory(workspace, files, draft)
}

export function migrateLegacyStory(workspace: string, files?: StudioWorkspace) {
  return withStudioWorkspace(workspace, files, async dir => !(await readManifest(dir)) && !!(await importLegacy(workspace, dir)))
}

export function readStoryDraft(workspace: string, files?: StudioWorkspace): Promise<StoryDraft> {
  return withStudioWorkspace(workspace, files, async dir => {
    const data = await readManifest(dir) ?? await importLegacy(workspace, dir)
    if (!data) return { revision: null, ...emptyStory() }
    const media = new Map<string, Blob>()
    const shots = data.story.shots.map(({ trimStart, trimEnd, ...shot }) => ({ ...shot, start: trimStart, end: trimEnd }))
    for (const id of new Set(shots.map(shot => shot.asset))) media.set(id, await loadStudioMedia(workspace, dir, data.media[id]))
    const vttSources = data.originals && await Promise.all(data.originals.map(async source =>
      ({ name: source.name, text: await (await readStudioFile(dir, source.file, 'vtt')).text() })))
    return { revision: data.revision, ...validateStory({ ...data.story, shots, ...(vttSources && { vttSources }) }, media) }
  })
}

export function saveStoryDraft(workspace: string, before: StoryDraft, next: StoryDraft, files?: StudioWorkspace) {
  return withStudioWorkspace(workspace, files, async dir => {
    const prior = await readManifest(dir) ?? await importLegacy(workspace, dir)
    if ((prior?.revision ?? null) !== before.revision) throw new Error('另一窗口已更新此工程。请先导出当前分镜，再重新打开。')
    await writeStory(workspace, dir, next, prior)
  })
}
