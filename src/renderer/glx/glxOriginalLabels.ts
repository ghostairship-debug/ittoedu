const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1)
// Web imports and their local dependencies share a generated web/<uuid>/ directory.
const webRoot = (path: string) => /^web\/[a-f0-9-]{36}\//i.exec(path)?.[0]

/** Keep the original path for commands. In the narrow layer list, show the
 * distinguishing folder first. In the delivery picker, lead with the filename. */
export function originalLabels(paths: readonly string[], order: 'path' | 'filename', pages: readonly { path: string }[] = []) {
  const counts = new Map<string, number>()
  for (const path of paths) {
    const key = basename(path).toLowerCase()
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const groups = new Map<string, number[]>()
  pages.forEach((page, index) => {
    const root = webRoot(page.path)
    if (!root) return
    const group = groups.get(root)
    if (group) group.push(index + 1)
    else groups.set(root, [index + 1])
  })
  return (path: string) => {
    const name = basename(path)
    if (path === name || counts.get(name.toLowerCase()) === 1) return name
    if (order === 'path') {
      const root = webRoot(path)
      if (!root) return path
      const group = groups.get(root)
      if (group) {
        const label = group.length > 2 ? group[0] + ' 页等' : group.join('、') + ' 页'
        return '第 ' + label + ' · ' + path.slice(root.length)
      }
    }
    return name + ' · ' + path.slice(0, path.lastIndexOf('/'))
  }
}
