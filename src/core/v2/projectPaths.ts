// Logical names always use '/', including on Windows. Never URL-decode a validated name.
export function pathKey(path: string) {
  return path.normalize('NFC').toUpperCase().normalize('NFC')
}

const device = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[\d¹²³])(?: *\.|$)/i

export function isSourcePath(path: string) {
  return !/[\\:*?"<>|\x00-\x1f]/.test(path) && path.split('/').every(part =>
    part.length > 0 && !/[ .]$/.test(part) && !device.test(part)
    && pathKey(part) !== '.GUOLING' && part !== '__proto__')
}

export function assertSourcePath(path: string) {
  if (!isSourcePath(path)) throw new Error('invalid-source-path: ' + path)
}

/** Keep the original diagnostics, but allow a merge to identify the two sources
 * even when the collision is between a file and an implicit directory. */
export class SourcePathError extends Error {
  constructor(readonly reason: 'source-exists' | 'missing-source', readonly path: string, readonly otherPath?: string) {
    super(reason + ': ' + path)
  }
}

/** Keep the exact spelling for I/O. Reject duplicate files and file-as-folder aliases. */
export function sourceIndex(paths: Iterable<string>) {
  const files = new Map<string, string>()
  // Keep one actual file under each directory for conflict recovery.
  const folders = new Map<string, string>()
  for (const path of paths) {
    assertSourcePath(path)
    const key = pathKey(path)
    const existing = files.get(key) ?? folders.get(key)
    if (existing) throw new SourcePathError('source-exists', path, existing)
    for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) {
      const folder = path.slice(0, i)
      const parent = pathKey(folder)
      const file = files.get(parent), child = folders.get(parent)
      if (file || child && !child.startsWith(folder + '/'))
        throw new SourcePathError('source-exists', path, file ?? child)
      folders.set(parent, path)
    }
    files.set(key, path)
  }
  return (path: string) => {
    assertSourcePath(path)
    const actual = files.get(pathKey(path))
    if (!actual) throw new SourcePathError('missing-source', path)
    return actual
  }
}
