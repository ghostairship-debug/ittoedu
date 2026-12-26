import { backgroundLayers, blocksForPage, blockVisibleForReader, pageBackground, type BackgroundScope, type ProjectData } from '../../core/v2/guolingProject'
import { assignedBackground, editBackground } from '../../core/v2/glxBackground'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import { pathKey } from '../../core/v2/projectPaths'
import { textTarget } from '../../core/v2/guolingLinkageTargets'
import { moduleFileExtensions } from '../../shared/html/modules/modulePath'
import { documentSourceEdits, documentSourceReplacement } from '../../shared/document/sourceMerge'
import { decodeHtmlEntities, indexHtmlElements } from '../../shared/html/htmlSourceScanner'
import { HTML_AUTHORING_DATA_ID } from '../../shared/html/htmlAuthoringRecords'
import { hasHtmlChanges, htmlSavedChanges } from '../documentFiles/html/htmlOriginalChanges'
import { textDestinations } from '../../shared/html/v2/glxTextWriter'
import { resolveGlxNavigation } from './glxNavigation'
import { sceneDifferences } from './glxSceneEdits'
import { encodeValue, searchSource, type SearchField, type SearchKind } from './glxSearchSource'

type FixedBinding = { mode: 'publicCells' | 'trials'; index: number }
export type GlxSearchTarget = { path: string; pageId?: string; blockId?: string; from?: number; to?: number; cell?: string; sheet?: string; binding?: FixedBinding; innerPage?: SearchField['innerPage'] }
export type GlxSearchChange = { path: string; before: string; after: string }
type Place = { pageId: string; blockId?: string; title: string; hidden?: boolean; locked?: boolean; global?: boolean }
type Entry = SearchField & { path: string; uses: Place[]; background?: BackgroundScope; targetPath?: string; line?: number; binding?: FixedBinding }
export type SearchHistory = { path: string; revision: number; value: string; from: number; to: number; changed?: string; manual?: boolean }
export type SearchMatch = Entry & {
  key: string; places: Place[]; extra: number; shared: boolean; reason?: string; at: number; length: number
  occurrence?: { index: number; total: number }
}

/** Keep a bounded in-memory record of changed excerpts, never full old projects.
 * An older location is only reused if the source still has the same revision. */
export function priorText(before: ProjectData, current: ProjectData, revision: number, manual = false) {
  const entries: SearchHistory[] = []
  for (const [path, text] of Object.entries(current.files)) {
    const old = before.files[path] ?? ''
    if (typeof text !== 'string' || typeof old !== 'string' || text === old) continue
    const edits = text.length + old.length > 300_000 ? [documentSourceReplacement(old, text)!] : documentSourceEdits(old, text)
    let offset = 0
    for (const edit of edits) {
      const from = edit.from + offset, to = from + edit.text.length
      offset += edit.text.length - (edit.to - edit.from)
      if (edit.to === edit.from && !manual) continue
      const value = edit.to === edit.from ? '' : decodeHtmlEntities(old.slice(Math.max(0, edit.from - 36), Math.min(edit.to + 36, edit.from + 220)))
      const changed = manual ? decodeHtmlEntities(text.slice(Math.max(0, from - 36), Math.min(to + 36, from + 220))) : undefined
      entries.push({ path, value, from, to, revision, changed, manual })
      if (entries.length >= 80) return entries
    }
  }
  return entries
}

function localPath(path: string, ref: string) {
  try {
    const parts = ref.startsWith('/') ? [] : path.split('/').slice(0, -1)
    for (const segment of decodeURIComponent(ref.split(/[?#]/)[0]).split('/')) {
      if (segment === '..') { if (!parts.pop()) return }
      else if (segment && segment !== '.') parts.push(segment)
    }
    return pathKey(parts.join('/'))
  } catch { return }
}

// These are still part of the original, even after closing and reopening it.
// Never infer a past value from the current DOM, or retain an old project.
function savedChanges(source: string, fields: SearchField[]) {
  if (!hasHtmlChanges(source, 0)) return
  try {
    const elements = indexHtmlElements(source).elements
    for (const row of htmlSavedChanges(source)) {
      const owner = row.style ? 'gl-live-style' : row.kind === '仅此处' ? 'gl-live-text' : HTML_AUTHORING_DATA_ID
      const region = elements.find(e => e.id === owner)?.content
      // Identical selectors may name independent records in a recycled panel.
      // The display id is opaque. Locate the saved text or scoped rule itself.
      const needle = row.sourceKey ?? JSON.stringify(row.id) + ':'
      let index = region ? source.indexOf(needle, region.start) : -1
      if (row.style && region) {
        while (index >= region.start && index < region.end) {
          const start = Math.max(region.start, source.lastIndexOf('\n', index) + 1)
          if (/^(?:@layer gl-live\{)?(?:@media not all\{)?$/.test(source.slice(start, index))) break
          index = source.indexOf(needle, index + 1)
        }
      }
      const exact = region && index >= region.start && index < region.end
      const range = exact ? { from: index, to: index + needle.length } : region && { from: region.start, to: region.end }
      const label = '原件内 · ' + row.kind + ' · ' + row.label
      fields.push({ kind: 'manual', label, value: (row.before ? row.before + ' → ' : '') + row.after, ...range })
      if (row.before && (!row.style || row.before !== '沿用网页样式'))
        fields.push({ kind: 'change', label, value: row.before, ...range })
      if (row.kind === '旧手改') fields.push({ kind: 'issue', issue: 'unverified', label,
        value: '原件还保留旧手改，需在画面核对当前显示与原记录「' + row.after.slice(0, 80) + '」是否相符。', ...range })
    }
  } catch (error) {
    fields.push({ kind: 'issue', issue: 'error', label: '无法读取原件内的手改', value: String(error) })
  }
}

export function searchIndex(project: ProjectData, large: boolean, history: SearchHistory[], revision: number,
  drafts?: Record<string, string>) {
  if (drafts && Object.keys(drafts).length) {
    const merged = { ...project, files: { ...project.files, ...drafts } }
    history = [...priorText(project, merged, revision, true), ...history.map(item =>
      Object.hasOwn(drafts, item.path) ? { ...item, revision: -1 } : item)]
    project = merged
  }
  const entries: Entry[] = [], deferred: string[] = []
  const files = [...new Set([...Object.keys(project.files), ...project.manifest.media ?? []])]
  const names = new Map(files.map(path => [pathKey(path), path]))
  const placements = new Map<string, Place[]>()
  const direct = new Map<string, Place[]>()
  const inherited: Place[] = []
  const sections = new Map<object, Entry>()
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
    const layers = backgroundLayers(project, page).reverse()
    const picture = layers.find(l => l.background?.image)?.background?.image
    if (picture) record(picture, { ...place, title: title + ' · 背景图' })
    const layer = layers.find(l => l.background?.color)
    if (layer?.scope === 'page') entries.push({ kind: 'color', label: '页面背景', value: layer.background!.color!,
      path: page.path, background: 'page', edit: 'color', uses: [place] })
    else if (layer?.scope === 'deck') inherited.push({ ...place, global: true })
    else if (layer?.background?.color) {
      let entry = sections.get(layer.background)
      if (!entry) {
        entry = { kind: 'color', label: layer.label + ' · 背景', value: layer.background.color,
          path: page.path, background: layer.scope, edit: 'color', uses: [] }
        entries.push(entry)
        sections.set(layer.background, entry)
      }
      entry.uses.push({ ...place, global: true })
    }
    entries.push({ kind: 'page', value: page.title, label: [...page.chapterPath ?? [page.chapter], '页面'].filter(Boolean).join(' · '),
      path: page.path, uses: [place] })
    const initial = project.canvas.states.find(s => s.pageId === page.id && s.initial)
    for (const block of blocksForPage(project, page.id)) {
      const use = { ...place, blockId: block.id, locked: block.locked, hidden: block.hidden || !blockVisibleForReader(block, initial),
        global: !!block.global, title: title + ' · ' + (block.name || block.id) }
      record(block.path, use)
      // Restorable placement values belong to this use, not to all instances
      // sharing the same source. They survive saving and clearing undo history.
      const axes = { x: '横坐标', y: '纵坐标', w: '宽度', h: '高度' }
      if (block.adjusted) for (const axis of Object.keys(axes) as (keyof typeof axes)[]) {
        const before = block.adjusted[axis]
        if (before === undefined || before === block.frame[axis]) continue
        const label = '已存调整 · ' + (block.name || block.id) + ' · ' + axes[axis]
        const value = [before, block.frame[axis]].map(n => Number(n.toFixed(2))).join(' → ')
        entries.push({ kind: 'manual', label, value: block.path + ' · ' + value, path: block.path, uses: [use] })
        entries.push({ kind: 'change', label, value: String(before), path: block.path, uses: [use] })
      }
      if (block.name) entries.push({ kind: 'page', value: block.name, label: '图层', path: block.path, uses: [use] })
    }
  }
  if (project.canvas.blocks.some(b => b.stepSourceId)) for (const scene of project.canvas.states) {
    for (const { block, base, label } of sceneDifferences(project, scene)) {
      if (!base) continue
      entries.push({ kind: 'manual', label: '独立步骤 · ' + scene.name + ' · ' + label, path: block.path,
        value: base.path + ' → ' + block.path, uses: placements.get(block.path)?.filter(use =>
          use.pageId === scene.pageId && use.blockId === block.id) ?? [] })
    }
  }
  for (const s of project.canvas.states) if (s.background) {
    const page = project.deck.pages.find(p => p.id === s.pageId)!
    const place = { pageId: page.id, title: page.title + ' · 步骤 ' + s.name }
    if (s.background.image) record(s.background.image, place)
    if (s.background.color) entries.push({ kind: 'color', label: '步骤背景 · ' + s.name, value: s.background.color,
      path: page.path, background: { stateId: s.id }, edit: 'color', uses: [place] })
  }
  if (project.deck.background?.color) entries.push({ kind: 'color', label: '工程背景', value: project.deck.background.color,
    path: project.deck.pages.find(p => p.id === inherited[0]?.pageId)?.path ?? project.manifest.entry,
    background: 'deck', edit: 'color', uses: inherited })
  for (const [path, uses] of placements) direct.set(path, [...uses])
  const parsed = new Map<string, ReturnType<typeof searchSource>>()
  const dependencies = new Map<string, { path: string; hidden: boolean; from?: number; to?: number }[]>()
  for (const path of files) {
    const source = project.files[path]
    if (typeof source !== 'string') continue
    const refsOnly = !large && source.length > 300_000
    if (refsOnly) deferred.push(path)
    const links = new Set(project.bindings.links.filter(link => link.to.path === path).map(link => link.to.field))
    const result = searchSource(path, source, links, refsOnly, project.files)
    if (/\.html?$/i.test(path)) savedChanges(source, result.fields)
    parsed.set(path, result)
    const hasBase = /<base\b[^>]*\bhref\s*=/i.test(source)
    dependencies.set(path, result.refs.flatMap(({ ref, hidden, module, from, to }) => {
      const key = localPath(path, ref)
      let file = key && names.get(key)
      if (!file && key && module) {
        const matches = moduleFileExtensions.map(extension => names.get(pathKey(key + extension))).filter(Boolean)
        if (matches.length === 1) file = matches[0]
      }
      if (!file && !hasBase && !/^(?:\?|var\()|[{}]/i.test(ref)) {
        result.fields.push({ kind: 'issue', issue: 'unverified', label: '工程内未找到引用「' + ref.slice(0, 160) + '」',
          value: '核对相对路径和大小写，或补入引用的文件。若由外部服务提供，请在实际环境验证。', hidden, from, to })
      }
      return file && file !== path ? [{ path: file, hidden, from, to }] : []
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
    const hosts = direct.get(path)
    if (hosts?.length) entries.push({ kind: 'usage', label: '直接放置', path, targetPath: path, value: path, uses: hosts })
    const result = parsed.get(path)
    if (!result) continue
    const source = project.files[path] as string
    for (const link of dependencies.get(path) ?? []) {
      entries.push({ kind: 'usage', label: '引用自 ' + path, path, targetPath: link.path, value: link.path,
        from: link.from, to: link.to, hidden: link.hidden, uses })
    }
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
    if (large || source.length <= 300_000) entries.push({ kind: 'source', label: '原文', value: source, path, uses })
  }
  for (const { from, to } of project.bindings.links) {
    const target = project.files[to.path]
    const source = project.files[from.path]
    const path = target === undefined ? from.path : to.path
    const uses = placements.get(path) ?? []
    if (source === undefined || target === undefined) entries.push({ kind: 'issue', issue: 'error', path, uses,
      label: '联动缺少原件「' + (source === undefined ? from.path : to.path) + '」',
      value: '核对联动 ' + from.field + ' → ' + to.field + '，补回文件或重新关联。' })
    else if (typeof target === 'string' && (large || target.length <= 300_000)) {
      try {
        textTarget(to.path, to.field, target)
      } catch {
        entries.push({ kind: 'issue', issue: 'error', path, uses, label: '联动字段失配「' + to.field + '」',
          value: '无法唯一定位 ' + from.path + ' · ' + from.field + ' 的目标。核对字段是否被删除、改名或重复，然后重新关联。' })
      }
    }
    entries.push({ kind: 'data', value: [from.path, from.sheet, from.field].filter(Boolean).join(' · '),
      label: '联动至 ' + to.path + ' · ' + to.field, path: from.path, cell: from.field, sheet: from.sheet, uses: placements.get(from.path) ?? [] })
  }
  const allowed = (pages?: string[]) => (pages ?? [...placements.keys()].filter(path => /\.html?$/i.test(path)))
    .flatMap(path => placements.get(path) ?? [])
  for (const [index, item] of (project.bindings.publicCells ?? []).entries()) {
    if (!item.frozen && project.files[item.path] === undefined) entries.push({ kind: 'issue', issue: 'error',
      path: item.path, uses: allowed(item.pages), label: '公开读数缺少工作簿', value: '补回工作簿或重新选择数据来源。' })
    if (item.frozen) {
      const uses = allowed(item.pages)
      for (const cell of item.cells) entries.push({ kind: 'data', label: '固定读数 · 公开范围',
        value: (item.sheetAlias ?? item.sheet) + ' · ' + (item.aliases?.[cell] ?? cell) + ' = ' + String(item.frozen[cell] ?? '空'),
        path: item.path, binding: { mode: 'publicCells', index }, uses })
      continue
    }
    for (const cell of item.cells) entries.push({ kind: 'data', value: item.sheet + ' · ' + cell,
      label: '公开读数', path: item.path, cell, sheet: item.sheet, uses: placements.get(item.path) ?? [] })
  }
  for (const [index, trial] of (project.bindings.trials ?? []).entries()) {
    if (!trial.frozen && project.files[trial.path] === undefined) entries.push({ kind: 'issue', issue: 'error',
      path: trial.path, uses: allowed(trial.pages), label: '试算缺少工作簿', value: '补回工作簿或重新指定试算来源。' })
    entries.push({ kind: 'data', value: trial.sheet + ' · ' + trial.input + ' → ' + trial.outputs.join('、'),
      path: trial.path, ...(trial.frozen
        ? { label: '固定试算 · 公开范围', binding: { mode: 'trials' as const, index }, uses: allowed(trial.pages) }
        : { label: '试算', cell: trial.input, sheet: trial.sheet, uses: placements.get(trial.path) ?? [] }) })
  }
  for (const item of history) if (names.has(pathKey(item.path))) {
    const place = { path: item.path, uses: placements.get(item.path) ?? [],
      ...(revision === item.revision && { from: item.from, to: item.to }) }
    if (item.value) entries.push({ kind: 'change', label: '本次打开期间 · 改前值', value: item.value, ...place })
    if (item.manual) entries.push({ kind: 'manual', label: revision === item.revision ? '本次打开期间' : '原件已更新 · 请核对位置',
      value: (item.value ? item.value + ' → ' : '') + (item.changed || '已删去'), ...place })
  }
  if (drafts) for (const entry of entries) if (Object.hasOwn(drafts, entry.path) && !entry.background) {
    entry.label = '未应用草稿 · ' + entry.label
    delete entry.edit
  }
  const located = entries.filter(e => (e.kind === 'issue' || e.kind === 'manual' || e.kind === 'change') && e.from !== undefined)
    .sort((a, b) => a.path.localeCompare(b.path) || a.from! - b.from!)
  let owner = '', line = 1, cursor = 0
  for (const row of located) {
    const source = project.files[row.path]
    if (typeof source !== 'string') continue
    if (owner !== row.path) { owner = row.path; line = 1; cursor = 0 }
    line += (source.slice(cursor, row.from).match(/\r\n?|\n/g) ?? []).length
    cursor = row.from!
    row.line = line
  }
  return { entries, deferred, placements, dependencies }
}

export type SearchFilter = {
  query: string; kind: SearchKind | 'all'; pages?: readonly string[]; shared: boolean; exact?: boolean
}

/** Expand repeated words, not repeated placements. Each result owns one
 * occurrence in one physical source. The author sees every affected use. */
export function searchMatches(entries: Entry[], filter: SearchFilter) {
  const rows: SearchMatch[] = []
  const represented = new Map<string, SearchMatch[]>()
  const literal = filter.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = literal && new RegExp(literal, 'giu')
  for (const [index, entry] of entries.entries()) {
    const { value, kind, uses } = entry
    if (filter.kind === 'all' ? kind === 'issue' || kind === 'manual' || kind === 'source' && !pattern
      || kind === 'usage' && entry.path === entry.targetPath : kind !== filter.kind) continue
    const places = filter.pages ? uses.filter(use => filter.pages!.includes(use.pageId)) : uses
    if (filter.pages && !places.length) continue
    const shared = uses.length > 1 || uses.some(p => p.global)
    const reason = entry.placeholder ? '程序会更新这处初值，请在画面双击当前文字，确认对应字段'
      : !entry.edit ? undefined : uses.some(p => p.locked) ? '包含锁定放置'
      : shared && !filter.shared ? '启用共用原件后可改'
      : kind === 'text' && !filter.query && filter.kind !== 'text' ? '展开正文清单或输入要替换的文字' : undefined
    const push = (at: number, length: number, labelOnly = false, preview?: Partial<SearchMatch>) => {
      // A draft can insert fields before a checked result without advancing
      // the project revision. Keep file selections tied to their source range.
      const key = entry.edit && entry.from !== undefined
        ? [entry.path, kind, entry.from, entry.to, at].join(':') : index + ':' + at
      const row = { ...entry, key, places, extra: uses.length - places.length, shared, at, length,
        hidden: entry.hidden || uses.some(p => p.hidden), reason: labelOnly ? '只匹配说明' : reason, ...preview }
      rows.push(row)
      if (pattern && filter.kind === 'all' && kind !== 'source' && row.from !== undefined && row.to !== undefined) {
        const items = represented.get(row.path) ?? []
        items.push(row)
        represented.set(row.path, items)
      }
    }
    if (kind === 'source') {
      if (!pattern) {
        push(0, 0, false, { value: entry.path, from: 0, to: 0 })
        continue
      }
      // The raw-source tab lists every hit. In "all", prefer the existing
      // editable occurrences over duplicate rows for markup and prose.
      const found = represented.get(entry.path)?.sort((a, b) => a.from! - b.from!) ?? []
      let line = 1, cursor = 0, n = 0
      for (const match of value.matchAll(pattern)) {
        const from = match.index!, to = from + match[0].length
        while (n < found.length && found[n].to! <= from) n++
        if (found[n] && found[n].from! <= from && found[n].to! >= to) continue
        line += (value.slice(cursor, from).match(/\r\n?|\n/g) ?? []).length
        cursor = from
        const start = Math.max(0, from - 36)
        push(from, to - from, false, { at: from - start, value: value.slice(start, to + 47), from, to, line })
      }
    }
    else if (filter.exact && pattern) { if (value === filter.query) push(0, value.length) }
    else if (!pattern && filter.kind === 'text') push(value.length - value.trimStart().length, value.trim().length)
    else if (!pattern) push(0, value.length)
    else if (kind === 'text') {
      for (const match of value.matchAll(pattern)) push(match.index!, match[0].length)
    } else if (value.search(pattern) !== -1) push(0, value.length)
    else if (entry.label.search(pattern) !== -1) push(0, value.length, true)
  }
  if (filter.kind === 'text') {
    // Give identical rows a visible address even when every tag and line is the same.
    const byText = new Map<string, SearchMatch[]>()
    for (const row of rows) {
      const key = row.value.trim()
      const same = byText.get(key)
      if (same) same.push(row)
      else byText.set(key, [row])
    }
    for (const same of byText.values()) if (same.length > 1)
      same.forEach((row, i) => { row.occurrence = { index: i + 1, total: same.length } })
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
    let overwritten: ReturnType<typeof textDestinations> | undefined
    let after = '', cursor = 0
    for (const [from, rows] of [...fields].sort(([a], [b]) => a - b)) {
      const first = rows[0]
      if (from < cursor) throw new Error('选中的范围重叠，请重新选择。')
      if (first.edit === 'html') {
        overwritten ??= textDestinations(before, { path, files: project.files })
        if (overwritten(from,first.to!) || decodeHtmlEntities(before.slice(from,first.to).replace(/\r\n?/g,'\n')) !== first.value)
          throw new Error('「' + first.value.slice(0, 60) + '」的文字或来源已变化，请重新查找。')
      }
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
    const next = pageBackground.safeParse({ ...assignedBackground(project, page, row.background), color: replacement.trim() })
    if (!next.success) throw new Error('背景色需要十六进制颜色，如 #147766。')
    operations.push(editBackground(page.id, row.background, next.data))
  }
  return operations
}
