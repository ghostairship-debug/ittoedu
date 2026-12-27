import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ExecutionAssistant } from '../../src/renderer/workbench/ExecutionAssistant'
import { ExecutionTimeline } from '../../src/renderer/workbench/ExecutionTimeline'
import { ExecutionQuestionCard } from '../../src/renderer/workbench/ExecutionQuestionCard'
import { executionActivity, pendingQuestion } from '../../src/renderer/workbench/executionTimelineModel'
import type { ConversationRecord, WorkspaceRecord } from '../../src/shared/workbench/conversations'
import type { ExecutionDesktopAPI } from '../../src/shared/workbench/executionDesktop'
import { emptyExecutionProjection, foldExecutionEvents, type ExecutionEvent } from '../../src/shared/workbench/executionEvents'
import type { ExecutionSettingsAPI } from '../../src/shared/workbench/executionSettingsDesktop'
import { answerProblem, USER_QUESTION_TOOL, userAnswerSchema, userQuestionInputSchema, userQuestionView, userQuestionViewSchema,
  type UserQuestionView } from '../../src/shared/workbench/userQuestion'

// M09-T04: the AI's question pops up as an option card; one click answers it.
afterEach(() => { cleanup(); localStorage.clear() })
const workspace: WorkspaceRecord = { workspaceId: 'workspace', rootPath: 'C:/workspace', managed: false, authorization: 'user-selected', revision: 1, createdAt: 1, updatedAt: 1 }
const conversation: ConversationRecord = { conversationId: 'c1', workspaceId: 'workspace', title: '课堂讨论', messages: [], attachmentIds: [],
  runIndex: { builtinRunIds: ['run'], externalRunIds: [], externalPortIds: [] }, inputDraft: '', inputAttachments: [], frozenContextRefs: [], revision: 1, createdAt: 1, updatedAt: 1 }
const single: UserQuestionView = { text: '这一段改成哪种写法？', multiple: false, options: [{ label: '简洁版' }, { label: '详细版', description: '保留例子' }] }
const base = { conversationId: 'c1', taskId: 'task', runId: 'run', time: 1, source: 'builtin' as const }
function events(question: UserQuestionView, extra: ExecutionEvent[] = []): ExecutionEvent[] {
  return [
    { ...base, eventId: 'e1', itemId: 'run-state', sequence: 1, type: 'run.state', update: 'snapshot', data: { status: 'waiting', label: '等待你的选择' } },
    { ...base, eventId: 'e2', itemId: 'request:0', sequence: 2, type: 'tool', update: 'snapshot', data: { toolName: USER_QUESTION_TOOL, label: '向你提问', status: 'waiting', question, text: question.text } },
    ...extra,
  ]
}
const settingsAPI = (): ExecutionSettingsAPI => ({
  read: vi.fn(async () => ({ secureStorageAvailable: true, connections: [], profile: { revision: 1, updatedAt: '2026-09-24T00:00:00.000Z',
    roles: { conversation: null, vision: null, imageGenerate: null, imageEdit: null } } })),
  knownModels: vi.fn(async () => []),
  probeCapabilities: vi.fn(async () => { throw new Error('unused') }), saveConnection: vi.fn(async () => { throw new Error('unused') }),
  saveProfile: vi.fn(async () => { throw new Error('unused') }), revokeConnection: vi.fn(async () => {}),
  setModelFavorite: vi.fn(async () => []),
  discoverModels: vi.fn(async () => ({ connectionId: 'c', connectionRevision: 1, models: [], capabilitiesVerified: false as const, source: 'live' as const, checkedAt: '2026-09-25T00:00:00.000Z' })),
  startOAuthLogin: vi.fn(async () => ({ loginId: 'l', status: 'pending' as const })), oauthLoginStatus: vi.fn(async () => ({ loginId: 'l', status: 'pending' as const })),
  cancelOAuthLogin: vi.fn(async () => {}),
})
function api(timeline: ExecutionEvent[], answer?: ExecutionDesktopAPI['answer'], gate: Promise<void> = Promise.resolve()) {
  const listeners = new Set<(event: ExecutionEvent) => void>()
  const value: ExecutionDesktopAPI = {
    workspace: vi.fn(async () => ({ workspace, conversations: [structuredClone(conversation)] })), conversations: vi.fn(async () => [structuredClone(conversation)]),
    createConversation: vi.fn(async () => structuredClone(conversation)), conversation: vi.fn(async () => structuredClone(conversation)),
    draft: vi.fn(async () => structuredClone(conversation)), renameConversation: vi.fn(async () => structuredClone(conversation)), deleteConversation: vi.fn(async () => {}),
    send: vi.fn(async () => { throw new Error('unused') }), submission: vi.fn(async () => null), submissions: vi.fn(async () => []),
    deleteSubmission: vi.fn(async () => { throw new Error('unused') }), pauseQueue: vi.fn(async () => {}), resumeQueue: vi.fn(async () => {}),
    run: vi.fn(async () => null), stop: vi.fn(async () => null),
    events: vi.fn(async (id, after = 0) => ({ events: timeline.filter(event => event.conversationId === id && event.sequence > after),
      cursor: timeline.at(-1)?.sequence ?? after, hasMore: false })), searchEvents: vi.fn(async () => ({ hits: [], cursor: 0, hasMore: false })),
    timeline: vi.fn(async id => { await gate; return foldExecutionEvents(emptyExecutionProjection(id), timeline) }), blob: vi.fn(async () => ''), edits: vi.fn(async () => []),
    subscribe: vi.fn(listener => { listeners.add(listener); return () => listeners.delete(listener) }), subscribeEdits: vi.fn(() => () => {}),
    ...(answer ? { answer } : {}),
  }
  return Object.assign(value, { emit(event: ExecutionEvent) {
    timeline.push(event)
    listeners.forEach(listener => listener(event))
  } })
}
const mount = (value: ExecutionDesktopAPI) => render(<ExecutionAssistant root="C:/workspace" api={value} settingsAPI={settingsAPI()}
  captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)

const childQuestion = (sequence: number, status = 'waiting'): ExecutionEvent => ({
  ...base, type: 'tool', update: 'snapshot', sequence, eventId: 'child:' + sequence, itemId: 'delegation:child:request:0',
  data: { toolName: USER_QUESTION_TOOL, status, question: { ...single, text: '子任务采用哪种写法？' },
    delegationRef: { runId: 'child', callId: 'request:0', parentRunId: 'run', jobId: 'child-job' } },
})

it('restores a parent answer when an overlapping child question has been answered', async () => {
  const answer = vi.fn<NonNullable<ExecutionDesktopAPI['answer']>>(async ({ runId }) =>
    ({ runId }) as Awaited<ReturnType<NonNullable<ExecutionDesktopAPI['answer']>>>)
  const service = api(events({ ...single, multiple: true }), answer)
  mount(service)
  const card = () => within(screen.getByRole('region', { name: 'AI 的提问' }))
  const parent = await screen.findByRole('region', { name: 'AI 的提问' })
  fireEvent.click(card().getByRole('button', { name: '简洁版' }))
  fireEvent.change(card().getByLabelText('其他想法'), { target: { value: '保留主任务的例子' } })
  fireEvent.scroll(parent, { target: { scrollTop: 137 } })
  await act(async () => service.emit(childQuestion(3)))
  expect(card().getByText('子任务需要你的回答')).toBeVisible()
  expect(card().getByLabelText('其他想法')).toHaveValue('')
  fireEvent.click(card().getByRole('button', { name: '简洁版' }))
  await waitFor(() => expect(answer).toHaveBeenCalledExactlyOnceWith({ runId: 'child', callId: 'request:0', answer: { choices: [0] } }))
  await act(async () => service.emit(childQuestion(4, 'answered')))
  expect(card().getByLabelText('其他想法')).toHaveValue('保留主任务的例子')
  expect(card().getByRole('button', { name: '简洁版' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('region', { name: 'AI 的提问' }).scrollTop).toBe(137)
  expect(answer).toHaveBeenCalledOnce()
})

it('marks only pending child interactions and returns to the parent activity once all close', async () => {
  const service = api([])
  mount(service)
  const parent = await screen.findByRole('button', { name: conversation.title })
  const state = (sequence: number, status: string): ExecutionEvent => ({
    ...base, itemId: 'run-state', sequence, eventId: 'state:' + sequence, type: 'run.state', update: 'snapshot', data: { status },
  })
  const approval = (sequence: number, status: string): ExecutionEvent => ({
    ...base, type: 'tool', update: 'snapshot', sequence, eventId: 'approval:' + sequence, itemId: 'delegation:other:request:0',
    data: { status, toolName: 'text.replace', approval: { summary: '修改正文', documents: ['草稿.md'], reason: 'ask' },
      delegationRef: { runId: 'other', callId: 'request:0', parentRunId: 'run', jobId: 'other-job' } },
  })
  const emit = (event: ExecutionEvent) => act(async () => service.emit(event))
  await emit(state(1, 'waiting'))
  expect(parent).toHaveAccessibleDescription('等待中')
  await emit(childQuestion(2))
  expect(parent).toHaveAccessibleDescription('等你处理')
  await emit(state(3, 'running'))
  expect(parent).toHaveAccessibleDescription('等你处理')
  await emit(approval(4, 'approval'))
  await emit(childQuestion(5, 'answered'))
  expect(parent).toHaveAccessibleDescription('等你处理')
  await emit(approval(6, 'denied'))
  expect(parent).toHaveAccessibleDescription('进行中')
  await emit({ ...state(7, 'completed'), itemId: 'run', type: 'run.end' })
  expect(parent).not.toHaveAttribute('aria-description')
})

it('answers a delegated question from the parent conversation using the original child identity', async () => {
  const timeline = events(single)
  timeline[0] = { ...timeline[0]!, data: { status: 'running', phase: 'tool' } }
  timeline[1] = { ...timeline[1]!, itemId: 'delegation:child:child-question', data: { ...timeline[1]!.data,
    delegationRef: { runId: 'child', callId: 'child-question', parentRunId: 'run', jobId: 'child-job' } } }
  const answer = vi.fn<NonNullable<ExecutionDesktopAPI['answer']>>(async () => ({ runId: 'child' }) as Awaited<ReturnType<NonNullable<ExecutionDesktopAPI['answer']>>>)
  mount(api(timeline, answer))
  const card = await screen.findByRole('region', { name: 'AI 的提问' })
  expect(card).toHaveTextContent('子任务需要你的回答')
  expect(screen.getByRole('article', { name: '子任务提问' })).toHaveTextContent('这一段改成哪种写法？')
  fireEvent.click(within(card).getByRole('button', { name: '简洁版' }))
  await waitFor(() => expect(answer).toHaveBeenCalledWith({ runId: 'child', callId: 'child-question', answer: { choices: [0] } }))
})

it('pops up clickable options for the open question and answers with one click without taking focus', async () => {
  const answer = vi.fn<NonNullable<ExecutionDesktopAPI['answer']>>(async () => ({ runId: 'run' }) as Awaited<ReturnType<NonNullable<ExecutionDesktopAPI['answer']>>>)
  let release!: () => void
  mount(api(events(single), answer, new Promise<void>(resolve => { release = resolve })))
  // The composer remounts once the conversation is selected; take the live, enabled one.
  await waitFor(() => expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toBeEnabled())
  const composer = screen.getByRole('textbox', { name: '给果铃AI发消息' })
  composer.focus()
  expect(screen.queryByRole('region', { name: 'AI 的提问' })).toBeNull()
  release() // The question arrives while the teacher is typing.
  const card = await screen.findByRole('region', { name: 'AI 的提问' })
  expect(card).toHaveTextContent('这一段改成哪种写法？')
  const options = within(within(card).getByRole('group', { name: '可选答案' })).getAllByRole('button')
  expect(options.map(button => button.textContent)).toEqual(['简洁版', '详细版保留例子'])
  expect(document.activeElement).toBe(composer)
  // The timeline keeps a read-only record; only the card answers.
  const record = screen.getByRole('article', { name: 'AI 提问' })
  expect(record).toHaveTextContent('等待你选择')
  expect(within(record).queryByRole('button')).toBeNull()
  expect(screen.getByRole('status')).toHaveTextContent('1 个任务等待你的选择')
  fireEvent.click(options[1]!)
  await waitFor(() => expect(answer).toHaveBeenCalledWith({ runId: 'run', callId: 'request:0', answer: { choices: [1] } }))
  await screen.findByText('已提交回答，任务继续中…')
  for (const button of within(card).getAllByRole('button')) expect(button).toBeDisabled()
})

it('answers with free text, supports multiple choice, and keeps the card open with the reason when Main refuses', async () => {
  const answer = vi.fn<NonNullable<ExecutionDesktopAPI['answer']>>()
    .mockRejectedValueOnce(new Error('回答没有提交：任务已停止或已结束，这个问题不能再回答。'))
    .mockResolvedValue({ runId: 'run' } as Awaited<ReturnType<NonNullable<ExecutionDesktopAPI['answer']>>>)
  const multiple: UserQuestionView = { text: '再加哪些？', multiple: true, options: [{ label: '图示' }, { label: '练习' }, { label: '小结' }] }
  mount(api(events(multiple), answer))
  const card = await screen.findByRole('region', { name: 'AI 的提问' })
  const submit = within(card).getByRole('button', { name: '提交选择' })
  expect(submit).toBeDisabled()
  fireEvent.click(within(card).getByRole('button', { name: '小结' }))
  fireEvent.click(within(card).getByRole('button', { name: '图示' }))
  expect(within(card).getByRole('button', { name: '图示' })).toHaveAttribute('aria-pressed', 'true')
  fireEvent.change(within(card).getByRole('textbox', { name: '其他想法' }), { target: { value: ' 每项一句话 ' } })
  fireEvent.click(submit)
  await within(card).findByRole('alert')
  expect(within(card).getByRole('alert')).toHaveTextContent('这个问题不能再回答')
  expect(within(card).getByRole('button', { name: '小结' })).toBeEnabled()
  fireEvent.click(submit)
  await waitFor(() => expect(answer).toHaveBeenLastCalledWith({ runId: 'run', callId: 'request:0', answer: { choices: [0, 2] } }))
})

it('restores an unsent answer only for its own conversation and resumes the original question', async () => {
  const answer = vi.fn<NonNullable<ExecutionDesktopAPI['answer']>>()
    .mockResolvedValue({ runId: 'run' } as Awaited<ReturnType<NonNullable<ExecutionDesktopAPI['answer']>>>)
  const service = api(events({ ...single, multiple: true }), answer)
  const other = { ...conversation, conversationId: 'c2', title: '另一个讨论' }
  service.workspace = async () => ({ workspace, conversations: [conversation, other] })
  service.conversations = async () => [conversation, other]
  service.conversation = async (_workspace, id) => id === other.conversationId ? other : conversation
  service.timeline = async id => foldExecutionEvents(emptyExecutionProjection(id),
    events({ ...single, multiple: true }).map(event => ({ ...event, conversationId: id, runId: id === 'c1' ? 'run' : 'other' })))
  mount(service)
  const chat = async (title: string) => fireEvent.click(await screen.findByRole('button', { name: title }))
  const question = () => screen.findByRole('region', { name: 'AI 的提问' })
  const first = await question()
  fireEvent.click(within(first).getByRole('button', { name: '简洁版' }))
  fireEvent.change(within(first).getByLabelText('其他想法'), { target: { value: '先写一段' } })
  fireEvent.scroll(first, { target: { scrollTop: 137 } })
  await chat(other.title)
  await waitFor(() => expect(first).not.toBeInTheDocument())
  const second = await question()
  expect(within(second).getByLabelText('其他想法')).toHaveValue('')
  await chat(conversation.title)
  await waitFor(() => expect(second).not.toBeInTheDocument())
  const restored = await question()
  expect(within(restored).getByLabelText('其他想法')).toHaveValue('先写一段')
  expect(within(restored).getByRole('button', { name: '简洁版' })).toHaveAttribute('aria-pressed', 'true')
  expect(restored.scrollTop).toBe(137)
  expect(answer).not.toHaveBeenCalled()
  fireEvent.click(within(restored).getByRole('button', { name: '提交文字回答' }))
  expect(answer).toHaveBeenCalledExactlyOnceWith({ runId: 'run', callId: 'request:0', answer: { choices: [], other: '先写一段' } })
})

it('M30 takes a real free-text answer without inventing choice options', async () => {
  const answer = vi.fn<NonNullable<ExecutionDesktopAPI['answer']>>(async () => ({ runId: 'run' }) as Awaited<ReturnType<NonNullable<ExecutionDesktopAPI['answer']>>> )
  const question: UserQuestionView = { text: '请用一句话说明本课目标。', responseKind: 'free-text', multiple: false, options: [] }
  mount(api(events(question), answer))
  const card = await screen.findByRole('region', { name: 'AI 的提问' })
  expect(within(card).queryByRole('group', { name: '可选答案' })).toBeNull()
  const submit = within(card).getByRole('button', { name: '提交文字回答' })
  expect(submit).toBeDisabled()
  fireEvent.change(within(card).getByRole('textbox', { name: '其他想法' }), { target: { value: ' 通过观察解释物质与能量变化。  ' } })
  fireEvent.click(submit)
  await waitFor(() => expect(answer).toHaveBeenCalledWith({ runId: 'run', callId: 'request:0', answer: { choices: [], other: '通过观察解释物质与能量变化。' } }))
  expect(within(card).getByRole('textbox', { name: '其他想法' })).toBeDisabled()
})

it('offers the same independent text answer on a confirmation card without granting permissions', async () => {
  const answer = vi.fn<NonNullable<ExecutionDesktopAPI['answer']>>(async () => ({ runId: 'run' }) as Awaited<ReturnType<NonNullable<ExecutionDesktopAPI['answer']>>> )
  const question: UserQuestionView = { text: '已预览教学策划，确认继续到框架吗？', responseKind: 'confirm', multiple: false, options: [{ label: '确认继续' }] }
  mount(api(events(question), answer))
  const card = await screen.findByRole('region', { name: 'AI 的提问' })
  expect(within(card).getByRole('group', { name: '可选答案' })).toBeInTheDocument()
  const confirm = within(card).getByRole('button', { name: '确认继续' })
  expect(within(card).getAllByRole('textbox')).toHaveLength(1)
  fireEvent.change(within(card).getByRole('textbox', { name: '其他想法' }), { target: { value: '请缩减到12页' } })
  fireEvent.click(within(card).getByRole('button', { name: '提交文字回答' }))
  await waitFor(() => expect(answer).toHaveBeenCalledWith({ runId: 'run', callId: 'request:0', answer: { choices: [], other: '请缩减到12页' } }))
  expect(confirm).toBeDisabled()
})

it('shows no option card once the run has ended, and the record states the question went unanswered', async () => {
  const ended = events(single, [{ ...base, eventId: 'e3', itemId: 'run', sequence: 3, type: 'run.end', update: 'snapshot', data: { status: 'interrupted', label: '上次运行已中断' } }])
  const projection = foldExecutionEvents(emptyExecutionProjection('c1'), ended)
  expect(pendingQuestion(projection)).toBeNull()
  expect(executionActivity(projection)).toMatchObject({ busy: false, waitingRuns: 0 })
  mount(api(ended, vi.fn()))
  expect(await screen.findByRole('article', { name: 'AI 提问' })).toHaveTextContent('任务已结束，未回答')
  expect(screen.queryByRole('region', { name: 'AI 的提问' })).toBeNull()
})

it('keeps the answered choice visible in the timeline record', () => {
  const answered = events(single, [{ ...base, eventId: 'e3', itemId: 'request:0', sequence: 3, type: 'tool', update: 'snapshot',
    data: { toolName: USER_QUESTION_TOOL, label: '向你提问', status: 'answered', answer: { choices: [0], other: '只改第一句' }, text: single.text } }])
  const projection = foldExecutionEvents(emptyExecutionProjection('c1'), answered)
  expect(pendingQuestion(projection)).toBeNull()
  render(<ExecutionTimeline projection={projection} />)
  const record = screen.getByRole('article', { name: 'AI 提问' })
  expect(record).toHaveTextContent('已回答')
  expect(within(record).getByText(/简洁版/).closest('li')).toHaveAttribute('data-chosen', 'true')
  expect(record).toHaveTextContent('你的补充：只改第一句')
})

it('never turns an external MCP event into a question card or an answerable record', () => {
  const external = events(single).map(event => ({ ...event, source: 'external-mcp' as const }))
  const projection = foldExecutionEvents(emptyExecutionProjection('c1'), external)
  expect(pendingQuestion(projection)).toBeNull()
  render(<ExecutionTimeline projection={projection} />)
  expect(screen.queryByRole('article', { name: 'AI 提问' })).toBeNull()
  expect(screen.getByRole('article', { name: '工具执行' })).toHaveTextContent('外部 MCP · 仅显示实际工具事实')
})

it('accepts complete long questions, more than six actual choices, and long answers without imposing input maxima', async () => {
  const input = userQuestionInputSchema.parse({ question: '任务说明。'.repeat(150), multiple: true,
    options: Array.from({ length: 8 }, (_, index) => ({ label: `方案 ${index} ${'完整名称'.repeat(25)}`, description: '完整说明。'.repeat(80) })) })
  const question = userQuestionViewSchema.parse(userQuestionView(input)), other = '实际详细回答。'.repeat(350)
  const answer = userAnswerSchema.parse({ choices: question.options.map((_, index) => index), other })
  expect(answerProblem(question, answer)).toBe('请单独提交选项或“其他想法”文字')
  expect(userAnswerSchema.parse(answer)).toEqual(answer) // Combined historical records remain readable.
  expect(answerProblem(question, { choices: [8] })).toBe('所选项不属于这个问题')
  expect(userQuestionInputSchema.safeParse({ question: '真实问题', options: [{ label: '重复' }, { label: '重复' }] }).success).toBe(false)
  const onAnswer = vi.fn(async () => {})
  render(<ExecutionQuestionCard pending={{ runId: 'run', callId: 'call', question }} onAnswer={onAnswer} />)
  const options = within(screen.getByRole('group', { name: '可选答案' })).getAllByRole('button')
  expect(options).toHaveLength(8)
  options.forEach(button => fireEvent.click(button))
  const field = screen.getByRole('textbox', { name: '其他想法' })
  expect(field).not.toHaveAttribute('maxlength')
  fireEvent.change(field, { target: { value: other } })
  fireEvent.click(screen.getByRole('button', { name: '提交选择' }))
  await waitFor(() => expect(onAnswer).toHaveBeenCalledWith({ choices: answer.choices }))
  cleanup()
  const free = userQuestionView(userQuestionInputSchema.parse({ question: input.question, options: [], responseKind: 'free-text' }))
  render(<ExecutionQuestionCard pending={{ runId: 'run', callId: 'free', question: free }} onAnswer={onAnswer} />)
  const freeField = screen.getByRole('textbox', { name: '其他想法' })
  expect(freeField).not.toHaveAttribute('maxlength')
  fireEvent.change(freeField, { target: { value: other } })
  fireEvent.click(screen.getByRole('button', { name: '提交文字回答' }))
  await waitFor(() => expect(onAnswer).toHaveBeenLastCalledWith({ choices: [], other }))
})
