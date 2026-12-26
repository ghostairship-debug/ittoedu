interface NamedFile { name: string; path: string; replyTitle?: string }

/** Give colliding basenames the shortest directory suffix that identifies each file. */
export function distinguishFileFolders(files: readonly NamedFile[], rootLabel: string): string[] {
  const labels = files.map(() => '')
  const groups = new Map<string, number[]>()
  files.forEach((file, index) => {
    const key = file.name.toLocaleLowerCase()
    const group = groups.get(key)
    if (group) group.push(index)
    else groups.set(key, [index])
  })
  for (const indexes of groups.values()) {
    if (indexes.length < 2) continue
    const directories = indexes.map(index => {
      const { path, replyTitle } = files[index]!
      if (!path && replyTitle) return [replyTitle]
      return path.replace(/\\/g, '/').split('/').filter(Boolean).slice(0, -1)
    })
    const maximum = Math.max(1, ...directories.map(parts => parts.length))
    const totals = new Map<string, number>(), used = new Map<string, number>()
    let suffixes: string[] = []
    for (let depth = 1; depth <= maximum; depth++) {
      // Once a short suffix identifies this item, keep it even if other pairs
      // need more ancestors. The first segment is the one shown in narrow rows.
      suffixes = directories.map((parts, index) => {
        const current = suffixes[index]
        if (current && totals.get(current.toLocaleLowerCase()) === 1) return current
        return parts.slice(-depth).join(' / ') || rootLabel
      })
      totals.clear()
      suffixes.forEach(value => totals.set(value.toLocaleLowerCase(), (totals.get(value.toLocaleLowerCase()) ?? 0) + 1))
      if (totals.size === indexes.length) break
    }
    indexes.forEach((index, offset) => {
      const suffix = suffixes[offset]!, key = suffix.toLocaleLowerCase()
      const ordinal = (used.get(key) ?? 0) + 1; used.set(key, ordinal)
      labels[index] = `${suffix}${(totals.get(key) ?? 0) > 1 ? ` (${ordinal})` : ''}`
    })
  }
  return labels
}

export function distinguishTabNames(tabs: readonly NamedFile[], rootLabel = '未保存'): string[] {
  const folders = distinguishFileFolders(tabs, rootLabel)
  return tabs.map((tab, index) => folders[index] ? `${folders[index]} / ${tab.name}` : tab.name)
}

export function recentWorkspaceLabels(paths: readonly string[]) {
  const directories = paths.map(path => ({ path, name: path.replace(/[\\/]$/, '').split(/[\\/]/).pop() || path }))
  const labels = distinguishTabNames(directories, '根目录')
  return directories.map((directory, i) => ({ ...directory, label: labels[i]! }))
}
