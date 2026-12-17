import { createHash } from 'node:crypto'
import type { WorkspaceProgramOriginal } from '../../../shared/workbench/workspaceLinks'
import { validateWorkspaceEntryName } from '../WorkspaceFiles'

/** The revision describes the original program, not its compiled HTML, disk
 * location or Git metadata. Lengths frame arbitrary binary contents. */
export function programVersion(entry: Uint8Array, siblings: ReadonlyMap<string, Uint8Array>) {
  const hash = createHash('sha256')
  const add = (name: string, bytes: Uint8Array) => hash.update(JSON.stringify([name, bytes.byteLength])).update(bytes)
  add('', entry)
  for (const name of [...siblings.keys()].sort()) add(name, siblings.get(name)!)
  return hash.digest('hex')
}

function checkPart(name: string) {
  validateWorkspaceEntryName(name)
  if (name.toLowerCase() === '.git') throw new Error('网页原稿不能包含 Git 目录。')
}

/** The closure keys are file names already resolved against the HTML, not URLs.
 * Keep enough ancestors for every ../, even if it descends into the same folder again. */
export function captureProgramOriginal(entry: string, entryBytes: Uint8Array,
  siblingFiles: ReadonlyMap<string, Uint8Array>): WorkspaceProgramOriginal {
  if (!/\.html?$/i.test(entry)) throw new Error('请选择 HTML 入口文件。')
  const parts = entry.split('/')
  parts.forEach(checkPart)
  const base = parts.slice(0, -1)
  let root = base.length
  const files = new Map<string, { path: string; bytes: Uint8Array }>()
  const folders = new Set<string>()
  function add(path: string, bytes: Uint8Array) {
    const key = path.toLowerCase()
    const existing = files.get(key)
    if (existing && Buffer.compare(existing.bytes, bytes) === 0) return
    if (existing || folders.has(key)) throw new Error(`网页原稿路径冲突「${path}」。`)
    for (let end = key.indexOf('/'); end >= 0; end = key.indexOf('/', end + 1)) {
      const folder = key.slice(0, end)
      if (files.has(folder)) throw new Error(`网页原稿路径冲突「${path}」。`)
      folders.add(folder)
    }
    files.set(key, { path, bytes })
  }
  add(entry, entryBytes)
  for (const [name, bytes] of siblingFiles) {
    const path = [...base], directories = name.split('/')
    const file = directories.pop()!
    for (const part of directories) {
      if (part === '.') continue
      if (part === '..') {
        if (!path.length) throw new Error('网页原稿引用超出工作空间。')
        path.pop()
        root = Math.min(root, path.length)
      } else {
        checkPart(part)
        path.push(part)
      }
    }
    checkPart(file)
    path.push(file)
    add(path.join('/'), bytes)
  }
  const start = root ? base.slice(0, root).join('/').length + 1 : 0
  return { entry: entry.slice(start), files: [...files.values()].map(({ path, bytes }) => ({ path: path.slice(start), bytes })) }
}
