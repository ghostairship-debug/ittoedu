import { committedFact } from '../../../core/tools/modelToolResult'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { ExecutionToolRecord } from '../../../shared/workbench/execution'
import type { ToolTarget } from '../../../shared/workbench/tools'
import type { ProgramLayoutInput, ProgramLayoutReport } from '../observation/programLayout'
import { programEditProof, type ProgramEditProof } from './programEditProof'

export type ProgramLayoutCheck = (input: ProgramLayoutInput) => Promise<ProgramLayoutReport>
interface ProgramVerification {
  source?: ProgramEditProof
  layout?: ProgramLayoutReport
  note?: string
}

/** Only compare the two revisions actually covered by this receipt. A late
 * observation must never convert a successful write into a retryable failure. */
export async function verifyProgramEdit(tool: ExecutionToolRecord, before: DocumentSnapshot,
  current: () => DocumentSnapshot, selection: readonly ToolTarget[], selector: ProgramLayoutInput['selector'] | undefined,
  measure: ProgramLayoutCheck | undefined, signal: AbortSignal) {
  const result = tool.result
  const receipt = committedFact(tool.call.name, result)
  if (!result || receipt?.status !== 'applied' || receipt.documentId !== before.documentId) return
  const verification: ProgramVerification = {}
  try {
    const after = current()
    if (before.revision !== receipt.beforeRevision || after.revision !== receipt.revision
      || before.epoch !== after.epoch || before.documentId !== after.documentId) {
      verification.note = '核对期间当前稿有其他改动，未归因到这次修改。'
    } else {
      verification.source = programEditProof(before, after, selection, receipt.appliedChanges?.affectedTargets)
      if (measure && selector && verification.source?.stylesChanged && !signal.aborted) {
        verification.layout = await measure({ before, after, selector, signal })
      }
    }
  } catch (error) {
    verification.note = '修改已提交，自动核对未完成。' + (error instanceof Error ? error.message : '')
  }
  if (!verification.source && !verification.note) return
  if (result.kind === 'read') tool.result = { ...result, data: { ...result.data as object, verification } }
  else if (result.kind === 'document-operation') {
    const checked = { ...result, verification }
    tool.result = checked
  }
}

function verificationOf(tool?: ExecutionToolRecord) {
  const result = tool?.result
  const data = result?.kind === 'read' ? result.data : result
  return (data as { verification?: ProgramVerification } | undefined)?.verification
}

export function programLayoutIssues(tool?: ExecutionToolRecord) {
  return verificationOf(tool)?.layout?.issues ?? []
}

export function programVerificationSummary(tool?: ExecutionToolRecord) {
  const verification = verificationOf(tool)
  if (!verification) return ''
  const { source, layout, note } = verification
  const lines: string[] = []
  if (source?.members?.totalChanged) {
    const { changed, totalChanged, unchanged } = source.members
    lines.push('已更新 ' + changed.join('、') + (totalChanged > changed.length ? ' 等 ' + totalChanged + ' 份作者文件' : '')
      + (unchanged ? '，另有 ' + unchanged + ' 份作者文件未改动' : '') + '。')
  }
  if (source?.routeChanges?.length) lines.push(...source.routeChanges)
  else if (source?.unchanged.length) lines.push('已核对' + source.unchanged.join('、') + '未变。')
  if (layout) {
    const widths = layout.viewports.map(v => {
      const gaps = v.gapPx?.map(x => Math.round(x * 10) / 10)
      return (v.selector ? v.selector + ' ' : '') + v.width + 'px 视口' + (gaps?.length ? '图文间距 ' + gaps.join(' / ') + 'px' : '')
        + (v.peersCompared ? '，' + v.peersCompared + ' 个同类元素中'
          + (v.peersChanged ? v.peersChanged + ' 个基础样式有变化' : '基础样式均未变') : '')
    })
    if (widths.length) lines.push('实测 ' + widths.join('。') + '。')
    if (layout.issues.length) lines.push(layout.issues.join('。') + '。')
    if (layout.status !== 'measured') lines.push(layout.note || '部分布局未能实测。')
  }
  if (note) lines.push(note)
  return lines.join('')
}
