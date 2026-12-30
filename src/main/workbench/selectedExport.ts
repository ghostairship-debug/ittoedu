import { promises as fs } from 'node:fs'
import path from 'node:path'
import { documentFileStamp } from './documentJournal'
import { publishNewFile } from './publishNewFile'

const exportWrites = new Map<string, Promise<unknown>>()
export function serializeExport<T>(filename: string, work: () => Promise<T>): Promise<T> {
  const key = process.platform === 'win32' ? path.resolve(filename).toLowerCase() : path.resolve(filename)
  const next = (exportWrites.get(key) ?? Promise.resolve()).catch(() => undefined).then(work)
  exportWrites.set(key, next)
  void next.finally(() => { if (exportWrites.get(key) === next) exportWrites.delete(key) }).catch(() => undefined)
  return next
}

async function exportStamp(target: string) {
  try {
    const stat = await fs.lstat(target, { bigint: true })
    return stat.isFile() ? documentFileStamp(stat) : null
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

/** The picker can only confirm replacement at the exact path it returned. */
export async function selectedExportStamp(target: string, pickedPath = target) {
  if (pickedPath !== target) return
  const stamp = await exportStamp(target)
  if (stamp === null) throw new Error('导出目标不是普通文件，请另选保存位置。')
  return stamp
}

/** Only serialize the final check and publication, not encoding or staging. */
export function publishSelectedExport(candidate: string, target: string, selected: string | undefined, signal?: AbortSignal) {
  return serializeExport(target, async () => {
    signal?.throwIfAborted()
    if (selected === undefined) return publishNewFile(candidate, target)
    if (await exportStamp(target) !== selected)
      throw Object.assign(new Error('导出期间目标文件发生变化，未覆盖。'), { code: 'EEXIST' })
    signal?.throwIfAborted()
    await fs.rename(candidate, target)
  })
}
