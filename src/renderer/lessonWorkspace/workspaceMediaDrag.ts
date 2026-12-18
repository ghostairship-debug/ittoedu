import type { WorkspaceFilesAPI, WorkspaceListItem, ResolvedWorkspaceEntry, WorkspaceMediaFile } from '../../shared/workbench/workspaceFiles'
import { workspaceSourceName } from '../../shared/workbench/workspaceLinks'

/** File moves remain a separate tree operation. Neither drag format grants file access. */
export const WORKSPACE_ENTRIES_DRAG_TYPE = 'application/x-guoling-workspace-entries'
export const WORKSPACE_MEDIA_DRAG_TYPE = 'application/x-guoling-workspace-media'
export const WORKSPACE_IMAGE_DRAG_TYPE = 'application/x-guoling-workspace-image'

const MAX_DRAG_ENTRIES = 200
const MAX_MEDIA_ENTRIES = 200
const MAX_PAYLOAD_LENGTH = 64 * 1024

export type WorkspaceMediaKind = WorkspaceMediaFile['mediaKind'] | 'workbook' | 'original'
export type WorkspaceDropFile = WorkspaceMediaFile | (Omit<WorkspaceMediaFile, 'mediaKind' | 'mimeType'> & { mediaKind: 'workbook' })
export type WorkspaceMediaDrag = { version: 1; workspaceId: string; entryIds: string[] }
export type ResolvedWorkspaceMedia = ResolvedWorkspaceEntry & { kind: 'file'; mediaKind: WorkspaceMediaKind }
type AccessibleEntry = Extract<WorkspaceListItem, { status: 'accessible' }>

const mediaExtensions: Record<string, WorkspaceMediaKind> = {
  xlsx: 'workbook',
  png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', gif: 'image', svg: 'image',
  mp4: 'video', webm: 'video',
  mp3: 'audio', ogg: 'audio', wav: 'audio', m4a: 'audio',
}

export function workspaceMediaKind(name: string): WorkspaceMediaKind | null {
  const extension = /\.([^.\\/]+)$/.exec(name)?.[1]?.toLowerCase()
  return extension ? mediaExtensions[extension] ?? (workspaceSourceName(name) ? 'original' : null) : null
}

function validIds(value: unknown, maximum: number): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= maximum
    && value.every(id => typeof id === 'string' && id.length > 0 && id.length <= 256)
    && new Set(value).size === value.length
}

function validWorkspaceId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256
}

/** Source hints are for drop affordances only; target-side validation is authoritative. */
export function writeWorkspaceEntryDrag(dataTransfer: Pick<DataTransfer, 'setData' | 'effectAllowed'>, workspaceId: string, entries: readonly AccessibleEntry[]): void {
  if (!validWorkspaceId(workspaceId) || !validIds(entries.map(entry => entry.entryId), MAX_DRAG_ENTRIES)) return
  const ids = entries.map(entry => entry.entryId)
  dataTransfer.setData(WORKSPACE_ENTRIES_DRAG_TYPE, JSON.stringify({ workspaceId, ids }))
  if (ids.length <= MAX_MEDIA_ENTRIES && entries.every(entry => {
    const kind = entry.kind === 'file' && workspaceMediaKind(entry.name)
    return kind && (kind !== 'original' || entries.length === 1)
  })) {
    dataTransfer.setData(WORKSPACE_MEDIA_DRAG_TYPE, JSON.stringify({ version: 1, workspaceId, entryIds: ids } satisfies WorkspaceMediaDrag))
    if (entries.length === 1 && workspaceMediaKind(entries[0].name) === 'image') dataTransfer.setData(WORKSPACE_IMAGE_DRAG_TYPE, '1')
  }
  dataTransfer.effectAllowed = 'copyMove'
}

export function parseWorkspaceEntryDrag(raw: string): { workspaceId: string; ids: string[] } | null {
  if (!raw) return null
  if (raw.length > MAX_PAYLOAD_LENGTH) throw new Error('资源树拖拽数据无效')
  let value: unknown
  try { value = JSON.parse(raw) } catch { throw new Error('资源树拖拽数据无效') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('资源树拖拽数据无效')
  const data = value as Record<string, unknown>
  if (!validWorkspaceId(data.workspaceId) || !validIds(data.ids, MAX_DRAG_ENTRIES)) throw new Error('资源树拖拽数据无效')
  return { workspaceId: data.workspaceId, ids: data.ids }
}

export function parseWorkspaceMediaDrag(raw: string): WorkspaceMediaDrag | null {
  if (!raw) return null
  if (raw.length > MAX_PAYLOAD_LENGTH) throw new Error('媒体拖拽数据无效')
  let value: unknown
  try { value = JSON.parse(raw) } catch { throw new Error('媒体拖拽数据无效') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('媒体拖拽数据无效')
  const data = value as Record<string, unknown>
  if (data.version !== 1 || !validWorkspaceId(data.workspaceId) || !validIds(data.entryIds, MAX_MEDIA_ENTRIES)
    || Object.keys(data).some(key => !['version', 'workspaceId', 'entryIds'].includes(key))) throw new Error('媒体拖拽数据无效')
  return { version: 1, workspaceId: data.workspaceId, entryIds: data.entryIds }
}

/** Resolves fresh host handles; returned paths must still pass the normal media importer. */
export async function resolveWorkspaceMediaDrag(raw: string, directory: string, files: WorkspaceFilesAPI): Promise<ResolvedWorkspaceMedia[] | null> {
  const drag = parseWorkspaceMediaDrag(raw)
  if (!drag) return null
  const root = await files({ type: 'root', directory })
  if (drag.workspaceId !== root.workspaceId) throw new Error('媒体不属于当前工作空间')
  const resolved = await Promise.all(drag.entryIds.map(entryId => files({ type: 'resolve', workspaceId: root.workspaceId, entryId })))
  return resolved.map((entry, index) => {
    const mediaKind = workspaceMediaKind(entry.resolvedPath)
    if (entry.workspaceId !== root.workspaceId || entry.entryId !== drag.entryIds[index] || entry.kind !== 'file' || !mediaKind) {
      throw new Error('媒体文件已变化，请从资源管理器重新拖入')
    }
    return { ...entry, kind: 'file', mediaKind }
  })
}

/** Documents needing a page or link choice go to the same picker as the file tree. */
export async function readWorkspaceMediaDrag(raw: string, directory: string, files: WorkspaceFilesAPI,
  readWorkbook?: (path: string) => Promise<Uint8Array>): Promise<WorkspaceDropFile[] | ResolvedWorkspaceMedia | null> {
  const resolved = await resolveWorkspaceMediaDrag(raw, directory, files)
  if (!resolved) return null
  const original = resolved.find(entry => entry.mediaKind === 'original')
  if (original) {
    if (resolved.length > 1) throw new Error('请逐份选择需要展示的原件。')
    return original
  }
  const items = await Promise.all(resolved.map(async entry => {
    try {
      if (entry.mediaKind === 'workbook') {
        if (!readWorkbook) throw new Error('当前无法读取 XLSX 工作簿。')
        return { workspaceId: entry.workspaceId, entryId: entry.entryId, mediaKind: entry.mediaKind,
          name: entry.resolvedPath.split(/[\\/]/).at(-1)!, bytes: await readWorkbook(entry.resolvedPath) }
      }
      return await files({ type: 'read-media', workspaceId: entry.workspaceId, entryId: entry.entryId })
    } catch (error) {
      if (resolved.length === 1 || !(error instanceof Error)) throw error
      const name = entry.resolvedPath.split(/[\\/]/).at(-1)
      if (!name || error.message.includes(name)) throw error
      throw new Error(`“${name}”：${error.message}`, { cause: error })
    }
  }))
  return items.map((item, index) => {
    const expected = resolved[index]
    if (item.workspaceId !== expected.workspaceId || item.entryId !== expected.entryId || item.mediaKind !== expected.mediaKind
      || !ArrayBuffer.isView(item.bytes) || Object.prototype.toString.call(item.bytes) !== '[object Uint8Array]') {
      throw new Error('媒体文件已变化，请从资源管理器重新拖入')
    }
    return { ...item, bytes: Uint8Array.from(item.bytes) }
  })
}
