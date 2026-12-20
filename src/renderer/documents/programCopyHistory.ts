import { localProgramVersion } from '../../core/course/embeddedProgram'
import { programMemberPath } from '../../core/course/embeddedProgramFiles'
import type { WorkspaceSourceLink } from '../../shared/contracts/component-platform/project'
import type { DocumentSnapshot } from '../../shared/workbench/document'
import { focusPathKey } from '../workbench/officeFocus'
import type { CapturedCourseTarget } from './CourseV10DocumentBridge'
import { programCopyFiles } from './programCopyFiles'

export type ProgramCopyOrigin = {
  key: [file: string, project: string, instance: string, entry: string]
  epoch: string
  revision: number
  saved: string | null
  source: string
}
type Edition = { revision: number; files: Map<string, Uint8Array> }
type Copy = ProgramCopyOrigin & { files: Map<string, Uint8Array | null>; editions?: Edition[] }

/** A Save As can have the same project, revision and instance IDs as its parent. */
function copyOrigin(target: CapturedCourseTarget, snapshot: DocumentSnapshot | null | undefined,
  id: string, entry: string, source: string): ProgramCopyOrigin {
  if (snapshot?.documentId !== target.documentId || snapshot.epoch !== target.epoch)
    throw new Error('原文档已关闭，请重新选择。')
  const { binding, epoch, revision } = snapshot
  const file = binding.kind === 'file' ? focusPathKey(binding.path) : target.documentId
  return { key: [file, target.project.id, id, entry], epoch, revision, saved: binding.kind === 'file' ? binding.version : null, source }
}

export function programCopyOrigin(target: CapturedCourseTarget, id: string, snapshot: DocumentSnapshot | null): ProgramCopyOrigin {
  const instance = target.project.instances[id]
  if (!instance) throw new Error('原文档已关闭，请重新选择。')
  const folder = instance.authoring?.programOriginal
  // localProgramVersion covers active imports only. Retained modules can
  // differ on two branches even when the current entry no longer imports them.
  const members = folder?.files.filter(member => programMemberPath(member.path))
    .map(({ path, assetId }) => [path, target.project.assets[assetId]?.programFileVersion])
  return copyOrigin(target, snapshot, id, folder?.entry ?? 'index.html',
    JSON.stringify([localProgramVersion(instance, target.resources.assets), members]))
}

function matches(a: Uint8Array | null | undefined, b: Uint8Array) {
  return a === b || !!a && a.length === b.length && a.every((byte, i) => byte === b[i])
}

// null means this path has more than one possible base (including absent).
export function commonCopyFiles(prior: Copy['files'] | undefined, files: Map<string, Uint8Array>) {
  const common: Copy['files'] = new Map(files)
  if (prior) for (const path of new Set([...prior.keys(), ...files.keys()])) {
    const a = prior.get(path), b = files.get(path)
    if (!b || !matches(a, b)) common.set(path, null)
  }
  return common
}

// Older desktop records may have discarded the differing files. Keep their
// ambiguity, but never offer an incomplete export as a specific edition.
export function recordCopy(origin: ProgramCopyOrigin, prior: Copy | undefined, files: Edition['files']): Copy {
  const common = commonCopyFiles(prior?.files, files)

  const copy: Copy = { ...origin, files: common }
  if (!prior || !origin.key[3] || ![...common.values()].includes(null)) return copy
  const editions = prior.editions ?? ([...prior.files.values()].includes(null)
    ? [] : [{ revision: prior.revision, files: prior.files as Edition['files'] }])
  // IndexedDB's structured clone can share unchanged members across editions.
  const shared = new Map(files)
  const last = editions[0]?.files
  for (const [path, bytes] of files) {
    const previous = last?.get(path)
    if (!previous || !matches(previous, bytes)) continue
    shared.set(path, previous)
    if (common.get(path)) common.set(path, previous)
  }
  const distinct = editions.filter(base => files.size !== base.files.size ||
    [...shared].some(([path, bytes]) => !matches(base.files.get(path), bytes)))
  copy.editions = [{ revision: origin.revision, files: shared }, ...distinct]
  return copy
}

// The delivered file can differ from the linked source or omit GLX field
// markers. Keep the actual file saved by the author.
export function officeCopyOrigin(target: CapturedCourseTarget, id: string, snapshot: DocumentSnapshot | null | undefined) {
  const asset = target.project.assets[id]
  const source = asset?.workbookVersion ?? asset?.officeVersion
  if (!source) throw new Error('请选择原来的 Office 原件。')
  const file = asset.workbookVersion ? 'workbook.xlsx' : /\.pptx$/i.test(asset.path) ? 'presentation.pptx' : 'document.docx'
  return { ...copyOrigin(target, snapshot, id, '', source), file }
}

// A webpage exposes its own aliases and subset, independently of other
// webpages reading the very same embedded file.
export function workbookDataOrigin(target: CapturedCourseTarget, id: string, assetId: string, snapshot: DocumentSnapshot | null) {
  const version = target.project.assets[assetId]?.workbookVersion
  if (!version) throw new Error('工作簿已移除，请重新选择。')
  return { ...copyOrigin(target, snapshot, id, 'workbook:' + assetId, version), file: 'workbook.json' }
}

export function designCopyOrigin(target: CapturedCourseTarget, id: string, snapshot: DocumentSnapshot | null | undefined) {
  const source = target.project.assets[id]?.designVersion
  if (!source) throw new Error('当前画板已经移除。')
  return { ...copyOrigin(target, snapshot, id, '', source), file: 'drawing.zip' }
}

export async function rememberOfficeCopy(origin: ReturnType<typeof officeCopyOrigin>, bytes: Uint8Array) {
  const key = JSON.stringify(origin.key)
  try {
    const copy = await localCopy(origin, new Map([[origin.file, bytes]]))
    failedCopies.delete(key)
    return !!copy?.files.get(origin.file)
  } catch {
    failedCopies.add(key)
    await localCopy(origin, null).catch(() => {})
    return false
  }
}

export async function officeCopyBase(origin: ReturnType<typeof officeCopyOrigin>) {
  if (failedCopies.has(JSON.stringify(origin.key))) return
  const copy = await localCopy(origin).catch(() => undefined)
  return copy?.files.get(origin.file) ?? undefined
}

// The linked external revision precedes GLX field repair. It is not the
// author's exported copy and needs only one slot, never a list of editions.
export async function linkedPresentationBase(target: CapturedCourseTarget, id: string, snapshot: DocumentSnapshot | undefined,
  link: WorkspaceSourceLink, bytes?: Uint8Array) {
  if (snapshot?.binding.kind !== 'file' || snapshot.epoch !== target.epoch || snapshot.documentId !== target.documentId) return
  const origin = copyOrigin(target, snapshot, id, '\0linked-pptx', link.version)
  const copy = await localCopy(origin, bytes && new Map([[link.path, bytes]]), true).catch(() => undefined)
  return copy?.source === link.version ? copy.files.get(link.path) ?? undefined : undefined
}

const failedCopies = new Set<string>()
function localCopy(origin: ProgramCopyOrigin, files?: Map<string, Uint8Array> | null, replace = false) {
  return new Promise<Copy | undefined>((resolve, reject) => {
    const open = indexedDB.open('guoling.programCopies', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('copies')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction('copies', files === undefined ? 'readonly' : 'readwrite')
      const store = tx.objectStore('copies')
      let result: Copy | undefined
      if (files === null) store.delete(origin.key)
      else if (files && replace) {
        result = { ...origin, files }
        store.put(result, origin.key)
      } else {
        const read = store.get(origin.key)
        read.onsuccess = () => {
          if (files) {
            result = recordCopy(origin, read.result, files)
            store.put(result, origin.key)
          } else result = read.result
        }
      }
      tx.oncomplete = () => resolve(result)
      tx.onabort = () => reject(tx.error)
      db.close()
    }
  })
}

/** Called only after the save dialog actually wrote the independent file. */
export async function rememberProgramCopy(target: CapturedCourseTarget, id: string, snapshot: DocumentSnapshot | null,
  exported: string | Uint8Array) {
  const instance = target.project.instances[id]
  if (!instance || instance.authoring?.programView || instance.authoring?.programLink) return ''
  let origin: ProgramCopyOrigin | undefined
  try {
    origin = programCopyOrigin(target, id, snapshot)
    const entry = origin.key[3]
    const files = typeof exported === 'string' ? new Map([[entry, new TextEncoder().encode(exported)]])
      : programCopyFiles(entry, '', exported)
    // Workbook snapshots and generated helpers are not editable members.
    const paths = new Set(instance.authoring?.programOriginal?.files.map(file => file.path) ?? [entry])
    for (const path of files.keys()) if (!paths.has(path)) files.delete(path)
    const copy = await localCopy(origin, files)
    failedCopies.delete(JSON.stringify(origin.key))
    return copy && [...copy.files.values()].includes(null)
      ? '已在本机记录本次取出版本，合回时可选择。' : '已在本机保留合回所需的源码。'
  } catch {
    // A previous delivery must not silently stand in for the failed one.
    if (origin) {
      failedCopies.add(JSON.stringify(origin.key))
      await localCopy(origin, null).catch(() => {})
    }
    return '本机未能记录取出稿，请保留这份文件用于合回。'
  }
}

export async function programCopyBase(origin: ProgramCopyOrigin, returned: Map<string, Uint8Array>, protectedPath?: string) {
  const copy = !failedCopies.has(JSON.stringify(origin.key)) && await localCopy(origin).catch(() => undefined)
  if (!copy || copy.epoch !== origin.epoch && (!origin.saved || origin.saved !== copy.saved) && copy.source !== origin.source)
    return
  const ambiguous = [...returned.keys()].some(path =>
    copy.files.get(path) === null && path.toLowerCase() !== protectedPath?.toLowerCase())
  if (ambiguous) return { files: copy.files, editions: copy.editions ?? [] }
  return { files: copy.files, revision: copy.revision }
}
