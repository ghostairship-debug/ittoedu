import { backgroundForPage, blocksForPage, blockVisibleForReader, pageBackground, type ProjectData } from '../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import { pathKey } from '../../core/v2/projectPaths'
import { documentSourceEdits, documentSourceReplacement } from '../../shared/document/sourceMerge'
import { decodeHtmlEntities } from '../../shared/html/htmlSourceScanner'
import { resolveGlxNavigation } from './glxNavigation'
import { encodeValue, searchSource, type SearchField, type SearchKind } from './glxSearchSource'

export type GlxSearchTarget = { path: string; pageId?: string; blockId?: string; from?: number; to?: number; cell?: string; sheet?: string }
export type GlxSearchChange = { path: string; before: string; after: string }
type Place = { pageId: string; blockId?: string; title: string; hidden?: boolean; locked?: boolean; global?: boolean }
type Entry = SearchField & { path: string; uses: Place[]; background?: 'page' | 'project' }
export type SearchHistory = { path: string; revision: number; value: string; from: number; to: number }
export type SearchMatch = Entry & {
  key: string; places: Place[]; extra: number; shared: boolean; reason?: string; at: number; length: number
}

/** Keep a bounded in-memory record of changed excerpts, never full old projects.
 * An older location is only reused if the source still has the same revision. */
export function priorText(before: ProjectData, current: ProjectData, revision: number) {
  const entries: SearchHistory[] = []
  for (const [path, text] of Object.entries(current.files)) {
    const old = before.files[path]
    if (typeof text !== 'string' || typeof old !== 'string' || text === old) continue
    const edits = text.length + old.length > 300_000 ? [documentSourceReplacement(old, text)!] : documentSourceEdits(old, text)
    let offset = 0
    for (const edit of edits) {
      const from = edit.from + offset, to = from + edit.text.length
      offset += edit.text.length - (edit.to - edit.from)
      if (edit.to === edit.from) continue
      const value = decodeHtmlEntities(old.slice(Math.max(0, edit.from - 36), Math.min(edit.to + 36, edit.from + 220)))
      entries.push({ path, value, from, to, revision })
      if (entries.length >= 80) return entries
    }
  }
  return entries
}

function localPath(path: string, ref: string) {
  try {
    const parts = path.split('/').slice(0, -1)
    for (const segment of decodeURIComponent(ref.split(/[?#]/)[0]).split('/')) {
      if (segment === '..') { if (!parts.pop()) return }
      else if (segment && segment !== '.') parts.push(segment)
    }
    return pathKey(parts.join('/'))
  } catch { return }
}

export function searchIndex(project: ProjectData, large: boolean, history: SearchHistory[], revision: number) {
  const entries: Entry[] = [], deferred: string[] = []
  const files = [...new Set([...Object.keys(project.files), ...project.manifest.media ?? []])]
  const names = new Map(files.map(path => [pathKey(path), path]))
  const placements = new Map<string, Place[]>()
  const inherited: Place[] = []
  const queue: { path: string; use: Place }[] = []
  const seen = new Map<string, Place>()
  const record = (path: string, place: Place) => {
    const key = JSON.stringify([path, place.pageId, place.blockId])
    const existing = seen.get(key)
    if (existing) {
      // A visible and a hidden branch can share a dependency. If a later
      // path is more restrictive, propagate that restriction once as well.
      if (place.hidden && !existing.hidden) {
        existing.hidden = true
        queue.push({ path, use: existing })
      }
      return
    }
    const use = { ...place }
    seen.set(key, use)
    const uses = placements.get(path) ?? []
    uses.push(use)
    placements.set(path, uses)
    queue.push({ path, use })
  }
  for (const [i, page] of project.deck.pages.entries()) {
    const title = (i + 1) + ' · ' + page.title, place = { pageId: page.id, title }
    record(page.path, place)
    const picture = backgroundForPage(project, page).image
    if (picture) record(picture, { ...place, title: title + ' · 背景图' })
    if (page.background?.color) entries.push({ kind: 'color', label: '页面背景', value: page.background.color,
      path: page.path, background: 'page', edit: 'color', uses: [place] })
    else inherited.push({ ...place, global: true })
    entries.push({ kind: 'page', value: page.title, label: [...page.chapterPath ?? [page.chapter], '页面'].filter(Boolean).join(' · '),
      path: page.path, uses: [place] })
    const initial = project.canvas.states.find(s => s.pageId === page.id && s.initial)
    for (const block of blocksForPage(project, page.id)) {
      const use = { ...place, blockId: block.id, locked: block.locked, hidden: block.hidden || !blockVisibleForReader(block, initial),
        global: !!block.global, title: title + ' · ' + (block.name || block.id) }
      record(block.path, use)
      if (block.name) entries.push({ kind: 'page', value: block.name, label: '图层', path: block.path, uses: [use] })
    }
  }
  if (project.deck.background?.color) entries.push({ kind: 'color', label: '工程背景', value: project.deck.background.color,
    path: project.deck.pages.find(p => p.id === inherited[0]?.pageId)?.path ?? project.manifest.entry,
    background: 'project', edit: 'color', uses: inherited })
  const parsed = new Map<string, ReturnType<typeof searchSource>>()
  const dependencies = new Map<string, { path: string; hidden: boolean }[]>()
  for (const path of files) {
    const source = project.files[path]
    if (typeof source !== 'string') continue
    const refsOnly = !large && source.length > 300_000
    if (refsOnly) deferred.push(path)
    const links = new Set(project.bindings.links.filter(link => link.to.path === path).map(link => link.to.field))
    const result = searchSource(path, source, links, refsOnly)
    parsed.set(path, result)
    dependencies.set(path, result.refs.flatMap(({ ref, hidden }) => {
      const file = names.get(localPath(path, ref) ?? '')
      return file && file !== path ? [{ path: file, hidden }] : []
    }))
  }
  // Walk from actual hosts only after all edges are known. Keep the original
  // page and placement through nested frames, diamonds and circular imports.
  for (const { path, use } of queue) {
    for (const child of dependencies.get(path) ?? [])
      record(child.path, child.hidden ? { ...use, hidden: true } : use)
  }
  for (const path of files) {
    const uses = placements.get(path) ?? []
    entries.push({ kind: 'file', label: uses.length ? '原件' : '工程文件', value: path, path, uses })
    const result = parsed.get(path)
    if (!result) continue
    for (const field of result.fields) entries.push({ ...field, path, uses })
    for (const action of result.actions) {
      const target = project.deck.pages.find(p => p.id === action.target)
      entries.push({ ...action, path, uses, kind: 'program', label: '固定跳转', value: target?.title ?? action.target })
      if (!target) entries.push({ ...action, path, uses, kind: 'issue', issue: 'error',
        label: '找不到目标页「' + action.target + '」', value: '选择原件上的互动对象，重新指定页面。' })
    }
    for (const use of uses) for (const outlet of result.outlets) {
      if (!resolveGlxNavigation(project, use.pageId, undefined, { outlet }, use.blockId))
        entries.push({ path, uses: [use], kind: 'issue', label: '出口「' + outlet + '」在初始画面没有可用目标',
          issue: 'error', value: '在该放置的互动中检查出口去向和镜头目标的显隐。' })
    }
  }
  for (const { from, to } of project.bindings.links) {
    entries.push({ kind: 'data', value: [from.path, from.sheet, from.field].filter(Boolean).join(' · '),
      label: '联动至 ' + to.path + ' · ' + to.field, path: from.path, cell: from.field, sheet: from.sheet, uses: placements.get(from.path) ?? [] })
  }
  for (const item of project.bindings.publicCells ?? []) {
    for (const cell of item.cells) entries.push({ kind: 'data', value: item.sheet + ' · ' + cell,
      label: '公开读数', path: item.path, cell, sheet: item.sheet, uses: placements.get(item.path) ?? [] })
  }
  for (const trial of project.bindings.trials ?? []) {
    entries.push({ kind: 'data', value: trial.sheet + ' · ' + trial.input + ' → ' + trial.outputs.join('、'),
      label: '试算', path: trial.path, cell: trial.input, sheet: trial.sheet, uses: placements.get(trial.path) ?? [] })
  }
  for (const item of history) if (names.has(pathKey(item.path))) {
    entries.push({ kind: 'change', label: '本次打开期间 · 改前值', value: item.value, path: item.path,
      ...(revision === item.revision && { from: item.from, to: item.to }), uses: placements.get(item.path) ?? [] })
  }
  return { entries, deferred }
}

export type SearchFilter = {
  query: string; kind: SearchKind | 'all'; pages?: readonly string[]; shared: boolean; exact?: boolean
}

/** Expand repeated words, not repeated placements. Each result owns one
 * occurrence in one physical source. The author sees every affected use. */
export function searchMatches(entries: Entry[], filter: SearchFilter) {
  const rows: SearchMatch[] = []
  const literal = filter.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = literal && new RegExp(literal, 'giu')
  for (const [index, entry] of entries.entries()) {
    const { value, kind, uses } = entry
    if (filter.kind === 'all' ? kind === 'issue' : kind !== filter.kind) continue
    const places = filter.pages ? uses.filter(use => filter.pages!.includes(use.pageId)) : uses
    if (filter.pages && !places.length) continue
    const shared = uses.length > 1 || uses.some(p => p.global)
    const reason = !entry.edit ? undefined : uses.some(p => p.locked) ? '包含锁定放置'
      : shared && !filter.shared ? '启用共用原件后可改'
      : kind === 'text' && !filter.query ? '输入要替换的文字' : undefined
    const push = (at: number, length: number, labelOnly = false) => {
      rows.push({ ...entry, key: index + ':' + at, places, extra: uses.length - places.length, shared, at, length,
        hidden: entry.hidden || uses.some(p => p.hidden), reason: labelOnly ? '只匹配说明' : reason })
    }
    if (filter.exact && pattern) { if (value === filter.query) push(0, value.length) }
    else if (!pattern) push(0, value.length)
    else if (kind === 'text') {
      for (const match of value.matchAll(pattern)) push(match.index!, match[0].length)
    } else if (value.search(pattern) !== -1) push(0, value.length)
    else if (entry.label.search(pattern) !== -1) push(0, value.length, true)
  }
  return rows
}

export function searchChanges(project: ProjectData, matches: SearchMatch[], replacement: string) {
  const groups = new Map<string, Map<number, SearchMatch[]>>()
  for (const row of matches) {
    if (row.reason || !row.edit || row.from === undefined || row.to === undefined) throw new Error('选中内容不可批改。')
    const fields = groups.get(row.path) ?? new Map<number, SearchMatch[]>()
    const hits = fields.get(row.from) ?? []
    hits.push(row)
    fields.set(row.from, hits)
    groups.set(row.path, fields)
  }
  const changes: GlxSearchChange[] = []
  for (const [path, fields] of groups) {
    const before = project.files[path]
    if (typeof before !== 'string') throw new Error('原件已变化，请重新查找。')
    let after = '', cursor = 0
    for (const [from, rows] of [...fields].sort(([a], [b]) => a - b)) {
      const first = rows[0]
      if (from < cursor) throw new Error('选中的范围重叠，请重新选择。')
      let value = '', start = 0
      for (const { at, length } of rows.sort((a, b) => a.at - b.at)) {
        if (at < start) throw new Error('同一位置只需选择一次。')
        value += first.value.slice(start, at) + replacement
        start = at + length
      }
      after += before.slice(cursor, from) + encodeValue(first, value + first.value.slice(start))
      cursor = first.to!
    }
    after += before.slice(cursor)
    if (before !== after) changes.push({ path, before, after })
  }
  return changes
}

/** Page backgrounds have a separate edit owner. Send these operations with
 * the source changes in the same desktop transaction, preserving image fills. */
export function backgroundChanges(project: ProjectData, matches: SearchMatch[], replacement: string) {
  const operations: ProjectEditInput['operations'] = []
  for (const row of matches) {
    if (!row.background || row.reason || row.value === replacement) continue
    const page = project.deck.pages.find(p => p.id === row.uses[0]?.pageId) ?? project.deck.pages[0]
    const shared = row.background === 'project'
    const next = pageBackground.safeParse({ ...(shared ? project.deck.background : page.background), color: replacement.trim() })
    if (!next.success) throw new Error('背景色需要十六进制颜色，如 #147766。')
    operations.push({ op: 'page.update', pageId: page.id, patch: shared ? {} : { background: next.data },
      ...(shared && { projectBackground: next.data }) })
  }
  return operations
}
