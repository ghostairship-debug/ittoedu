import { analyzeHtmlAuthoringRecords, HTML_IMAGE_LAYOUT_ID } from '../htmlAuthoringRecords'
import { indexHtmlElements, parseHtmlStartTag } from '../htmlSourceScanner'
import { applyDirectEdit, mapDirectEdit, type DirectEditTarget } from './directEditFacade'

/** Count the known Guoling replay payloads in UTF-8, including their tags.
 * Standalone exports also used an unlabelled script. Do not count ordinary
 * document text, or count the same consumer again by its function names. */
export function replayScriptBytes(html: string): number {
  const encoder = new TextEncoder()
  const analysis = analyzeHtmlAuthoringRecords(html)
  let bytes = 0
  for (const { start, end } of analysis.omitted) {
    // Reader layout only measures ordinary paragraph images. It contains
    // neither source bindings nor a list of edits to replay.
    if (parseHtmlStartTag(html, start)?.attributes.some(a => a.name === 'id' && a.decodedValue === HTML_IMAGE_LAYOUT_ID)) continue
    bytes += encoder.encode(html.slice(start, end)).length
  }
  const source = analysis.source
  const replay = /domTextOverrides|domTextOverrideRealmSource|createPageTextOverrides|__cwPageTextOverrides|__cwHtmlAuthoringConsumer|\/\*cw-sink\*\/|<!--cw-text:t/i
  for (const { name, full, startTag } of indexHtmlElements(source).elements) {
    if (name === 'iframe') {
      const child = parseHtmlStartTag(source, startTag.start)?.attributes.find(a => a.name === 'srcdoc')
      if (child?.decodedValue) bytes += replayScriptBytes(child.decodedValue)
    }
    if (name !== 'script') continue
    const script = source.slice(full.start, full.end)
    if (replay.test(script)) bytes += encoder.encode(script).length
  }
  return bytes
}

type Observation = { source: string; renderedValue: string }
type RemapProbe = {
  before: string
  after: string
  target: DirectEditTarget
  nextValue: string
  /** Write only to an isolated disposable copy, never the user's file. */
  save(source: string): Promise<void> | void
  /** Reopen that copy in a fresh runtime and observe the same node or CSS
   * declaration independently of the source mapper and its proposed value. */
  coldOpen(): Promise<Observation> | Observation
}

/** Probe a single operation on a proposed revision. No model, old source
 * offsets or live editing state participate in write, reopen or undo. */
export async function organizeRemapVerify(probe: RemapProbe) {
  const { before, after, target, nextValue } = probe
  const beforeLevel = mapDirectEdit(before, target).level
  const mapped = mapDirectEdit(after, target)
  const report = { beforeLevel, afterLevel: mapped.level, replayBytes: replayScriptBytes(after) }
  const fail = (reason: string) => ({ ...report, verified: false as const, reason })
  if (report.replayBytes) return fail('整理稿仍包含持久回放。')
  if (mapped.status === 'rejected') return fail(mapped.reason)
  const original = target.kind === 'text' ? target.hit.rawText
    : target.kind === 'list' ? target.rawText : after.slice(mapped.start, mapped.end)
  if (original === nextValue) return fail('验真需要使用不同于原值的内容。')
  const edit = applyDirectEdit(after, target, nextValue)
  if (edit.status === 'rejected') return fail(edit.reason)
  if (edit.source === after) return fail('源码未发生变化。')
  const changedTarget: DirectEditTarget = target.kind === 'text'
    ? { ...target, hit: { ...target.hit, rawText: nextValue } }
    : target.kind === 'list' ? { ...target, rawText: nextValue } : target

  async function reopen(source: string) {
    await probe.save(source)
    const opened = await probe.coldOpen()
    report.replayBytes = replayScriptBytes(opened.source)
    return opened
  }

  const changed = await reopen(edit.source)
  if (report.replayBytes) return fail('保存后出现持久回放。')
  const restored = edit.undo(changed.source)
  if (restored !== after) return fail('冷开的源码与修改版本不符，未覆盖副本。')
  if (changed.renderedValue !== nextValue) return fail('冷开后目标没有显示修改值。')
  const remapped = mapDirectEdit(changed.source, changedTarget)
  if (remapped.status === 'rejected') return fail(remapped.reason)
  if (remapped.level !== mapped.level || remapped.start !== mapped.start)
    return fail('冷开后映射指向了不同的来源。')

  const undone = await reopen(restored)
  if (report.replayBytes) return fail('撤销后出现持久回放。')
  if (undone.source !== after || undone.renderedValue !== original)
    return fail('撤销后冷开未恢复整理稿与目标原值。')
  return { ...report, verified: true as const }
}
