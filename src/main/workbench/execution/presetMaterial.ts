import type { AgentFileContext, AgentFileService } from '../../../core/tools/AgentFileTools'
import type { ExecutionRunRecord } from '../../../shared/workbench/execution'
import type { ExecutionFileReference } from '../../../shared/workbench/fileContext'

export const presetSummaryLimit = 2400
export type PresetRun = Pick<AgentFileContext, 'permission' | 'boundPaths' | 'readOnlyRoots'> & {
  record: ExecutionRunRecord
  controller: AbortController
}
export type PresetRead = Omit<PresetRun, 'record' | 'controller'> & {
  record: Pick<ExecutionRunRecord, 'input' | 'documentPaths' | 'runId'>
  controller: Pick<AbortController, 'signal'>
}

/** Reuse the parent run's authorization. A model-authored plan is never a source of paths. */
export async function readPresetMaterial(run: PresetRead, files: AgentFileService | undefined, path: string,
  reference?: Pick<ExecutionFileReference, 'fileVersion' | 'bindingVersion'>) {
  const { record: { runId, input }, controller: { signal } } = run
  if (!files?.readCurrentMaterial || !input.workspaceRoot || run.permission === 'read-only')
    throw new Error('请在可写工作区选择原始材料。')
  signal.throwIfAborted()
  const source = await files.readCurrentMaterial({ runId, workspaceRoot: input.workspaceRoot, permission: run.permission,
    boundPaths: run.boundPaths, readOnlyRoots: run.readOnlyRoots, signal, assertActive: () => signal.throwIfAborted(),
    conversationHomeRoot: input.conversationHomeRoot, conversationHome: input.conversationHome }, path, reference)
  signal.throwIfAborted()
  return source
}
