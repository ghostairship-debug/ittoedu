import { scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import { blockOnPage, pageChapters, type ProjectData } from './guolingProject'
import { deliveryFiles, htmlOwner, localReference } from './glxDeliveryFiles'
import { pathKey } from './projectPaths'

export type GlxMaterialUse = {
  label: string; pageId?: string; blockId?: string
  owner?: string      // Real package dependency, eligible for transfer.
  referencedBy?: string // A link or literal protects cleanup only.
}
type Uses = Map<string, GlxMaterialUse[]>

// Keep ordinary links and possible script/structured-data references out of
// the delivery closure. A mention must never export another page or workbook.
function mentions(owner: string, source: string, names: Map<string,string>) {
  const result = new Set<string>()
  const add = (lookup: string, value:string) => {
    const path = localReference(lookup, value)
    const file = path && names.get(pathKey(path))
    if (file && file !== owner) result.add(file)
  }
  function script(lookup:string, text:string) {
    function possible(first:string, last:string) {
      const prefix = localReference(lookup, first + '_')?.slice(0, -1)
      if (prefix === undefined || !last.includes('.') && !first.includes('/')) return
      const start = pathKey(prefix), end = pathKey(last.split(/[?#]/)[0])
      for (const [key, file] of names) if (file !== owner && key.startsWith(start) && key.endsWith(end)) result.add(file)
    }
    // Recognize common relative file expressions without executing authors' scripts.
    for (const match of text.matchAll(/["']([^"'\r\n]*)["']\s*\+\s*[\w$.]+\s*\+\s*["']([^"'\r\n]*)["']/g))
      possible(match[1], match[2])
    for (const match of text.matchAll(/(["'`])([^"'`\r\n]*?)\1/g)) {
      const ref = match[2].replaceAll('\\/', '/')
      if (ref.includes('${')) {
        const [first, ...rest] = ref.split(/\$\{[^}]*\}/g)
        possible(first, rest.at(-1) ?? '')
      } else if (ref.includes('.')) add(lookup, ref)
    }
  }
  if (/\.(html?|svg|xml)$/i.test(owner)) {
    const tokens = scanHtmlSource(source).tokens
    const lookup = htmlOwner(owner, tokens)
    for (const t of tokens) {
      if (t.kind === 'raw-text' && t.rawKind === 'script') script(lookup, source.slice(t.span.start, t.span.end))
      if (t.kind !== 'start-tag' || t.name === 'base') continue
      for (const { name, decodedValue: value } of t.attributes ?? []) {
        if (!value) continue
        if (name.startsWith('on')) script(lookup, value)
        else if (/^(src|data|href|xlink:href|action|background|data-.+)$/.test(name)) add(lookup, value)
      }
    }
  } else if (/\.(?:[cm]?[jt]sx?|json)$/i.test(owner)) script(owner, source)
  else if (/\.(?:md|markdown)$/i.test(owner))
    for (const ref of source.matchAll(/(?:\]\(\s*|^\s*\[[^\]]+\]:\s*)(?:<([^>]+)>|([^\s)]+))/gm)) add(owner, ref[1] ?? ref[2])
  return result
}

/** Derived from the current document. No persisted library or shadow assets. */
export function glxMaterialUses(project: ProjectData): Uses {
  const { manifest, canvas, deck, bindings, files } = project
  const names = new Map([...Object.keys(files), ...manifest.media ?? []].map(path => [pathKey(path), path]))
  const uses: Uses = new Map(Array.from(names.values(), path => [path, []]))
  function add(path: string | undefined, usage: GlxMaterialUse) {
    if (path) uses.get(names.get(pathKey(path)) ?? path)?.push(usage)
  }
  if (!deck.pages.some(p => p.path === manifest.entry)) add(manifest.entry, { label: '工程入口' })
  add(deck.background?.image, { label: '全作背景', pageId: deck.pages.find(p => !p.background?.image)?.id })
  for (const { pageIds, depth, background } of deck.sections ?? []) {
    const page = deck.pages.find(p => p.id === pageIds[0])
    const path = page ? pageChapters(page).slice(0, depth).join(' / ') : ''
    add(background.image, { label: path + ' · 章节背景', pageId: page?.id })
  }
  for (const state of canvas.states) add(state.background?.image, { label: state.name + ' · 步骤背景', pageId: state.pageId })
  for (const page of deck.pages) {
    add(page.path, { label: page.title + ' · 页面', pageId: page.id })
    add(page.background?.image, { label: page.title + ' · 背景', pageId: page.id })
  }
  for (const block of canvas.blocks) {
    const pages = deck.pages.filter(p => blockOnPage(block, p.id))
    for (const page of pages.length ? pages : [undefined]) {
      const label = (page?.title ?? '未显示') + ' · ' + (block.name || block.id)
      const location = { pageId: page?.id, blockId: block.id }
      add(block.path, { ...location, label })
      add(block.captions, { ...location, label: label + ' · 字幕' })
    }
  }
  for (const link of bindings.links) {
    add(link.from.path, { label: '数据来源 · ' + link.from.field })
    add(link.to.path, { label: '数据目标 · ' + link.to.field })
  }
  for (const view of [...bindings.publicCells ?? [], ...bindings.trials ?? []]) {
    add(view.path, { label: '工作簿 · ' + view.sheet })
    for (const path of view.pages ?? []) add(path, { label: '读取 ' + view.sheet })
  }
  for (const move of bindings.workbookMoves ?? []) add(move.path, { label: '表格结构编辑' })
  for (const [edited, original] of Object.entries(canvas.bitmapOriginals ?? {})) {
    if (Object.hasOwn(files, edited)) add(original, { label: '像素编辑原图 · ' + edited, referencedBy: edited })
  }
  deliveryFiles(project, new Set(names.values()), undefined, (path, owner) => {
    if (path !== owner && !uses.get(path)?.some(use => use.owner === owner))
      add(path, { label: '原件引用 · ' + owner, owner })
  })
  for (const [owner, text] of Object.entries(files)) {
    if (typeof text !== 'string') continue
    for (const path of mentions(owner, text, names)) if (!uses.get(path)?.some(use => use.owner === owner))
      add(path, { label: '源内链接或提及 · ' + owner, referencedBy: owner })
  }
  return uses
}

/** Keep an original while another file still refers to it, even when its
 * placement is temporarily gone. Backup originals are never cleanup targets. */
export function unusedGlxMaterials(uses: Uses) {
  return [...uses].flatMap(([path, refs]) => !refs.length && !/\.bak$/i.test(path) ? [path] : [])
}

export function glxMaterialLocations(uses: Uses, path: string): GlxMaterialUse[] {
  const seen = new Set<string>(), locations: GlxMaterialUse[] = []
  function visit(name: string) {
    if (seen.has(name)) return
    seen.add(name)
    for (const use of uses.get(name) ?? []) {
      if (use.owner || use.referencedBy) visit((use.owner ?? use.referencedBy)!)
      else locations.push(use)
    }
  }
  visit(path)
  return locations
}
