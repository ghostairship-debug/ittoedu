import { createGlxModel } from '../../../../core/drivers/GlxV2Driver'
import type { DocumentHostService } from '../../DocumentHostService'
import { createGlxProjectSession } from '../../glx/GlxV2ProjectAdapter'
import type { ExternalMcpServiceOptions } from '../ExternalMcpService'
import type { GlxWorkingCopyHost, GlxWorkingCopyResult } from '../GlxWorkingCopyBridge'

/** Preserve the entire pending batch as ordinary files in an independent,
 * protected draft. Only the recovery document ID goes to the conversation. */
function recoveryModel(result: Extract<GlxWorkingCopyResult, { status: 'conflict' }>) {
  const files: Record<string, Uint8Array> = {}
  const put = (path: string, value?: string | Uint8Array) => {
    if (value !== undefined) files[path] = typeof value === 'string' ? Buffer.from(value) : value
  }
  for (const { path, base, human, humanPath } of result.conflicts) {
    put('base/' + path, base)
    put('current/' + (humanPath ?? path), human)
  }
  for (const { path, external } of result.pending) put('proposal/' + path, external)
  const lines = ['外接修改尚未合并。原工程保留当前稿。', '冲突文件的基稿在 base，当前稿在 current，外接提议在 proposal。',
    ...result.conflicts.map(item => {
      if (item.reason === 'missing-source') return '当前稿仍在使用，未删除　' + item.path
      if (item.reason === 'source-exists') return '路径冲突　' + item.path + '　当前稿　' + item.humanPath
        + (item.human === undefined ? '（流式媒体保留在原工程中）' : '')
      return '冲突　' + item.path
    }),
    ...result.pending.map(item => (item.external === undefined ? '提议删除　' : '提议写入　') + item.path)]
  files['index.html'] = Buffer.from('<!doctype html><meta charset="utf-8"><title>外接修改恢复</title><pre>'
    + lines.join('\n').replaceAll('&', '&amp;').replaceAll('<', '&lt;') + '</pre>')
  return createGlxModel({ title: '外接修改恢复', entry: 'index.html', files })
}

type Provider = NonNullable<NonNullable<ExternalMcpServiceOptions['managedConversation']>['workingCopySession']>

/** Bind only the submitted session. The same DocumentSession owns human
 * edits, MCP operations and the final single undoable merge. */
export function acpGlxWorkingCopy(documents: Pick<DocumentHostService, 'registry' | 'createGlxRecovery'>): Provider {
  return async ({ documentId, epoch, revision, runId, assertActive }) => {
    const owner = documents.registry.get(documentId)
    const driver = owner.glx
    if (!driver) return
    const check = () => {
      assertActive()
      if (documents.registry.get(documentId) !== owner || owner.readIdentity().epoch !== epoch)
        throw new Error('工程会话已更换，未合并外接修改。')
    }
    const draft = await owner.drain()
    check()
    if (draft.revision !== revision) throw new Error('工程在准备工作副本期间有变化，请重新读取当前稿。')
    const media: NonNullable<GlxWorkingCopyHost['media']> = Object.create(null)
    for (const [path, ref] of Object.entries(draft.model.resources.glx!.media)) {
      const source = driver.mediaSource(ref)
      if (!source) throw new Error('工作副本无法读取当前工程的媒体。')
      media[path] = { digest: ref.digest, stream: () => source.stream(ref.storageRef) }
    }
    return {
      session: createGlxProjectSession(owner, { runId, assertActive: check }),
      temporaryRoot: driver.workspace, media,
      recover: async result => {
        check()
        return (await documents.createGlxRecovery(documentId, recoveryModel(result))).documentId
      },
    }
  }
}
