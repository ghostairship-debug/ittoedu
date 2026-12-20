import { localProgramVersion } from '../../core/course/embeddedProgram'
import { programMemberPath } from '../../core/course/embeddedProgramFiles'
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
type Copy = ProgramCopyOrigin & { files: Map<string, Uint8Array | null> }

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

// Keep only mergeable content in this desktop profile. Repeated identical exports
// share one base. Distinct versions have no common base for that member.
export function commonCopyFiles(prior: Copy['files'] | undefined, files: Map<string, Uint8Array>) {
  const common: Copy['files'] = new Map(files)
  if (prior) for (const path of new Set([...prior.keys(), ...files.keys()])) {
    const a = prior.get(path), b = files.get(path)
    if (!a || !b || a.length !== b.length || !a.every((byte, i) => byte === b[i])) common.set(path, null)
  }
  return common
}

// The independent Word file lacks the GLX's field markers. Save the actual
// delivered file, not a later projection of the embedded asset.
const wordFile = 'document.docx'
export function wordCopyOrigin(target: CapturedCourseTarget, id: string, snapshot: DocumentSnapshot | null | undefined) {
  const source = target.project.assets[id]?.officeVersion
  if (!source) throw new Error('请选择原来的 Word 原件。')
  return copyOrigin(target, snapshot, id, '', source)
}

export async function rememberWordCopy(origin: ProgramCopyOrigin, bytes: Uint8Array) {
  const key = JSON.stringify(origin.key)
  try {
    const copy = await localCopy(origin, new Map([[wordFile, bytes]]))
    failedCopies.delete(key)
    return !!copy?.files.get(wordFile)
  } catch {
    failedCopies.add(key)
    await localCopy(origin, null).catch(() => {})
    return false
  }
}

export async function wordCopyBase(origin: ProgramCopyOrigin) {
  if (failedCopies.has(JSON.stringify(origin.key))) return
  const copy = await localCopy(origin).catch(() => undefined)
  return copy?.files.get(wordFile) ?? undefined
}

const failedCopies = new Set<string>()
function localCopy(origin: ProgramCopyOrigin, files?: Map<string, Uint8Array> | null) {
  return new Promise<Copy | undefined>((resolve, reject) => {
    const open = indexedDB.open('guoling.programCopies', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('copies')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction('copies', files === undefined ? 'readonly' : 'readwrite')
      const store = tx.objectStore('copies'), read = store.get(origin.key)
      let result: Copy | undefined
      read.onsuccess = () => {
        if (files === null) store.delete(origin.key)
        else if (files) {
          result = { ...origin, files: commonCopyFiles(read.result?.files, files) }
          store.put(result, origin.key)
        } else result = read.result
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
      ? '有文件曾取出不同版本，请保留这份文件用于合回。' : '已在本机保留合回所需的源码。'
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
    throw new Error('未找到对应的本机取出稿，请补选取出时的文件。')
  const files = new Map<string, Uint8Array>()
  for (const path of returned.keys()) {
    const base = copy.files.get(path)
    if (base === null && path.toLowerCase() !== protectedPath?.toLowerCase())
      throw new Error('「' + path + '」有不同的取出版本，请补选本次改动所用的取出稿。')
    if (base) files.set(path, base)
  }
  return { files, revision: copy.revision }
}
