import { z } from 'zod'
import type { ExecutionToolRecord } from '../../shared/workbench/execution'
import { ToolError } from './ToolError'
import { nativeFrameSource } from '../../shared/html/nativeFrameSource'
import { filePatchEdit, matchTextPatches, patchFrame, UnmatchedPatchEdit, type FilePatch } from './textPatchMatch'

type Frame = ReturnType<typeof patchFrame>

export class PatchMismatch extends ToolError {
  constructor(error: UnmatchedPatchEdit, retry: string, version: string, expectedFrame?: Frame) {
    const issue = expectedFrame === 'original'
      ? `第 ${error.entry} 处原件补丁未匹配，整组未提交。请补足原件中唯一的 oldText，勿用外层 range。`
      : error.message
    super('patch-mismatch', issue + `\n同版更正可只传 retry、omit=[${error.entry}] 和 edits。按 omit 原项号依次替换，缺项删除，多余追加，其余照原顺序一并提交。`,
      { retry, version, ...(expectedFrame && { expectedFrame }) })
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
      throw new PatchMismatch(error, operationId, version, html && nativeFrameSource(source) ? patchFrame(patch, source) : undefined)
    throw error
  }
}

const correction = z.strictObject({ retry: z.string().min(1), omit: z.array(z.number().int().positive()).min(1),
  edits: z.array(filePatchEdit).optional() })

/** Expand before normal parsing, authorization, version checks and journaling.
 * A correction cannot provide a different file, target or expected version. */
export function correctFailedPatch(input: unknown, tools: readonly ExecutionToolRecord[]) {
  if (!input || typeof input !== 'object' || !('retry' in input)) return input
  const { retry, omit, edits = [] } = correction.parse(input)
  for (const tool of tools) {
    if (tool.call.name !== 'file.patch' || tool.origin || tool.state !== 'returned' || tool.notInvokedReason
      || tool.result?.kind !== 'error' || tool.result.code !== 'patch-mismatch') continue
    const proof = tool.result.data as { retry?: string; version?: string; expectedFrame?: Frame } | undefined
    if (proof?.retry !== retry || !proof.version) continue
    const original = tool.call.input as { edits: unknown[] }
    const removed = new Set(omit)
    if (removed.size !== omit.length || omit.some(index => index > original.edits.length))
      throw new Error('omit 需为原补丁中不重复的项号，从 1 开始。')
    const corrected = original.edits.slice()
    omit.forEach((index, i) => { corrected[index - 1] = edits[i] })
    return { ...original, expectedVersion: proof.version, ...(proof.expectedFrame && { expectedFrame: proof.expectedFrame }),
      edits: [...corrected.filter(edit => edit !== undefined), ...edits.slice(omit.length)] }
  }
  throw new Error('仅可更正本次运行中匹配失败且整组未提交的补丁。请使用失败回执中的 retry。')
}
