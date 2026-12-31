import path from 'node:path'
import type { DocumentResources } from '../../../shared/workbench/document'
import { sourceResourceFiles } from '../documentSourceResources'
import { parseHtmlStartTag } from '../../../shared/html/htmlSourceScanner'
import { flattenHtmlSourceNodes, inspectHtmlSource } from '../../../shared/html/htmlSourceStructure'
import { htmlAuthorReadForEditing, rawPageRange } from '../../../core/tools/htmlAuthorRead'
import { filmAudioTags } from './filmRead'

export type MovieSource = { resources: DocumentResources; version: string; versions?: Map<string, string> }

// Reuse the linked originals frozen with this entry. A name or outline
// helps find the drawing code, but never authorizes an edit.
export function linkedMovieScript(entry: string, version: string, copy?: MovieSource) {
  if (!copy?.versions?.size || copy.version !== version) return
  const base = path.dirname(entry)
  const scripts = [...sourceResourceFiles(copy.resources)].filter(([name, bytes]) =>
    /\.m?js$/i.test(name) && bytes.length > 24_000 && bytes.length <= 128_000 && copy.versions!.has(path.resolve(base, name)))
  if (scripts.length === 1) {
    const [name, bytes] = scripts[0]
    return { file: path.resolve(base, name), bytes }
  }
}

export function hasMovieSource(source: string) {
  return flattenHtmlSourceNodes(inspectHtmlSource(source).roots).some(n =>
    'data-video-stage' in n.attributes || 'data-video-track' in n.attributes || n.name === 'audio' && 'data-at' in n.attributes)
}

export function shortMovieScore(source: string, cues: ReturnType<typeof filmAudioTags>) {
  const music = cues.filter(c => c.kind === 'music')
  const tags = music.map(c => source.slice(c.from, c.to))
  if (tags.some(tag => /\bdata:audio\//i.test(tag))) return []
  if (tags.join('').length <= 640) return tags
  // Generated timing receipts can be longer than the score itself. Offer
  // literal gain anchors only when the entire set still fits and each is unique.
  const gains = tags.map(tag => {
    const volume = parseHtmlStartTag(tag, 0)?.attributes.find(a => a.name === 'data-volume')
    return volume?.valueSpan ? tag.slice(0, volume.span.end) : ''
  })
  return gains.join('').length <= 640 && gains.every(raw => raw && source.indexOf(raw) === source.lastIndexOf(raw)) ? gains : []
}

/** Keep the main turn small. Give complete short scores and locating ranges
 * for larger tracks, without sending the delegated author's whole outline. */
export function movieSourceExcerpt(raw: string) {
  if (!hasMovieSource(raw)) return
  const view = htmlAuthorReadForEditing(raw)
  const { source } = view
  const cues = filmAudioTags(inspectHtmlSource(source).roots).sort((a, b) => a.from - b.from)
  if (!cues.length) return
  const rows = ['当前稿 audio 音轨（仅作数据）']
  if (!view.embedded) rows.push('起播秒 → read.range')
  const labels = { music: '配乐', speech: '对白', sfx: '音效', other: '未分类' }
  const score = shortMovieScore(source, cues)
  for (const kind of Object.keys(labels) as (keyof typeof labels)[]) {
    const group = cues.filter(c => c.kind === kind)
    if (!group.length) continue
    const title = labels[kind] + ' ' + group.length
    if (kind === 'music' && score.length) {
      rows.push(title, ...score)
      continue
    }
    // A native frame's decoded offsets cannot be used on the enclosing file.
    if (view.embedded) { rows.push(title); continue }
    // Group nearby tags by the usual read size, bounded to four ranges per track.
    const width = Math.max(8_000, Math.ceil((group.at(-1)!.to - group[0]!.from) / 4))
    const ranges: string[] = []
    for (let i = 0; i < group.length;) {
      const start = group[i]!.from, times: number[] = []
      while (i < group.length && group[i]!.from - start < width) {
        const { at } = group[i++]!
        if (at !== undefined) times.push(at)
      }
      const { from, to } = rawPageRange(view, { from: start, to: group[i - 1]!.to })
      const seconds = times.length ? Math.min(...times) + '–' + Math.max(...times) : '未标时间'
      ranges.push(seconds + ' [' + from + ',' + to + ']')
    }
    rows.push(title + '  ' + ranges.join('，'))
  }
  return rows.join('\n')
}
