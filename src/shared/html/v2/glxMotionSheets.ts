import { pathKey } from '../../../core/v2/projectPaths'
import { cssImportReferences } from '../../composition/projectReferences'
import { parseHtmlStartTag, scanHtmlSource } from '../htmlSourceScanner'
import { htmlOwner, localReference } from './glxLocalReference'
import type { Element } from './glxMotionCss'
import { revise, type MotionFiles, type MotionSheet, type MotionWrite, type Replacement } from './glxMotionTypes'

type Sheet = { css: string; base: number; conditional: boolean; sheet?: MotionSheet; inline?: Element }

// Resolve in document order (including imports), keeping every span relative
// to the file that actually contains it. Never inline a dependency into HTML.
export function motionSheets(source: string, all: Element[], project?: MotionFiles, media?: string[]) {
  const normalize = (s: string) => s.replace(/\s/g, '').toLowerCase()
  const active = (query?: string) => !query || normalize(query) === 'all' || media?.some(m => normalize(m) === normalize(query))
  const sheets: Sheet[] = []
  const paths = new Map<string, string>()
  if (project) for (const key of Object.keys(project.files)) if (/\.css$/i.test(key)) paths.set(pathKey(key), key)
  const owner = project && htmlOwner(project.path, scanHtmlSource(source).tokens)
  const visiting = new Set<string>()
  const loaded = new Map<string, MotionSheet>()
  function resolve(parent: string | undefined, ref: string) {
    const relative = parent && localReference(parent, ref)
    return relative && paths.get(pathKey(relative))
  }
  function include(parent: string | undefined, ref: string, conditional: boolean) {
    const path = resolve(parent, ref)
    if (!path || !project || visiting.has(path)) return
    const text = project.files[path]
    if (typeof text !== 'string') return
    const sheet = loaded.get(path) ?? { path, source: text, references: 1 }
    loaded.set(path, sheet)
    visiting.add(path)
    add(text, 0, conditional, sheet)
    visiting.delete(path)
  }
  function add(css: string, base: number, conditional: boolean, sheet?: MotionSheet) {
    if (project && /@import/i.test(css)) for (const { reference, conditions } of cssImportReferences(css)) {
      const matches = active(conditions)
      if (matches !== false) include(sheet?.path ?? owner, reference, conditional || matches === undefined)
    }
    if (/\b(?:animation|transition|keyframes|offset-path)\b|--/i.test(css)) sheets.push({ css, base, conditional, sheet })
  }
  for (const el of all) {
    const { style, type, rel, href, media: query } = el.attribs
    if (style && /\b(?:animation|transition|offset-path)|--/i.test(style))
      sheets.push({ css: '*{' + style + '}', base: -2, conditional: false, inline: el })
    if (type && type.toLowerCase() !== 'text/css') continue
    const matches = active(query)
    if (matches === false) continue
    if (el.name === 'link' && rel?.toLowerCase() === 'stylesheet' && href && !('disabled' in el.attribs))
      include(owner, href, matches === undefined)
    if (el.name === 'style' && el.startIndex !== null && el.endIndex !== null) {
      const base = parseHtmlStartTag(source, el.startIndex)?.end
      if (base) add(source.slice(base, source.lastIndexOf('</', el.endIndex - 1)), base, matches === undefined)
    }
  }
  // One declaration may serve several originals, even if each has only one
  // matching element. Count a source once, never an unrelated filename match.
  if (project && loaded.size) for (const [host, text] of Object.entries(project.files)) {
    if (host === project.path || !/\.html?$/i.test(host) || typeof text !== 'string' || !/<link\b|@import/i.test(text)) continue
    const { tokens } = scanHtmlSource(text)
    const base = htmlOwner(host, tokens)
    const seen = new Set<string>()
    const follow = (parent: string, ref: string) => {
      const path = resolve(parent, ref)
      if (!path || seen.has(path)) return
      seen.add(path)
      const sheet = loaded.get(path)
      if (sheet) sheet.references++
      const css = project.files[path]
      if (typeof css === 'string' && /@import/i.test(css))
        for (const item of cssImportReferences(css)) follow(path, item.reference)
    }
    for (const token of tokens) {
      if (token.kind === 'start-tag' && token.name === 'link') {
        const value = (key: string) => token.attributes?.find(attr => attr.name === key)?.decodedValue
        if (value('rel')?.toLowerCase() === 'stylesheet') follow(base, value('href') ?? '')
      }
      if (token.rawKind === 'style') for (const item of cssImportReferences(text.slice(token.span.start, token.span.end)))
        follow(base, item.reference)
    }
  }
  return { sheets, active }
}

export function writeMotion(source: string, files: MotionFiles | undefined, edits: Replacement[]): MotionWrite {
  if (!files || edits.every(edit => !edit.sheet)) return revise(source, edits)
  const groups = new Map<string, Replacement[]>()
  for (const edit of edits) {
    const path = edit.sheet?.path ?? files.path
    if (!groups.has(path)) groups.set(path, [])
    groups.get(path)!.push(edit)
  }
  return Array.from(groups, ([path, changes]) => {
    const before = changes[0].sheet?.source ?? source
    return { path, before, after: revise(before, changes) }
  })
}
