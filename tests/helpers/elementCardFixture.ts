import { vi } from 'vitest'
import type { ConversationElementScope, ConversationRecord } from '../../src/shared/workbench/conversations'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import { executionDesktopRequestSchema, type ElementChangeView, type ElementRevertResult, type ExecutionDesktopAPI, type ExecutionSendInput, type ExecutionSubmissionRecord } from '../../src/shared/workbench/executionDesktop'
import type { ExecutionEvent } from '../../src/shared/workbench/executionEvents'
import type { ExecutionSettingsView } from '../../src/shared/workbench/executionSettings'
import type { ExecutionSettingsAPI } from '../../src/shared/workbench/executionSettingsDesktop'
import { executionInputMessages } from '../../src/shared/workbench/executionInputMessages'
import { USER_QUESTION_TOOL, type UserQuestionView } from '../../src/shared/workbench/userQuestion'

export function executionFixture() {
  const conversations = new Map<string, ConversationRecord>()
  const submissions: ExecutionSubmissionRecord[] = []
  const runs = new Map<string, ExecutionRunRecord>()
  const listeners = new Set<(event: ExecutionEvent) => void>()
  const timeline: ExecutionEvent[] = []
  const control = { next: 'accepted' as 'accepted' | 'queued' }
  const changes = new Map<string, ElementChangeView>()
  const reverts: ElementRevertResult[] = []
  let count = 0
  const run = (conversationId: string, runId: string): ExecutionRunRecord => ({
    schemaVersion: 1, runId, version: 1, input: { conversationId, taskId: 'task', instruction: 'instruction',
      selection: { connection: { id: 'connection', revision: 1, provider: 'fixture', protocol: 'openai-chat', baseURL: 'https://fixture.invalid/v1', accountId: 'account',
        auth: { kind: 'api-key', credentialRef: 'private' }, billing: { kind: 'token-plan' }, capabilities: { tools: 'unknown', vision: 'unknown', stream: 'unknown', reasoning: 'unknown' } }, model: 'model' }, documents: [] }, status: 'running', createdAt: 1, updatedAt: 1,
    messages: [], initialMessageCount: 0, requests: [], tools: [],
  })
  const api = {
    createConversation: vi.fn(async (workspaceId: string, title = '新会话', _home?: unknown, element?: ConversationElementScope) => {
      const created: ConversationRecord = { conversationId: `c${++count}`, workspaceId, title, messages: [], attachmentIds: [],
        runIndex: { builtinRunIds: [], externalRunIds: [], externalPortIds: [] }, inputDraft: '', inputAttachments: [], frozenContextRefs: [],
        revision: 1, createdAt: 1, updatedAt: 1, ...(element ? { element } : {}) }
      conversations.set(created.conversationId, created)
      return structuredClone(created)
    }),
    conversation: vi.fn(async (_workspaceId: string, id: string) => structuredClone(conversations.get(id) ?? null)),
    setAdvancementMode: vi.fn(async (input: Parameters<NonNullable<ExecutionDesktopAPI['setAdvancementMode']>>[0]) => {
      const saved: ConversationRecord = { ...conversations.get(input.conversationId)!, advancementMode: input.advancementMode }
      conversations.set(saved.conversationId, saved)
      return structuredClone(saved)
    }),
    draft: vi.fn(async (input: Omit<ExecutionSendInput, 'submissionId' | 'mode'>) => {
      const current = conversations.get(input.conversationId)!
      const saved = { ...current, revision: current.revision + 1, inputDraft: input.text, inputAttachments: structuredClone(input.attachments ?? []),
        frozenContextRefs: input.documents.map(ref => ({ contextRefId: ref.documentId, documentId: ref.documentId,
          epoch: ref.epoch, revision: ref.revision, selection: ref.selection, writeScope: ref.writable })) }
      conversations.set(saved.conversationId, saved)
      return structuredClone(saved)
    }),
    send: vi.fn(async (input: ExecutionSendInput) => {
      const current = conversations.get(input.conversationId)!
      // As Main: a send names the revision it saw; across contextBridge only the fixed message arrives.
      if (input.expectedRevision !== current.revision) throw new Error(`消息尚未发送：${executionInputMessages['conversation-draft-changed'][0]}`)
      const saved = { ...current, revision: current.revision + 1, inputDraft: '', inputAttachments: [], ...(input.advancementMode ? { advancementMode: input.advancementMode } : {}) }
      conversations.set(saved.conversationId, saved)
      const runId = control.next === 'accepted' ? `run-${submissions.length + 1}` : undefined
      const submission: ExecutionSubmissionRecord = { submissionId: input.submissionId, workspaceId: input.workspaceId, conversationId: input.conversationId,
        state: control.next, mode: input.mode ?? 'queue', text: input.text, documents: input.documents, attachments: structuredClone(input.attachments ?? []),
        model: { provider: 'fixture', model: 'fixture-model', accountId: 'account', billing: 'token-plan' }, createdAt: 2, updatedAt: 2, ...(runId ? { runId } : {}) }
      submissions.push(submission)
      if (runId) runs.set(runId, run(input.conversationId, runId))
      return { submission: structuredClone(submission), conversation: structuredClone(saved), ...(runId ? { run: structuredClone(runs.get(runId)!) } : {}) }
    }),
    submission: vi.fn(async (input: Parameters<ExecutionDesktopAPI['submission']>[0]) => {
      executionDesktopRequestSchema.parse({ type: 'submission', ...input })
      return structuredClone(submissions.find(value => value.submissionId === input.submissionId) ?? null)
    }),
    deleteSubmission: vi.fn(async (input: Parameters<ExecutionDesktopAPI['deleteSubmission']>[0]) => {
      executionDesktopRequestSchema.parse({ type: 'delete-submission', ...input })
      const item = submissions.find(value => value.submissionId === input.submissionId)!
      item.state = 'cancelled'
      return structuredClone(item)
    }),
    submissions: vi.fn(async () => structuredClone(submissions)),
    run: vi.fn(async (runId: string) => structuredClone(runs.get(runId) ?? null)),
    stop: vi.fn(async () => null),
    pauseQueue: vi.fn(async () => { submissions.forEach(item => { if (item.state === 'queued') item.queuePausedReason = 'user' }) }),
    resumeQueue: vi.fn(async () => { submissions.forEach(item => { delete item.queuePausedReason }) }),
    events: vi.fn(async (_conversationId: string, after = 0) => {
      const events = timeline.filter(event => event.sequence > after)
      return { events, cursor: events.at(-1)?.sequence ?? after, hasMore: false }
    }),
    answer: vi.fn(async () => ({ runId: 'run-1' })),
    approve: vi.fn(async (_input: { runId: string; callId: string; decision: string }) => undefined),
    deleteConversation: vi.fn(async (input: { conversationId: string }) => { conversations.delete(input.conversationId) }),
    elementChange: vi.fn(async (submissionId: string): Promise<ElementChangeView> => changes.get(submissionId) ?? { submissionId, state: 'pending', fields: [] }),
    revertElement: vi.fn(async (_input: { submissionId: string; direction: 'undo' | 'redo'; force?: boolean }): Promise<ElementRevertResult> => reverts.shift()!),
    subscribe: vi.fn((listener: (event: ExecutionEvent) => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }),
  }
  /** The run of the first request asks the teacher a question. */
  const ask = (conversationId: string, question: UserQuestionView = { text: '改成哪种红？', multiple: false, options: [{ label: '正红' }, { label: '暗红' }] }) => {
    const base = { conversationId, taskId: 'task', runId: 'run-1', time: 1, source: 'builtin' as const }
    timeline.push(
      { ...base, eventId: 'e1', itemId: 'run-state', sequence: 1, type: 'run.state', update: 'snapshot', data: { status: 'waiting', label: '等待你的选择' } },
      { ...base, eventId: 'e2', itemId: 'request:0', sequence: 2, type: 'tool', update: 'snapshot', data: { toolName: USER_QUESTION_TOOL, label: '向你提问', status: 'waiting', question, text: question.text } },
    )
    for (const listener of listeners) listener(timeline.at(-1)!)
  }
  const proposeOfficeEdit = (conversationId: string, path: string, callId = 'office-edit-call') => {
    timeline.push({ conversationId, taskId: 'task', runId: 'run-1', time: 1, source: 'builtin',
      eventId: `proposal:${callId}`, itemId: callId, sequence: timeline.length + 1, type: 'tool', update: 'snapshot',
      data: { toolName: 'office.edit', label: '修改表格', status: 'approval',
        approval: { summary: '将 B2 改成 42', documents: [path], reason: 'ask', preview: 'Data!B2 = 42' } },
    })
    for (const listener of listeners) listener(timeline.at(-1)!)
  }
  /** The run of a request ends; Main has recorded what it changed on the object. */
  const finish = (conversationId: string, runId: string, change: Omit<ElementChangeView, 'submissionId'>, status: 'completed' | 'partial' = 'completed', reply?: string) => {
    if (reply) {
      const current = conversations.get(conversationId)!
      conversations.set(conversationId, { ...current, revision: current.revision + 1, messages: [...current.messages,
        { messageId: 'reply-' + runId, role: 'assistant', runId, text: reply, createdAt: 3, attachmentIds: [] }] })
    }
    const submission = submissions.find(value => value.runId === runId)!
    runs.set(runId, { ...runs.get(runId)!, status, ...(status === 'partial' ? { failure: { code: 'test-required-output-missing', message: '文字已修改，所需图片未生成。' } } : {}) })
    changes.set(submission.submissionId, { submissionId: submission.submissionId, ...change })
    const base = { conversationId, taskId: 'task', runId, time: 1, source: 'builtin' as const }
    timeline.push({ ...base, eventId: `end-${runId}`, itemId: 'run-end', sequence: timeline.length + 1, type: 'run.end', update: 'snapshot', data: { status } })
    for (const listener of listeners) listener(timeline.at(-1)!)
    return submission.submissionId
  }
  /** A run moves its conversation on (its replies, its state). */
  const progress = (conversationId: string) => {
    const current = conversations.get(conversationId)!
    conversations.set(conversationId, { ...current, revision: current.revision + 1 })
  }
  /** The run shows its reply as text; the conversation records it only after the run ended. */
  const say = (conversationId: string, runId: string, text: string) => {
    const base = { conversationId, taskId: 'task', runId, time: 1, source: 'builtin' as const }
    timeline.push({ ...base, eventId: `text-${runId}`, itemId: 'text', sequence: timeline.length + 1, type: 'text', update: 'snapshot', data: { text } })
    for (const listener of listeners) listener(timeline.at(-1)!)
  }
  return { api, control, ask, finish, progress, say, proposeOfficeEdit, reverts, submissions, changes, execution: api as unknown as ExecutionDesktopAPI }
}

export const settings = (): ExecutionSettingsAPI => ({
  read: vi.fn(async (): Promise<ExecutionSettingsView> => ({ secureStorageAvailable: true,
    connections: [{ connection: { id: 'connection', revision: 1, provider: 'fixture', protocol: 'openai-chat', baseURL: 'https://fixture.invalid/v1', accountId: 'account',
      auth: { kind: 'api-key', credentialRef: 'private' }, billing: { kind: 'token-plan' }, capabilities: { tools: 'unknown', vision: 'unknown', stream: 'unknown', reasoning: 'unknown' } }, hasCredential: true, revoked: false }],
    profile: { revision: 1, updatedAt: '2026-09-26T00:00:00.000Z', roles: { conversation: { connectionId: 'connection', model: 'fixture-model' }, vision: null, imageGenerate: null, imageEdit: null } } })),
  knownModels: vi.fn(async () => []),
  probeCapabilities: vi.fn(async () => { throw new Error('unused') }), saveConnection: vi.fn(async () => { throw new Error('unused') }),
  saveProfile: vi.fn(async () => { throw new Error('unused') }), revokeConnection: vi.fn(async () => {}),
  setModelFavorite: vi.fn(async () => []),
  discoverModels: vi.fn(async () => { throw new Error('unused') }), startOAuthLogin: vi.fn(async () => { throw new Error('unused') }),
  oauthLoginStatus: vi.fn(async () => { throw new Error('unused') }), cancelOAuthLogin: vi.fn(async () => {}),
})
