const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1)

/** Keep the original path for commands. In the narrow layer list, show the
 * distinguishing folder first. In the delivery picker, lead with the filename. */
export function originalLabels(paths: readonly string[], order: 'path' | 'filename') {
  const counts = new Map<string, number>()
  for (const path of paths) {
    const key = basename(path).toLowerCase()
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return (path: string) => {
    const name = basename(path)
    if (path === name || counts.get(name.toLowerCase()) === 1) return name
    return order === 'path' ? path : name + ' · ' + path.slice(0, path.lastIndexOf('/'))
  }
}
