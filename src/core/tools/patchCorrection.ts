import { z } from 'zod'
import type { DocumentSnapshot } from '../../shared/workbench/document'
import type { ObservedBaseline } from './sourceEdit'
import type { ExecutionToolRecord } from '../../shared/workbench/execution'
import { ToolError } from './ToolError'
import { nativeFrameSource } from '../../shared/html/nativeFrameSource'
import { filePatchEdit, matchTextPatches, patchFrame, UnmatchedPatchEdit, type FilePatch } from './textPatchMatch'

type Frame = ReturnType<typeof patchFrame>

export class PatchMismatch extends ToolError {
  readonly failed: number[]
  constructor(error: UnmatchedPatchEdit, readonly retry: string, version: string, readonly expectedFrame?: Frame) {
    const issue = expectedFrame === 'original'
      ? `第 ${error.failed.join('、')} 处原件补丁未匹配，整组未提交。请补足原件中唯一的 oldText，勿用外层 range。`
      : error.message
    super('patch-mismatch', issue + `\n更正时传原目标、retry、omit=[${error.failed}]，按项号依次替换，缺项删除，其余原序提交。`,
      { retry, version, failed: error.failed, ...(expectedFrame && { expectedFrame }) })
    this.failed = error.failed
  }
  receipt() {
    return { kind: 'error' as const, code: this.code, message: this.message, data: this.data }
  }
}

/** Only a rejected plan on this exact author version can be corrected. */
export function planVersionedPatch(operationId: string, version: string, source: string, patch: FilePatch, html: boolean, base = source) {
  try { return matchTextPatches(source, patch, html, base) }
  catch (error) {
    // Only a separately editable original has two distinct patch scopes.
    if (error instanceof UnmatchedPatchEdit && base === source)
      throw new PatchMismatch(error, operationId, version, html && nativeFrameSource(source) ? patchFrame(patch, base) : undefined)
    throw error
  }
}

const correction = z.strictObject({ retry: z.string().min(1), omit: z.array(z.number().int().positive()).min(1),
  edits: z.array(filePatchEdit).optional() })

type Group = { edits: z.infer<typeof filePatchEdit>[] }

function rejectedGroup(retry: string, tools: readonly ExecutionToolRecord[]) {
  for (const tool of tools) {
    if (tool.call.name !== 'file.patch' || tool.origin || tool.state !== 'returned' || tool.notInvokedReason
      || tool.result?.kind !== 'error' || tool.result.code !== 'patch-mismatch') continue
    const proof = tool.result.data as { retry?: string; version?: string; expectedFrame?: Frame } | undefined
    if (proof?.retry !== retry || !proof.version) continue
    const original = tool.call.input as Group
    if (original?.edits) return { original, version: proof.version, frame: proof.expectedFrame }
  }
  throw new Error('仅可更正本次运行中匹配失败且整组未提交的补丁。请使用失败回执中的 retry。')
}

function correctedEdits<T>(original: readonly T[], omit: number[], changes: T[]) {
  if (!omit.length || new Set(omit).size !== omit.length || omit.some(i => i < 1 || i > original.length))
    throw new Error('omit 需为原补丁中不重复的项号，从 1 开始。')
  const corrected: (T | undefined)[] = original.slice()
  omit.forEach((index, i) => { corrected[index - 1] = changes[i] })
  const edits = [...corrected.filter((edit): edit is T => edit !== undefined), ...changes.slice(omit.length)]
  if (!edits.length) throw new Error('更正后补丁为空，整组未提交。')
  return edits
}

type Change = { old: string; text: string }
export type RejectedPatch = Pick<DocumentSnapshot, 'documentId' | 'epoch' | 'revision'> & {
  changes: Change[]
  observed?: ObservedBaseline
  error: PatchMismatch
}

export function correctAuthorPatch(input: { retry?: string; omit?: number[]; changes?: Change[] },
  current: DocumentSnapshot | undefined, rejected: RejectedPatch | undefined, repair: boolean) {
  const { retry, changes } = input
  if (!retry) {
    if (!changes || input.omit) throw new Error('patch 需要 changes，omit 仅用于 retry。')
    return { changes }
  }
  if (!rejected || retry !== rejected.error.retry || !current
    || rejected.documentId !== current.documentId || rejected.epoch !== current.epoch)
    throw new Error('补丁更正与当前文档或失败回执不符，未提交。')
  if (!changes && !input.omit) throw new Error('请提供更正内容或明确要删除的项号。')
  const omit = input.omit ?? rejected.error.failed
  if (repair && (omit.length !== changes?.length || omit.some((index, i) =>
    !rejected.error.failed.includes(index) || changes[i]?.text !== rejected.changes[index - 1]?.text)))
    throw new Error('本轮仅可更正 failed 项的原文，不能追加修改或改写替换内容。')
  return { changes: correctedEdits(rejected.changes, omit, changes ?? []), correction: rejected }
}

/** Expand before normal parsing, authorization, version checks and journaling.
 * A correction cannot provide a different file, target or expected version. */
export function correctFailedPatch(input: unknown, tools: readonly ExecutionToolRecord[]) {
  if (!input || typeof input !== 'object' || !('retry' in input)) return input
  const { retry, omit, edits = [] } = correction.parse(input)
  const { original, version, frame } = rejectedGroup(retry, tools)
  return { ...original, expectedVersion: version, ...(frame && { expectedFrame: frame }),
    edits: correctedEdits(original.edits, omit, edits) }
}
