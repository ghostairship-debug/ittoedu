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
    let suffixes: string[] = []
    for (let depth = 1; depth <= maximum; depth++) {
      suffixes = directories.map(parts => parts.slice(-depth).join(' / ') || rootLabel)
      if (new Set(suffixes.map(value => value.toLocaleLowerCase())).size === indexes.length) break
    }
    const totals = new Map<string, number>(), used = new Map<string, number>()
    suffixes.forEach(value => totals.set(value.toLocaleLowerCase(), (totals.get(value.toLocaleLowerCase()) ?? 0) + 1))
    indexes.forEach((index, offset) => {
      const suffix = suffixes[offset]!, key = suffix.toLocaleLowerCase()
      const ordinal = (used.get(key) ?? 0) + 1; used.set(key, ordinal)
      labels[index] = `${suffix}${(totals.get(key) ?? 0) > 1 ? ` (${ordinal})` : ''}`
    })
  }
  return labels
}

export function distinguishTabNames(tabs: readonly NamedFile[]): string[] {
  const folders = distinguishFileFolders(tabs, '未保存')
  return tabs.map((tab, index) => folders[index] ? `${folders[index]} / ${tab.name}` : tab.name)
}
