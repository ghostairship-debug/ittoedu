import type { ExecutionEventStore } from './ExecutionEventStore'
import type { ExecutionRunRecord } from '../../../shared/workbench/execution'
import type { ExecutionEvent, ExecutionEventInput } from '../../../shared/workbench/executionEvents'
import type { ExecutionDelegationChildView } from '../../../shared/workbench/delegation'
import type { DelegationJobSnapshot } from '../delegation/DelegationJobService'

type Interaction = Pick<ExecutionEventInput['data'], 'toolName' | 'label' | 'question' | 'approval'>
type Reference = NonNullable<ExecutionEventInput['data']['delegationRef']>
type JobAnchor = Pick<ExecutionEventInput, 'conversationId' | 'taskId' | 'runId' | 'itemId'> & { toolName: string }
const slotKey = (anchor: JobAnchor) => JSON.stringify([anchor.runId, anchor.itemId])

/** A view of the original child's user interaction in its owner's existing timeline.
 * It cannot answer, approve, send messages, start runs or change either run's status. */
export class ExecutionDelegationProjection {
  private readonly queues = new Map<string, Promise<void>>()
  private readonly open = new Map<string, Map<string, Interaction>>()
  private readonly anchors = new Map<string, JobAnchor>()
  private readonly currentJobs = new Map<string, string>()
  constructor(private readonly options: {
    readRun(runId: string): Promise<ExecutionRunRecord | null>
    readBlob?: ExecutionEventStore['readBlob']
    append(event: ExecutionEventInput): Promise<unknown>
    jobAnchor?(runId: string, operationId: string): Promise<JobAnchor | undefined>
    readJob?(runId: string, jobId: string): Promise<DelegationJobSnapshot>
    publishedJob?(jobId: string): Promise<DelegationJobSnapshot | undefined>
    viewJob?(job: DelegationJobSnapshot): ExecutionDelegationChildView
    onError?(error: unknown): void
  }) {}

  enqueue(event: ExecutionEvent): void {
    if (event.data.delegationChild || event.data.delegationPublishedFiles) return
    const publication = event.data.delegationPublication
    if (event.source === 'builtin' && publication) this.queue(`parent:${event.runId}`, async () => {
      const job = await this.options.publishedJob?.(publication.jobId)
      if (job) {
        const { jobId: _jobId, ...file } = publication
        const project = async () => {
          const anchor = await this.jobAnchor(job)
          if (!anchor) return
          const { toolName, ...item } = anchor
          await this.options.append({ ...item, eventId: `delegation-job:${job.jobId}:${event.eventId}:published`, time: event.time,
            source: 'builtin', type: 'tool', update: 'append', data: { toolName, delegationPublishedFiles: [file] } })
        }
        if (job.runId === event.runId) await project()
        else this.queue(`parent:${job.runId}`, project)
      }
    })
    if (event.source !== 'builtin' || event.data.delegationRef || !['tool', 'run.end'].includes(event.type)) return
    if (event.type === 'tool' && !event.data.question && !event.data.approval && !this.open.get(event.runId)?.has(event.itemId)
      && !this.queues.has(event.runId)) return
    this.queue(event.runId, () => this.project(event))
  }

  enqueueJob(job: DelegationJobSnapshot): void {
    this.queue(`parent:${job.runId}`, () => this.projectJob(job, JSON.stringify([
      job.updatedAt, job.status, job.childRunId, job.stopped, job.reason, job.artifacts.length,
    ])))
  }

  private queue(key: string, work: () => Promise<void>): void {
    const previous = this.queues.get(key) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(work)
    this.queues.set(key, next)
    void next.then(() => this.release(key, next), error => {
      this.release(key, next)
      this.options.onError?.(error)
    })
  }

  private async jobAnchor(job: DelegationJobSnapshot): Promise<JobAnchor | undefined> {
    const known = this.anchors.get(job.jobId)
    if (known) return known
    if (job.originOperationId) return this.options.jobAnchor?.(job.runId, job.originOperationId)
    let source = job.resumedFrom
    const visited = new Set([job.jobId])
    while (source && !visited.has(source.jobId)) {
      visited.add(source.jobId)
      const cached = this.anchors.get(source.jobId)
      if (cached) return cached
      const original = await this.options.readJob?.(source.runId, source.jobId)
      if (!original || original.childRunId !== source.childRunId) return undefined
      if (original.originOperationId) return this.options.jobAnchor?.(original.runId, original.originOperationId)
      source = original.resumedFrom
    }
  }

  private async projectJob(job: DelegationJobSnapshot, version: string): Promise<void> {
    const view = this.options.viewJob?.(job)
    if (!view) return
    const seen = this.anchors.has(job.jobId)
    const anchor = await this.jobAnchor(job)
    if (!anchor) return
    this.anchors.set(job.jobId, anchor)
    const key = slotKey(anchor)
    const current = this.currentJobs.get(key)
    if (current && current !== job.jobId && (seen || !job.resumedFrom)) return
    this.currentJobs.set(key, job.jobId)
    const { toolName, ...item } = anchor
    await this.options.append({ ...item, eventId: `delegation-job:${job.jobId}:${version}`, time: Date.parse(job.updatedAt),
      source: 'builtin', type: 'tool', update: 'append', data: { toolName, jobId: job.jobId, delegationChild: view } })
  }

  private release(runId: string, queued: Promise<void>): void {
    if (this.queues.get(runId) === queued) this.queues.delete(runId)
  }

  /** Called after the existing event producers have drained; no background owner survives shutdown. */
  async flush(): Promise<void> {
    while (this.queues.size) await Promise.allSettled([...this.queues.values()])
  }

  private async project(event: ExecutionEvent): Promise<void> {
    const watched = this.open.get(event.runId)
    if (event.type === 'run.end' && !watched?.size) return
    const prior = watched?.get(event.itemId)
    if (event.type === 'tool' && !event.data.question && !event.data.approval && !prior) return
    const child = await this.options.readRun(event.runId)
    if (!child?.delegatedBy) return
    if (event.type === 'run.end') {
      // A terminal child with an unanswered interaction closes only that card.
      // No parent run.state/run.end event is synthesized.
      for (const [callId, interaction] of watched!) await this.forward(child, event, callId, {
        ...interaction, status: 'cancelled', error: '子任务已结束，这项等待已关闭；原运行中的回答和决定仍然保留。',
      })
      this.open.delete(event.runId)
      return
    }
    const question = event.data.question ?? prior?.question, approval = event.data.approval ?? prior?.approval
    const interaction: Interaction = {
      toolName: event.data.toolName ?? prior?.toolName,
      label: event.data.label ?? prior?.label,
      ...(question ? { question } : {}), ...(approval ? { approval } : {}),
    }
    const pending = event.data.status === 'waiting' && !!interaction.question
      || event.data.status === 'approval' && !!interaction.approval
    if (pending) {
      const current = watched ?? new Map<string, Interaction>()
      current.set(event.itemId, interaction); this.open.set(event.runId, current)
    } else {
      watched?.delete(event.itemId)
      if (!watched?.size) this.open.delete(event.runId)
    }
    // Blob references are conversation-scoped. Let the parent's store own its copy.
    const local = pending && approval?.kind === 'local-command'
    const output = local && event.data.outputRef && this.options.readBlob
      ? Buffer.from(await this.options.readBlob(event.conversationId, event.data.outputRef)).toString('utf8')
      : local ? event.data.output : undefined
    await this.forward(child, event, event.itemId, {
      ...interaction, status: event.data.status, ...(output && { output }),
      ...(event.data.answer ? { answer: event.data.answer } : {}),
      ...(event.data.decision ? { decision: event.data.decision } : {}),
      ...(event.data.error ? { error: event.data.error } : {}),
    })
  }

  private async forward(child: ExecutionRunRecord, event: ExecutionEvent, callId: string, data: ExecutionEventInput['data']): Promise<void> {
    const reference: Reference = { runId: child.runId, callId, parentRunId: child.delegatedBy!.runId, jobId: child.delegatedBy!.jobId }
    const visited = new Set([child.runId])
    let current = child
    while (current.delegatedBy) {
      const parentId = current.delegatedBy.runId
      if (visited.has(parentId)) throw new Error('子任务来源引用形成循环，未投影到无关任务。')
      visited.add(parentId)
      const parent = await this.options.readRun(parentId)
      if (!parent) throw new Error('子任务的宿主父运行不存在，等待事项未投影到其他会话。')
      await this.options.append({
        eventId: `delegation:${event.eventId}:${parent.runId}:${callId}`,
        conversationId: parent.input.conversationId, taskId: parent.input.taskId, runId: parent.runId,
        itemId: `delegation:${child.runId}:${callId}`, time: event.time, source: 'builtin', type: 'tool', update: 'snapshot',
        data: { ...data, label: `子任务 · ${data.label ?? (data.question ? '等待你的回答' : '等待你的决定')}`,
          jobId: reference.jobId, delegationRef: reference },
      })
      current = parent
    }
  }
}
