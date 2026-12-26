import { DismissibleError } from '../ui/DismissibleError'
import { useEffect, useMemo, useState } from 'react'
import { z } from 'zod'
import type { ExecutionBlobRef } from '../../shared/workbench/executionEvents'
import type { ApprovalDecision } from '../../shared/workbench/executionPermission'
import { ApprovalSurface } from '../lessonWorkspace/view/WorkbenchSurface'
import { readableExecutionData, type PendingApproval } from './executionTimelineModel'

export interface ExecutionApprovalCardProps {
  pending: PendingApproval
  readBlob?(ref: ExecutionBlobRef): Promise<string>
  /** Resolves once Main accepted the decision; a rejection keeps the card open with its reason. */
  onDecide?(decision: ApprovalDecision): Promise<void>
}

// Both shapes are host receipts. Never interpret a model's command text or
// attempt to reassemble argv as a shell command.
const preparedCommand = z.object({
  executable: z.string(), args: z.array(z.string()), cwd: z.string(), stdin: z.string().optional(),
  sources: z.array(z.object({ source: z.string(), name: z.string().optional() })), outputs: z.array(z.string()),
})
const pythonCommand = z.object({
  code: z.string(), script: z.string().optional(), dependencies: z.array(z.string()).optional(),
  sources: z.array(z.string()).optional(), project: z.string().optional(), projectSources: z.array(z.string()).optional(),
  outputNames: z.array(z.string()).optional(), inputArgs: z.boolean().optional(),
})
function commandView(raw?: string) {
  if (!raw) return
  try {
    const value = JSON.parse(raw)
    if (typeof value.code === 'string') return pythonCommand.safeParse(value).data
    return preparedCommand.safeParse(value.prepared ? { ...value.prepared, stdin: value.stdin } : value).data
  } catch { return } // Older or clipped previews remain readable verbatim.
}

function LocalCommand({ pending: { approval, localDetail, runId }, readBlob }: ExecutionApprovalCardProps) {
  const preview = useMemo(() => commandView(approval.preview), [approval.preview])
  const [loaded, setLoaded] = useState<string>()
  const ref = !preview && typeof localDetail === 'object' ? localDetail : undefined
  useEffect(() => {
    if (!ref || !readBlob || loaded !== undefined) return
    let current = true
    void readBlob(ref).then(text => { if (current) setLoaded(text) }, () => { if (current) setLoaded('') })
    return () => { current = false }
  }, [ref, readBlob, loaded])
  const raw = preview ? approval.preview : typeof localDetail === 'string' ? localDetail : loaded
  const command = useMemo(() => preview ?? commandView(raw), [preview, raw])
  if (!command) return <>
    {!!approval.documents.length && <p className="execution-question__text">{approval.documents.join(' · ')}</p>}
    {ref && <p role="status">{loaded === undefined && readBlob ? '正在读取完整命令…' : '完整命令暂不可用，以下为预览。'}</p>}
    <pre className="execution-approval__preview" aria-label="执行内容">{approval.preview}</pre>
  </>
  if ('code' in command) {
    const project = command.project ?? (command.projectSources?.length ? '当前工程' : undefined)
    return <dl className="execution-approval__command" aria-label="执行内容">
      <dt>运行环境</dt><dd>本机 Python，可使用你的系统权限。准备环境时可能联网安装依赖。</dd>
      {project && <><dt>工程</dt><dd>{project}</dd></>}
      {command.script && <><dt>脚本</dt><dd>{command.script}</dd></>}
      {!!command.dependencies?.length && <><dt>依赖</dt><dd>{command.dependencies.join('、')}</dd></>}
      {!!command.sources?.length && <><dt>输入文件</dt><dd>{command.sources.join('\n')}</dd></>}
      {!!command.projectSources?.length && <><dt>工程输入</dt><dd>{command.projectSources.join('\n')}</dd></>}
      {command.inputArgs && <><dt>参数</dt><dd>传入各输入文件的副本路径</dd></>}
      {!!command.outputNames?.length && <><dt>预期输出</dt><dd>{command.outputNames.join('\n')}</dd></>}
      <dt>运行代码</dt><dd><code>{command.code}</code></dd>
    </dl>
  }
  const context = 'task-target:' + runId
  const files = command.sources.filter(file => file.source !== context && !file.source.startsWith(context + ':'))
  return <>
    <dl className="execution-approval__command" aria-label="执行内容">
      <dt>程序</dt><dd>{command.executable}</dd>
      {!!command.sources.length && <><dt>输入文件</dt><dd>{files.map(({ source, name }, index) =>
        <div key={index}>{source}{name && name !== source && ' → ' + name}</div>)}
        {files.length < command.sources.length && <small>含 {command.sources.length - files.length} 份任务上下文</small>}</dd></>}
      {!!command.outputs.length && <><dt>预期输出</dt><dd>{command.outputs.join('\n')}</dd></>}
      <dt>参数</dt><dd>{command.args.length ? command.args.map((arg, index) =>
        <code key={index}>{arg || '""'}</code>) : '无'}</dd>
      {command.stdin && <><dt>标准输入</dt><dd>{command.stdin}</dd></>}
    </dl>
    <details className="execution-approval__raw">
      <summary>工作目录和完整执行信息</summary>
      <div>{command.cwd}</div>
      <pre className="execution-approval__preview" aria-label="原始执行信息">{raw}</pre>
    </details>
  </>
}

/** The pending action has not run while this card is open. */
export function ExecutionApprovalCard({ pending, onDecide, readBlob }: ExecutionApprovalCardProps) {
  const { approval } = pending
  const local = approval.kind === 'local-command'
  const singleUse = local || approval.singleUse
  const [busy, setBusy] = useState(false), [decided, setDecided] = useState(false), [error, setError] = useState('')
  const decide = async (decision: ApprovalDecision) => {
    if (!onDecide || busy || decided) return
    setBusy(true); setError('')
    try { await onDecide(decision); setDecided(true) }
    catch (failure) { setError(failure instanceof Error ? failure.message : '决定没有提交，请重试。') }
    finally { setBusy(false) }
  }
  const locked = busy || decided || !onDecide
  return <ApprovalSurface><section className="execution-question execution-approval" aria-label={singleUse ? '工具执行请求' : '修改请求'}>
    <header role="status"><strong>果铃内置 {pending.delegation ? '子任务' : 'AI'}{local ? ' 请求' + approval.summary : singleUse ? ' 请求执行操作' : pending.delegation ? '请求修改' : ' 想修改文档'}</strong>
      <small>{approval.reason === 'outside-workspace' ? '目标在工作空间外，仅批准这次操作' : singleUse ? '仅批准这次工具执行' : '本次任务权限为“修改前询问”'}</small></header>
    <div className="execution-approval__details">
      {local ? <LocalCommand pending={pending} readBlob={readBlob} /> : <>
        <p className="execution-question__text">{readableExecutionData(approval.summary)}{approval.documents.length ? ` · ${approval.documents.map(readableExecutionData).join('、')}` : ''}</p>
        {approval.preview && <pre className="execution-approval__preview" aria-label={singleUse ? '执行内容' : '修改内容'}>{readableExecutionData(approval.preview)}</pre>}
      </>}
    </div>
    <div className="execution-question__options execution-approval__actions" role="group" aria-label="是否允许">
      <button type="button" className="execution-question__option" disabled={locked} onClick={() => void decide('allow')}><span>允许</span></button>
      {!singleUse && <button type="button" className="execution-question__option" disabled={locked} onClick={() => void decide('allow-all')}><span>{pending.delegation ? '本子任务都允许' : '本任务都允许'}</span></button>}
      <button type="button" className="execution-question__option" disabled={locked} onClick={() => void decide('deny')}><span>拒绝</span></button>
    </div>
    {pending.delegation && <p className="execution-question__note">你的决定只作用于这个子任务。</p>}
    <p className="execution-question__note" role={decided ? 'status' : undefined}>{decided ? '已提交决定，任务继续中…' : onDecide
      ? local ? '工作空间的文件权限不包括本地命令。允许后仅运行以上内容，拒绝或停止后不启动。'
        : singleUse ? '允许后执行这一次操作。拒绝或停止后不执行。'
        : '允许后才会写入，可在文档中撤销。拒绝则文档不变，AI 会收到拒绝。停止任务则这次修改不会执行。' : '当前环境不能提交决定。'}</p>
    <DismissibleError className="execution-question__error" message={error} onDismiss={() => setError('')} />
  </section></ApprovalSurface>
}
