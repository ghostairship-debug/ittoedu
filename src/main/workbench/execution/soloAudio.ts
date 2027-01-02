import path from 'node:path'
import { applyTextPatches, type LocatedEdit } from '../../../core/tools/textPatchMatch'
import { mapAcknowledgedRange } from '../../../core/tools/ToolReadCoverage'
import { parseHtmlStartTag } from '../../../shared/html/htmlSourceScanner'
import { flattenHtmlSourceNodes, inspectHtmlSource } from '../../../shared/html/htmlSourceStructure'
import { resolveRelative } from '../../../shared/html/resourcePath'
import type { RecordingKind } from './HostArtifactDeliveryService'
import { filmAudioTags } from '../../../shared/html/filmAudio'

export function* timedAudioSources(html: string, entry: string) {
  const { roots } = inspectHtmlSource(html)
  let folder = path.posix.dirname(entry.replace(/\\/g, '/'))
  const base = flattenHtmlSourceNodes(roots).find(n => n.name === 'base' && 'href' in n.attributes)?.attributes.href?.trim()
  if (base && !/^[?#]/.test(base)) {
    const local = resolveRelative(folder, base.endsWith('/') ? base + 'index.html' : base)
    if (!local) return
    folder = path.posix.dirname(local)
  }
  for (const { from, at, attributes, kind, src: url } of filmAudioTags(roots)) {
    if (at === undefined || !url) continue
    const src = resolveRelative(folder, url)
    if (src && !src.includes('\0')) yield { from, attributes, kind, src }
  }
}

type Range = { from: number; to: number }
export type SoloAudio = { kind: RecordingKind; duration: number }

// An unmarked duration or one that differs from the last recording belongs to the author.
export function completeSoloAudio(html: string, entry: string, files: ReadonlyMap<string, SoloAudio>, ranges?: Range[]) {
  const edits: LocatedEdit[] = []
  const tags: Range[] = []
  if (!files.size) return { source: html, ranges, tags }

  for (const { from, attributes: a, src } of timedAudioSources(html, entry)) {
    const file = files.get(src)
    if (!file) continue
    const tag = parseHtmlStartTag(html, from)
    if (!tag || html[tag.end - 1] !== '>') continue
    if (ranges && !a['data-recorded-duration'] && !ranges.some(r => r.from < tag.end && r.to > from)) continue
    const attribute = (name: string) => tag.attributes.find(attr => attr.name === name)?.valueSpan
    const count = edits.length
    let extra = 'data-video-track' in a ? '' : ' data-video-track="' + file.kind + '"'
    const duration = a['data-duration'], recorded = a['data-recorded-duration']
    if (file.duration && (duration === undefined || !!recorded && duration === recorded)) {
      for (const name of ['data-duration', 'data-recorded-duration']) {
        const span = attribute(name)
        const text = String(file.duration)
        if (!(name in a)) extra += ' ' + name + '="' + text + '"'
        else if (span && a[name] !== text) edits.push({ from: span.start, to: span.end, text })
      }
    }
    if (extra) {
      const end = tag.end - (tag.selfClosing ? 2 : 1)
      const at = from + html.slice(from, end).trimEnd().length
      edits.push({ from: at, to: at, text: extra })
    }
    if (edits.length > count) tags.push({ from, to: tag.end })
  }
  if (!edits.length) return { source: html, ranges, tags }
  const changes: { from: number; to: number; inserted: number }[] = []
  const source = applyTextPatches(html, edits, (_, { from, to, text }) => {
    changes.push({ from, to, inserted: text.length })
  })
  changes.reverse()
  const mapped = tags.map(tag => mapAcknowledgedRange(tag, changes))
  // A host replacement can straddle a tiny authored span inside a duration.
  // The returned start tag covers that span in full.
  const retained = ranges?.filter(range => !tags.some(tag => tag.from <= range.from && tag.to >= range.to))
  return { source, tags: mapped, ranges: retained && [...retained.map(r => mapAcknowledgedRange(r, changes)), ...mapped] }
}
