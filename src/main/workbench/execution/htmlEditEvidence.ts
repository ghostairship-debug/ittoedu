import { inspectHtmlSource, type HtmlSourceNode } from '../../../shared/html/htmlSourceStructure'
import { inspectProgramDataRows } from '../../../shared/html/programDataRows'
import { mapDirectEdit } from '../../../shared/html/v2/directEditFacade'
import { glxMotionTracks } from '../../../shared/html/v2/glxMotion'
import { inspectFlowHtml } from '../../../core/v2/glxFlowHtml'
import type { ToolResult } from '../../../shared/workbench/tools'
import type { HtmlActionObservation } from '../observation/HtmlActionService'

export type HtmlPagePatch = { beforeRevision: number; changedText?: string }
type Identity = Pick<HtmlActionObservation['identity'], 'documentId' | 'epoch' | 'revision'>
type Obstacle = { at: string; issue: string }

/** Source hints only. Neither a literal nor a data row proves that the running
 * page displays it, or that a user has edited the corresponding instance. */
export function htmlEditEvidence(source: string, replacement?: string) {
  const scope = { scope: 'source-sample', directEdit: 'untested' } as const
  try {
    const examples: { text: string; mapped: boolean; reason?: string }[] = []
    const obstacles: Obstacle[] = []
    const changed = replacement?.trim() && source.indexOf(replacement) >= 0 &&
      source.indexOf(replacement) === source.lastIndexOf(replacement) ? replacement : undefined
    let changedMapped = false
    let total = 0
    function visit(parent: HtmlSourceNode) {
      if (parent.kind !== 'element' || ['head', 'template', 'noscript', 'iframe', 'textarea', 'canvas'].includes(parent.name)) return
      for (const child of parent.children) {
        if (child.kind !== 'text') { visit(child); continue }
        if (!child.value || !child.address) continue
        total++
        // The native mapper re-resolves each hit against the complete document.
        const replaced = changed !== undefined && child.value === changed &&
          source.slice(child.address.from, child.address.to) === changed
        if (examples.length >= 3 && !replaced) continue
        const result = mapDirectEdit(source, { kind: 'text', hit: {
          tag: parent.name, id: parent.attributes.id, className: parent.attributes.class, rawText: child.value,
        } })
        const mapped = result.status === 'mapped' && result.start === child.address.from && result.end === child.address.to
        if (replaced) changedMapped = mapped
        const text = child.value.trim().replace(/\s+/g, ' ').slice(0, 24)
        if (!mapped && result.status === 'rejected' && ['ambiguous', 'script-overwrites-text'].includes(result.reason)) {
          const at = parent.attributes.id ? '#' + parent.attributes.id.slice(0, 64) : parent.name + '@' + child.address.from
          const issue = result.reason === 'ambiguous' ? '同名文字无法唯一定位，需分别修改时可拆成独立数据项' : '脚本可能重写这段文字'
          const item = { at, issue }
          if (replaced) obstacles.unshift(item)
          else obstacles.push(item)
        }
        if (examples.length >= 3) continue
        examples.push(mapped ? { text, mapped } : { text, mapped, reason: result.status === 'rejected' ? result.reason : 'different-source' })
      }
    }
    inspectHtmlSource(source).roots.forEach(visit)
    const mapped = examples.filter(item => item.mapped).length
    const dataRows = inspectProgramDataRows(source).reduce((sum, group) => sum + group.rows.length, 0)
    const actions = /\breader\b|data-(?:jump|camera)/.test(source) ? inspectFlowHtml(source) : []
    const timings = glxMotionTracks(source)
    for (const item of actions) {
      if (item.computed?.length) obstacles.push({ at: (item.selector || item.label).slice(0, 64), issue: '去向由程序计算，无法直接指定固定终点' })
    }
    for (const track of timings) {
      if (track.kind === 'waapi' && track.duration === undefined)
        obstacles.push({ at: (track.selector + ' · ' + track.name).slice(0, 64), issue: '未定位到可调的时长，需要调整时可只把这段时长提为普通参数' })
    }
    const candidates = { destinations: actions.reduce((n, item) => n + item.routes.filter(r =>
      r.to && (r.original || r.site || r.program?.write)).length, 0), durations: timings.filter(t => t.duration !== undefined).length }
    return { ...scope, text: { total, sampled: examples.length, mapped, unresolved: examples.length - mapped },
      dataRows, examples, candidates, changedMapped, obstacles: obstacles.slice(0, 3) }
  } catch {
    return { ...scope, status: 'unavailable' as const }
  }
}

/** A successful source patch, matching text on the reloaded page and a native
 * edit are different observations. Never infer one from the other. */
export function htmlEditReceipt(source: string, id?: Identity, patch?: HtmlPagePatch,
  frames: (ToolResult | undefined)[] = [], checked?: ToolResult) {
  const sample = htmlEditEvidence(source, patch?.changedText)
  const rendered = (result?: ToolResult, interaction = false) => {
    if (!id || !('changedMapped' in sample) || !sample.changedMapped || !patch?.changedText || result?.kind !== 'read') return
    const data = result.data as Partial<HtmlActionObservation>
    const actual = data?.identity
    if (!actual || actual.documentId !== id.documentId || actual.epoch !== id.epoch || actual.revision !== id.revision ||
        data.readyState !== 'complete' || data.errors?.some(error => error.level !== 'warning') ||
        interaction && (data.actionReceipt?.application !== 'applied' || data.actionReceipt.observation !== 'complete')) return
    const text = patch.changedText.trim().replace(/\s+/g, ' ')
    return Array.isArray(data.structure) && data.structure.filter(value => value === text).length === 1
  }
  // A responsive page may show this text in only one layout. A failed or
  // stale observation, however, cannot be masked by the other viewport.
  const observations = frames.map(frame => rendered(frame))
  const sourceWrite = id && patch && id.revision > patch.beforeRevision && {
    operation: 'file.patch', revision: id.revision,
    afterRender: observations.includes(true) && !observations.includes(undefined) ? 'text-observed' : 'unverified',
    ...(rendered(checked, true) && { afterInteraction: 'text-observed' }),
  }
  // Successful samples and authored text stay local. Only located obstacles
  // warrant space in the normal creation receipt.
  return { scope: sample.scope, directEdit: sample.directEdit,
    ...('status' in sample && { status: sample.status }), ...(sourceWrite && { sourceWrite }),
    ...('obstacles' in sample && sample.obstacles.length && { obstacles: sample.obstacles }) }
}
