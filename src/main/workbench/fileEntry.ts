import { promises as fs } from 'node:fs'
import path from 'node:path'

// Keys belong to resolved directory entries, not to lowercased names, file
// contents or inodes (two hard links are still two selectable entries).
export function fileEntryKey(filename: string): string {
  return path.resolve(filename)
}

/** The right side is the actual spelling on disk. A prior binding may still
 * open it after an external change of case. Never infer this from case alone. */
export async function refersToFileEntry(filename: string, resolvedPath: string, reserveVacant = false): Promise<boolean> {
  if (filename === resolvedPath) return true
  if (process.platform !== 'win32' || filename.toLowerCase() !== resolvedPath.toLowerCase()) return false
  try { return (await fs.lstat(filename)).isFile() && await fs.realpath(filename) === resolvedPath }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  // A missing draft still reserves its name for writes. Never use this
  // fallback to supply content or to identify an existing file.
  if (!reserveVacant) return false
  try { await fs.lstat(resolvedPath); return false }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true; throw error }
}

/** Recover an earlier spelling without following a replacement or a symlink. */
export async function currentFileSpelling(filename: string): Promise<string> {
  if (process.platform !== 'win32') return filename
  try {
    const resolved = await fs.realpath(filename)
    if (await refersToFileEntry(filename, resolved)) return resolved
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  return filename
}

/** Resolve the parent of a new target, preserving the exact requested leaf.
 * An existing regular file uses the same spelling as Open. Never follow a
 * leaf symlink and turn an attempt to replace it into a write to its referent. */
export async function saveTargetPath(filename: string): Promise<string> {
  const parent = await fs.realpath(path.dirname(filename))
  const target = path.join(parent, path.basename(filename))
  if (process.platform !== 'win32') return target
  try {
    const stat = await fs.lstat(target)
    if (stat.isSymbolicLink()) throw new Error('保存目标不能是符号链接')
    if (stat.isFile()) {
      const resolved = await fs.realpath(target)
      if (path.dirname(resolved) !== parent) throw new Error('保存目标位置已改变，请重新选择')
      return resolved
    }
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  return target
}
