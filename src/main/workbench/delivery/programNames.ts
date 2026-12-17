import { readdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { isInsideRoot } from '../../../shared/workbench/executionPermission'

/** Advisory naming only. The ordinary save/export owners still authorize and publish. */
export async function availableProgramNames(workspace: string, saveAs?: string, offline?: string, source?: string) {
  const names = [saveAs, offline].filter((item): item is string => !!item)
  const existing = new Set<string>()
  const key = (filename: string) => path.resolve(workspace, filename).toLowerCase()
  if (source) existing.add(key(source))
  const directories = [...new Set(names.map(filename => path.dirname(path.resolve(workspace, filename))))]
  const root = await realpath(workspace)
  await Promise.all(directories.map(async directory => {
    try {
      const resolved = await realpath(directory)
      if (!isInsideRoot(root, resolved)) throw new Error('交付目录不在当前工作空间内。')
      for (const name of await readdir(resolved)) existing.add(key(path.join(directory, name)))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }))
  // A same-stem author/reader pair travels together, even when only one name is taken.
  let suffix = 1
  const candidate = (name: string) => suffix === 1 ? name : name.replace(/\.[^.]+$/, '-' + suffix + '$&')
  while (names.some(name => existing.has(key(candidate(name))))) suffix++
  return { saveAs: saveAs && candidate(saveAs), offline: offline && candidate(offline) }
}
