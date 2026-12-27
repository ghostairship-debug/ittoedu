import { z } from 'zod'
import { disclosedExecutionSettings, readRunDisplay, type DisclosedExecutionSettings, type ExecutionDesktopAPI,
  type ExecutionSubmissionRecord } from '../../../shared/workbench/executionDesktop'
import type { ExecutionSettingsAPI } from '../../../shared/workbench/executionSettingsDesktop'
import type { ExecutionSettingsView } from '../../../shared/workbench/executionSettings'
import type { ExecutionRunRecord } from '../../../shared/workbench/execution'

const id = z.string().min(1)
const instant = z.number().int().positive().max(8640000000000000)
const frequency = z.enum(['once', 'daily', 'weekly'])
const receiptSchema = z.object({
  scheduled: instant, submissionId: z.uuid(), conversationId: id.optional(),
  status: z.enum(['preparing', 'submitting', 'queued', 'running', 'completed', 'partial', 'failed', 'stopped', 'missed', 'unknown']),
  message: z.string().optional(),
}).strict()
const scheduleSchema = z.object({
  id: z.uuid(), workspaceId: id, text: id, frequency,
  first: instant, next: instant.nullable(), zone: id, paused: z.boolean(),
  route: id, model: id, last: receiptSchema.optional(), skipped: instant.optional(),
}).strict()
const schedules = z.array(scheduleSchema)
export type StudioTask = z.infer<typeof scheduleSchema>
export type StudioFrequency = StudioTask['frequency']
type Receipt = z.infer<typeof receiptSchema>
export type SchedulePorts = {
  workspaceId: string
  api: Pick<ExecutionDesktopAPI, 'createConversation' | 'send' | 'submission' | 'run' | 'runDisplay'>
  settingsAPI: Pick<ExecutionSettingsAPI, 'read'> | undefined
  onCreated(): void
}

export const scheduleZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone
export const scheduleKey = (workspace: string) => 'guoling:studio:schedules:v1:' + workspace
export const changedEvent = 'guoling:studio:schedules:changed'

/** A non-secret versioned disclosure. Neither credentials nor live document handles are stored. */
export function scheduleRoute(view: ExecutionSettingsView) {
  const disclosed = disclosedExecutionSettings(view)
  const role = disclosed.roles.conversation
  const connection = view.connections.find(item => item.connection.id === role?.connectionId)
  if (!role || !connection || connection.revoked || !connection.hasCredential) throw new Error('请先在设置中配置可用的对话模型。')
  const billing = { metered: '按量计费', subscription: '订阅', prepaid: '预付费', 'token-plan': '额度套餐', unknown: '计费方式未知' }
  const models = new Set<string>()
  for (const configured of Object.values(disclosed.roles)) {
    if (configured) models.add(configured.provider + ' · ' + configured.model + ' · ' + billing[configured.billingKind])
  }
  return { route: JSON.stringify(disclosed), model: [...models].join(' / '), disclosed }
}

/** Local civil recurrence, not 24-hour millisecond intervals. Skip non-existent spring-forward times. */
export function nextStudioTime(task: Pick<StudioTask, 'frequency' | 'first'>, after: number): number | null {
  if (task.first > after) return task.first
  if (task.frequency === 'once') return null
  const original = new Date(task.first), next = new Date(after)
  const days = task.frequency === 'weekly' ? 7 : 1
  const offset = (original.getDay() - next.getDay() + 7) % days
  next.setHours(12, 0, 0, 0)
  next.setDate(next.getDate() + offset)
  for (let tries = 0; tries < 3; tries++) {
    next.setHours(original.getHours(), original.getMinutes(), 0, 0)
    if (+next > after && next.getHours() === original.getHours() && next.getMinutes() === original.getMinutes()) return +next
    next.setDate(next.getDate() + days)
  }
  return null
}

export function readStudioTasks(workspaceId: string): StudioTask[] {
  const value = localStorage.getItem(scheduleKey(workspaceId))
  if (value === null) return []
  let tasks: StudioTask[]
  try { tasks = schedules.parse(JSON.parse(value)) }
  catch { throw new Error('本机计划数据无法识别，已停止调度并保留原始数据。') }
  if (tasks.some(task => task.workspaceId !== workspaceId) || new Set(tasks.map(task => task.id)).size !== tasks.length)
    throw new Error('计划与工作区不匹配，已停止调度。')
  return tasks
}

/** Serializes all schedule changes across windows. Lack of an exclusive lock never enables an unguarded send. */
export async function updateStudioTasks<T>(workspaceId: string, edit: (tasks: StudioTask[]) => T): Promise<T> {
  if (!navigator.locks?.request) throw new Error('当前环境无法安全锁定计划，定时任务未启用。')
  const key = scheduleKey(workspaceId)
  return navigator.locks.request(key, () => {
    const tasks = readStudioTasks(workspaceId), before = JSON.stringify(tasks)
    const value = edit(tasks), after = JSON.stringify(schedules.parse(tasks))
    if (before !== after) {
      localStorage.setItem(key, after)
      window.dispatchEvent(new CustomEvent(changedEvent, { detail: workspaceId }))
    }
    return value
  })
}

export async function addStudioTask(workspaceId: string, first: number, frequency: StudioFrequency, text: string,
  route: Pick<StudioTask, 'model' | 'route'>) {
  await updateStudioTasks(workspaceId, tasks => {
    if (!Number.isFinite(first) || first <= Date.now() || first % 60000 !== 0 || !text.trim()) throw new Error('请填写任务和未来的首次运行时间。')
    if (tasks.some(task => task.first === first && task.frequency === frequency && task.text === text.trim()))
      throw new Error('已有相同计划，请查看列表。')
    tasks.unshift({ id: crypto.randomUUID(), first, next: first, frequency, workspaceId, text: text.trim(), paused: false,
      zone: scheduleZone(), route: route.route, model: route.model })
  })
}

/** An unconfirmed send still owns its slot until the host reports what happened. */
export function pendingStudioReceipt(last: Receipt | undefined) {
  return last && ['preparing', 'submitting', 'queued', 'running', 'unknown'].includes(last.status)
}

function receiptState(submission: ExecutionSubmissionRecord, run?: Pick<ExecutionRunRecord, 'status' | 'failure'> | null): Pick<Receipt, 'status' | 'message'> {
  if (submission.state === 'failed') return { status: 'failed', message: submission.failure?.message }
  if (submission.state === 'cancelled') return { status: 'stopped' }
  if (!run || run.status === 'queued') return { status: 'queued' }
  if (run.status === 'stopping' || run.status === 'running') return { status: 'running' }
  return { status: run.status === 'interrupted' ? 'failed' : run.status, message: run.failure?.message }
}

async function record(task: StudioTask, outcome: Pick<Receipt, 'status' | 'message'>) {
  await updateStudioTasks(task.workspaceId, tasks => {
    const current = tasks.find(item => item.id === task.id)
    if (!current?.last || current.last.submissionId !== task.last?.submissionId || !pendingStudioReceipt(current.last)) return
    // A missing or late lookup cannot undo an acknowledged submission.
    if (outcome.status === 'unknown' && current.last.status !== 'submitting') return
    if (current.last.status === 'running' && outcome.status === 'queued') return
    current.last.status = outcome.status
    current.last.message = outcome.message
    if (['failed', 'unknown', 'partial'].includes(outcome.status) && current.next) current.paused = true
  })
}

/** Only read the host's receipt after a crash or lost ACK. Never replay an old occurrence. */
export async function checkStudioReceipts({ workspaceId, api }: SchedulePorts, taskId?: string) {
  for (const task of readStudioTasks(workspaceId)) {
    const last = task.last
    if (!last || !pendingStudioReceipt(last) || (taskId && task.id !== taskId)) continue
    const uncertain = Date.now() >= last.scheduled + 120000
    if (!last.conversationId) {
      if (uncertain) await record(task, { status: 'missed', message: '创建会话前中断，未补发。' })
      continue
    }
    const submission = await api.submission({ workspaceId, conversationId: last.conversationId, submissionId: last.submissionId })
    if (submission) {
      const run = submission.runId ? await readRunDisplay(api, submission.runId) : null
      await record(task, receiptState(submission, run))
    } else if (uncertain && last.status === 'submitting') {
      await record(task, { status: 'unknown', message: '没有可核对的回执，请查看会话。未补发。' })
    }
  }
}

async function dispatchStudioTask(task: StudioTask, ports: SchedulePorts, live: () => boolean) {
  const last = task.last!, { api, workspaceId, settingsAPI } = ports
  let invoked = false, created = false
  try {
    if (!settingsAPI || task.zone !== scheduleZone()) throw new Error('模型服务不可用或本机时区已变化，请重新创建计划。')
    const route = scheduleRoute(await settingsAPI.read())
    if (route.route !== task.route) throw new Error('模型、连接或配置已变化，请核对后重新创建计划。')
    if (!live() || Date.now() >= last.scheduled + 60000)
      return record(task, { status: 'missed', message: '工作区已切换或已错过执行时间。' })
    const conversation = await api.createConversation(workspaceId, '定时 · ' + task.text.slice(0, 32))
    created = true
    if (conversation.workspaceId !== workspaceId) throw new Error('新会话的工作区不匹配。')
    const { conversationId, revision } = conversation
    // Final pause/delete, time and workspace check shares the same lock as UI changes.
    // Store the id before dispatch so recovery can inspect it without ever sending again.
    const reserved = await updateStudioTasks(workspaceId, tasks => {
      const current = tasks.find(item => item.id === task.id)
      if (!current?.last || current.paused || current.last.submissionId !== last.submissionId ||
        current.last.status !== 'preparing' || current.text !== task.text || current.route !== task.route) return false
      current.last.status = 'submitting'
      current.last.conversationId = conversationId
      return true
    })
    if (!reserved || !live() || Date.now() >= last.scheduled + 60000)
      return record(task, { status: 'missed', message: '计划已暂停、工作区已切换或已错过时间。' })
    const disclosedSettings: DisclosedExecutionSettings = route.disclosed
    invoked = true
    const result = await api.send({ workspaceId, conversationId, expectedRevision: revision, submissionId: last.submissionId,
      text: task.text, mode: 'queue', documents: [], attachments: [], permission: 'read-only', disclosedSettings })
    await record(task, receiptState(result.submission, result.run))
  } catch (error) {
    if (invoked) {
      await checkStudioReceipts(ports, task.id).catch(() => undefined)
      await record(task, { status: 'unknown', message: '提交回执未确认，请查看独立会话。未自动重发。' })
    } else await record(task, { status: 'failed', message: error instanceof Error ? error.message : '提交失败' })
  } finally { if (created && live()) ports.onCreated() }
}

export async function tickStudioTasks(ports: SchedulePorts, mountedAt: number, live: () => boolean) {
  const { workspaceId } = ports
  if (!live() || !readStudioTasks(workspaceId).some(item => !item.paused && item.next && item.next <= Date.now())) return
  const claims = await updateStudioTasks(workspaceId, tasks => {
    const now = Date.now(), due: StudioTask[] = []
    if (!live()) return due
    for (const task of tasks) {
      if (task.paused || !task.next || task.next > now) continue
      const scheduled = task.next
      task.next = nextStudioTime(task, now)
      if (pendingStudioReceipt(task.last)) { task.skipped = scheduled; continue }
      const missed = scheduled < mountedAt || now >= scheduled + 60000
      task.last = { submissionId: crypto.randomUUID(), scheduled, status: missed ? 'missed' : 'preparing' }
      if (!missed) due.push(task)
    }
    return due
  })
  await Promise.all(claims.map(task => dispatchStudioTask(task, ports, live)))
}
