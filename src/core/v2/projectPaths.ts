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

/** Keep the exact spelling for I/O. Reject duplicate files and file-as-folder aliases. */
export function sourceIndex(paths: Iterable<string>) {
  const files = new Map<string, string>()
  const folders = new Map<string, string>()
  for (const path of paths) {
    assertSourcePath(path)
    const key = pathKey(path)
    if (files.has(key) || folders.has(key)) throw new Error('source-exists: ' + path)
    for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) {
      const folder = path.slice(0, i)
      const parent = pathKey(folder)
      if (files.has(parent) || (folders.has(parent) && folders.get(parent) !== folder))
        throw new Error('source-exists: ' + path)
      folders.set(parent, folder)
    }
    files.set(key, path)
  }
  return (path: string) => {
    assertSourcePath(path)
    const actual = files.get(pathKey(path))
    if (!actual) throw new Error('missing-source: ' + path)
    return actual
  }
}
