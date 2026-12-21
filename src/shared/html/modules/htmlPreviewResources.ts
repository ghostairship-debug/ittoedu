import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'

function isContainedPath(root: string, target: string) {
  const relative = path.relative(root, target)
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

/** A mapped location is usable only for the exact file served under the preview root. */
export async function resolveModuleSourceFile(root: string, name: string): Promise<string | null> {
  if (!root) return null
  const target = path.resolve(root, ...name.split('/'))
  if (!isContainedPath(root, target)) return null
  try {
    const file = await realpath(target)
    if (!isContainedPath(root, file) || path.relative(root, file).split(path.sep).join('/') !== name) return null
    return (await stat(file)).isFile() ? file : null
  } catch { return null }
}
