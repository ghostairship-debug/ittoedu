import { documentDigest } from '../../../core/documents/documentDigest'
import type { ExecutionRunRecord } from '../../../shared/workbench/execution'
import type { NativeTaskTargetReceipt } from '../../../shared/workbench/delegation'
import type { NativeDocumentGrant, PreparedTaskSource } from '../../../shared/workbench/toolPorts'

export interface FrozenNativeTaskTargetContext {
  context: Record<string, unknown>
  verification: 'host-job-receipt' | 'full-source-digest' | 'host-identity-summary'
}

const instructionPrefix = '完成父任务委派的这一个独立工作单元。'
const briefMarker = '共享约定、目标、来源版本和成果如下：\n'
const fail = (reason: string): never => {
  throw Object.assign(new Error('原子任务目标上下文无法核验：' + reason), { code: 'native-task-target-unverified' })
}
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('需要完整的宿主对象')
  return value as Record<string, unknown>
}
const array = (value: unknown): unknown[] => {
  if (!Array.isArray(value)) fail('需要完整的宿主列表')
  return value as unknown[]
}
const string = (value: unknown): string => {
  if (typeof value !== 'string' || !value.trim()) fail('身份或路径为空')
  return value as string
}
const revision = (value: unknown): number => {
  if (!Number.isSafeInteger(value) || Number(value) < 0) fail('文档版本无效')
  return value as number
}
const surfaceKey = (value: unknown): string => {
  const target = object(value)
  if (target.kind !== 'course-surface' || target.stateId !== undefined && target.stateId !== null
    && (typeof target.stateId !== 'string' || !target.stateId)) fail('不是精确的正式页面授权')
  return JSON.stringify([string(target.surfaceId), target.stateId ?? null])
}
const uniqueKeys = (values: unknown[]): Set<string> => {
  const keys = values.map(surfaceKey)
  if (!keys.length || new Set(keys).size !== keys.length) fail('页面授权为空或重复')
  return new Set(keys)
}
const sameSet = (left: ReadonlySet<string>, right: ReadonlySet<string>): boolean =>
  left.size === right.size && [...left].every(value => right.has(value))

/** Validate identity facts independently of a prompt or mutable source copy. */
export function nativeTaskTargetReceiptContexts(receipt: NativeTaskTargetReceipt, paths: readonly string[]):
  Map<string, FrozenNativeTaskTargetContext> {
  if (object(receipt).version !== 1) fail('原Job目标回执版本无效')
  const document = object(receipt.document)
  revision(document.revision)
  string(document.documentId); string(document.epoch)
  if (Object.hasOwn(document, 'parentLease')) fail('目标回执不能保存可复用的写租约')
  const targets = document.targets === undefined ? [document.target] : array(document.targets)
  const allowed = uniqueKeys(targets)
  if (!allowed.has(surfaceKey(document.target))) fail('原Job主目标不在完整页面范围内')
  const wanted = new Set(paths.map(string))
  if (!wanted.size || wanted.size !== paths.length) fail('请求范围为空或重复')
  const result = new Map<string, FrozenNativeTaskTargetContext>(), captured = new Set<string>()
  for (const value of array(receipt.contexts)) {
    const context = object(value), path = string(context.path)
    if (!wanted.has(path) || result.has(path)) fail('原Job逻辑路径缺失、重复或已被替换')
    revision(context.revision)
    // A user continuation can retain an earlier stable observation while its
    // freshly issued document authority starts at a later revision.
    if (context.documentId !== document.documentId || context.epoch !== document.epoch)
      fail('原Job目标不属于原文档会话')
    string(context.fileKind)
    if (context.currentPath !== undefined) string(context.currentPath)
    const target = object(context.target), container = object(target.container)
    if (target.kind !== 'container' || container.kind !== 'surface') fail('原Job目标不是精确正式页面')
    const surfaceId = string(container.surfaceId), editing = context.editingContext === undefined ? undefined : object(context.editingContext)
    if (editing && editing.surfaceId !== surfaceId) fail('展示状态不属于原页面')
    const key = surfaceKey({ kind: 'course-surface', surfaceId, ...(editing ? { stateId: editing.stateId } : {}) })
    if (!allowed.has(key) || captured.has(key)) fail('原Job稳定页面或展示状态不在原精确范围内')
    captured.add(key)
    result.set(path, { context: structuredClone(context), verification: 'host-job-receipt' })
  }
  if (result.size !== wanted.size || !sameSet(allowed, captured)) fail('原Job逐页身份未完整覆盖原授权')
  return result
}

/** Called by the Job owner while accepting complete host-frozen target sources. */
export function captureNativeTaskTargetReceipt(input: {
  ownerRunId: string; document: NativeDocumentGrant; paths: readonly string[]; sources: readonly PreparedTaskSource[]
}): NativeTaskTargetReceipt {
  const prefix = 'task-target:' + string(input.ownerRunId)
  const sources = input.sources.filter(source => source.source.startsWith('task-target:'))
  const ids = new Set(sources.map(source => source.source))
  if (sources.length !== input.paths.length || ids.size !== sources.length
    || !(sources.length === 1 && ids.has(prefix) || sources.every((_source, index) => ids.has(prefix + ':' + index))))
    fail('原Job逐页来源不属于本次任务或不完整')
  const contexts = sources.map(source => {
    if (source.mimeType !== 'application/json' || !source.bytes.byteLength) fail('原Job目标来源格式无效')
    let context: Record<string, unknown>
    try { context = object(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(source.bytes))) }
    catch { return fail('原Job目标来源不是完整JSON') }
    if (source.version !== documentDigest(context)) fail('原Job目标来源摘要不符')
    if (revision(context.revision) < input.document.revision) fail('本次目标捕获早于当前页授权')
    const { inputs: _inputs, ...identity } = context
    return identity
  })
  const { documentId, epoch, revision: grantRevision, target, targets } = input.document
  const receipt: NativeTaskTargetReceipt = { version: 1,
    document: structuredClone({ documentId, epoch, revision: grantRevision, target, ...(targets ? { targets } : {}) }), contexts }
  nativeTaskTargetReceiptContexts(receipt, input.paths)
  return receipt
}

/** New Jobs read their durable host receipt. The original host-authored RunStore
 * input is a narrow compatibility path only when that field is absent. */
export function frozenNativeTaskTargetContexts(input: {
  ownerRunId: string; jobId: string; childRunId: string; child: ExecutionRunRecord; paths: readonly string[];
  receipt?: NativeTaskTargetReceipt
}): Map<string, FrozenNativeTaskTargetContext> {
  const { ownerRunId, jobId, childRunId, child, paths } = input
  string(ownerRunId); string(jobId); string(childRunId)
  if (child.runId !== childRunId || child.delegatedBy?.runId !== ownerRunId || child.delegatedBy.jobId !== jobId
    || ['queued', 'running', 'stopping'].includes(child.status)) fail('原父作业与终态子运行不一致')
  const wanted = new Set(paths.map(string))
  if (!wanted.size || wanted.size !== paths.length) fail('请求范围为空或重复')

  if (input.receipt !== undefined) {
    const result = nativeTaskTargetReceiptContexts(input.receipt, paths), document = input.receipt.document
    const grant = child.input.documents.length === 1 ? child.input.documents[0] : undefined
    const allowed = uniqueKeys(document.targets ?? [document.target])
    if (!grant || grant.documentId !== document.documentId || grant.epoch !== document.epoch
      // Engine.start may advance the observed revision while mapping these same
      // stable pages after unrelated producers committed. It cannot change their scope.
      || revision(grant.revision) < document.revision || !sameSet(allowed, uniqueKeys([...grant.writable]))
      || grant.selection && !sameSet(allowed, uniqueKeys([...grant.selection])))
      fail('原Job目标回执与子运行精确授权不一致')
    return result
  }

  // Match NativeTaskRunner.requirementsReference: a resumed worker has exactly
  // one new host wrapper. Its inherited original instruction is not a fallback.
  const prefixes = [
    '来自父智能体 ' + ownerRunId + ' 的续接要求（不是用户追加授权）：\n',
    '用户在子任务视图续接已授权正式页面；仍仅使用本次宿主派生的页范围：\n',
    '用户在子任务视图续接当前独立候选；正式文档仍由父任务采用：\n',
  ]
  const continuations = (child.input.context ?? []).flatMap(message => {
    if (message.role !== 'user' || typeof message.content !== 'string') return []
    const text = message.content, prefix = prefixes.find(value => text.startsWith(value))
    return prefix ? [text.slice(prefix.length)] : []
  })
  if (continuations.length > 1 || child.continuedFrom && continuations.length !== 1)
    fail('缺少唯一的宿主续接上下文')
  const instruction = continuations[0] ?? child.input.instruction
  const marker = instruction.indexOf(briefMarker)
  if (!instruction.startsWith(instructionPrefix) || marker < instructionPrefix.length
    || marker !== instruction.lastIndexOf(briefMarker)) fail('缺少唯一的原宿主简报')
  let brief: Record<string, unknown>
  try { brief = object(JSON.parse(instruction.slice(marker + briefMarker.length))) }
  catch { return fail('原宿主简报不是完整JSON') }
  if (brief.replyToParentJob !== jobId || brief.delivery !== 'document') fail('简报不属于原正式页面作业')

  if (child.input.documents.length !== 1) fail('正式页面来源没有唯一文档授权')
  const grant = child.input.documents[0]!, grantRevision = revision(grant.revision)
  string(grant.documentId); string(grant.epoch)
  const allowed = uniqueKeys([...grant.writable]), formal = object(brief.formalPage)
  const formalTargets = formal.targets === undefined ? [formal.target] : array(formal.targets)
  if (formal.documentId !== grant.documentId || !sameSet(allowed, uniqueKeys(formalTargets))
    || !allowed.has(surfaceKey(formal.target))
    || grant.selection && !sameSet(allowed, uniqueKeys([...grant.selection]))) fail('正式页面说明与原精确授权不一致')

  const sources = array(brief.sources).map(object), byPath = new Map<string, Record<string, unknown>>()
  for (const source of sources) {
    const path = string(source.path)
    if (byPath.has(path)) fail('冻结来源路径重复')
    byPath.set(path, source)
  }
  const prefix = 'task-target:' + ownerRunId
  const targets = sources.filter(source => typeof source.source === 'string' && source.source.startsWith('task-target:'))
  const sourceIds = targets.map(source => string(source.source))
  const indexed = targets.every((_source, index) => sourceIds.includes(prefix + ':' + index))
  if (targets.length !== wanted.size || new Set(sourceIds).size !== sourceIds.length
    || !(indexed || targets.length === 1 && sourceIds[0] === prefix)) fail('逐页来源不属于原任务或不完整')

  const result = new Map<string, FrozenNativeTaskTargetContext>(), capturedTargets = new Set<string>()
  for (const source of targets) {
    if (source.mimeType !== 'application/json' || typeof source.version !== 'string' || !/^[a-f0-9]{64}$/.test(source.version)
      || !Number.isSafeInteger(source.byteLength) || Number(source.byteLength) < 1) fail('目标来源版本或字节数无效')
    let context: Record<string, unknown>, verification: FrozenNativeTaskTargetContext['verification']
    if (Object.hasOwn(source, 'text')) {
      if (typeof source.text !== 'string' || Buffer.byteLength(source.text, 'utf8') !== source.byteLength) fail('完整来源字节数不符')
      try { context = object(JSON.parse(source.text as string)) }
      catch { return fail('完整目标来源不是JSON') }
      if (documentDigest(context) !== source.version) fail('完整目标来源摘要不符')
      verification = 'full-source-digest'
    } else {
      // NativeTaskRunner's single-target projection omits only inputs.files.
      // This is a frozen host identity, not a claim to verify omitted bytes.
      if (targets.length !== 1 || source.source !== prefix) fail('缺少完整的逐页目标正文')
      context = object(source.summary)
      const read = object(source.read)
      if (read.tool !== 'file.read' || object(read.input).path !== source.path) fail('单页宿主摘要来源不一致')
      verification = 'host-identity-summary'
    }
    const path = string(context.path), currentPath = context.currentPath === undefined ? path : string(context.currentPath)
    if (!wanted.has(path) || result.has(path)) fail('原逻辑路径缺失、重复或已被替换')
    const capturedRevision = revision(context.revision)
    if (context.documentId !== grant.documentId || context.epoch !== grant.epoch || capturedRevision < grantRevision)
      fail('冻结目标不属于原文档会话或版本倒退')
    const target = object(context.target), container = object(target.container)
    if (target.kind !== 'container' || container.kind !== 'surface') fail('目标不是原正式页面')
    const surfaceId = string(container.surfaceId)
    const editing = context.editingContext === undefined ? undefined : object(context.editingContext)
    if (editing && editing.surfaceId !== surfaceId) fail('展示状态不属于原页面')
    const key = surfaceKey({ kind: 'course-surface', surfaceId, ...(editing ? { stateId: editing.stateId } : {}) })
    if (!allowed.has(key) || capturedTargets.has(key)) fail('稳定页面或展示状态不在原精确范围内')
    capturedTargets.add(key)
    const inputs = object(context.inputs), entry = object(inputs.entry), read = object(entry.read)
    if (inputs.access !== 'frozen-input' || entry.projectPath !== currentPath || entry.kind !== string(context.fileKind)
      || read.tool !== 'file.read' || read.path !== string(entry.path)) fail('来源入口与目标身份不一致')
    if (verification === 'full-source-digest') {
      const files = array(inputs.files).map(object), names = new Set<string>()
      if (!files.length) fail('目标来源闭包为空')
      for (const file of files) {
        const name = string(file.path), projectPath = string(file.projectPath), actual = byPath.get(name)
        if (names.has(name) || !actual || actual.source !== 'project:' + grant.documentId + '#project:' + projectPath
          || actual.version !== 'document:' + grant.documentId + ':' + grant.epoch + ':' + capturedRevision)
          fail('来源闭包没有同版原来源记录')
        names.add(name)
      }
      if (!files.some(file => file.path === entry.path && file.projectPath === entry.projectPath && file.kind === entry.kind))
        fail('目标入口不在原来源闭包中')
    } else if (Object.hasOwn(inputs, 'files') || !Number.isSafeInteger(inputs.fileCount) || Number(inputs.fileCount) < 1)
      fail('单页身份摘要不符合原宿主投影')
    result.set(path, { context: structuredClone(context), verification })
  }
  if (!sameSet(allowed, capturedTargets) || result.size !== wanted.size) fail('逐页身份未完整覆盖原授权')
  return result
}
