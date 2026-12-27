import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StudioClock, StudioSchedule } from '../../src/renderer/workbench/studio/StudioSchedule'
import { addStudioTask, checkStudioReceipts, nextStudioTime, readStudioTasks, scheduleKey, scheduleRoute,
  tickStudioTasks, updateStudioTasks, type SchedulePorts } from '../../src/renderer/workbench/studio/studioScheduleStore'
import { disclosedExecutionSettings, executionDesktopRequestSchema, type ExecutionDesktopAPI } from '../../src/shared/workbench/executionDesktop'
import type { ExecutionSettingsAPI } from '../../src/shared/workbench/executionSettingsDesktop'
import type { ExecutionSettingsView } from '../../src/shared/workbench/executionSettings'

const first = +new Date(2030, 0, 30, 15, 30)
const previousLock = Object.getOwnPropertyDescriptor(navigator, 'locks')
const workspaceId = 'workspace-a'
const mounted = first - 60000
beforeEach(() => {
  let tail = Promise.resolve()
  Object.defineProperty(navigator, 'locks', { configurable: true, value: {
    request: vi.fn((_key: string, fn: () => unknown) => {
      const done = tail.then(fn)
      tail = done.then(() => {}, () => {})
      return done
    }),
  } })
})
afterEach(() => {
  cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); localStorage.clear()
  if (previousLock) Object.defineProperty(navigator, 'locks', previousLock)
  else Reflect.deleteProperty(navigator, 'locks')
})

function fixture() {
  const view = {
    profile: { revision: 4, roles: { conversation: { connectionId: 'route-1', model: 'assistant' },
      imageGenerate: null, imageEdit: null, vision: null } },
    connections: [{ hasCredential: true, revoked: false, connection: { id: 'route-1', revision: 9, provider: 'provider',
      billing: { kind: 'metered' }, auth: { kind: 'api-key', credentialRef: 'not-to-be-stored' } } }],
  } as ExecutionSettingsView
  const api = {
    createConversation: vi.fn(async () => ({ workspaceId, conversationId: crypto.randomUUID(), revision: 7 })),
    send: vi.fn(async (_input: unknown) => ({ submission: { state: 'accepted', runId: 'r1' }, run: { status: 'completed' } })),
    submission: vi.fn(async (): Promise<unknown> => null), run: vi.fn(async () => ({ status: 'completed' })),
    subscribe: vi.fn(() => () => {}),
  }
  const settingsAPI = { read: vi.fn(async () => view) }
  const ports = { api: api as unknown as ExecutionDesktopAPI, settingsAPI: settingsAPI as unknown as ExecutionSettingsAPI, onCreated: vi.fn(), workspaceId }
  return { api, view, settingsAPI, ports }
}

async function plan(frequency: 'daily' | 'weekly' | 'once' = 'daily') {
  vi.useFakeTimers()
  vi.setSystemTime(mounted)
  const inputs = fixture()
  await addStudioTask(workspaceId, first, frequency, '整理本周待办', scheduleRoute(inputs.view))
  vi.setSystemTime(first)
  return inputs
}
const run = (ports: SchedulePorts, started = mounted) => tickStudioTasks(ports, started, () => true)

describe('local workspace schedules', () => {
  it('sleeps in an empty workspace and wakes when the first plan is added', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(mounted)
    const { api, ports, view } = fixture()
    const clock = render(<StudioClock {...ports}/>)
    expect(api.subscribe).not.toHaveBeenCalled()
    await addStudioTask(workspaceId, first, 'once', '定时简报', scheduleRoute(view))
    expect(api.subscribe).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(65000) })
    expect(api.send).toHaveBeenCalledOnce()
    expect(readStudioTasks(workspaceId)[0].last?.status).toEqual('completed')
    clock.unmount()
  })

  it('serializes two owners, advances a daily slot, and sends only to a new read-only conversation with the displayed model', async () => {
    const { api, ports, view } = await plan()
    await Promise.all([run(ports), run(ports), run(ports)])
    expect(api.createConversation).toHaveBeenCalledTimes(1)
    expect(api.send).toHaveBeenCalledTimes(1)
    expect(ports.onCreated).toHaveBeenCalledTimes(1)
    const task = readStudioTasks(workspaceId)[0]
    expect(task.next).toBe(+new Date(2030, 0, 31, 15, 30))
    expect(task.last?.status).toBe('completed')
    const sent = api.send.mock.calls[0][0] as Record<string, unknown>
    expect(sent).toEqual({ workspaceId, conversationId: task.last?.conversationId, submissionId: task.last?.submissionId,
      text: '整理本周待办', permission: 'read-only', expectedRevision: 7, mode: 'queue', documents: [], attachments: [],
      disclosedSettings: disclosedExecutionSettings(view) })
    expect(executionDesktopRequestSchema.safeParse({ type: 'send', ...sent }).success).toBe(true)
    expect(localStorage.getItem(scheduleKey(workspaceId))).not.toContain('not-to-be-stored')
    expect(readStudioTasks('other')).toEqual([])
  })

  it('does not run missed or paused tasks and advances the weekly calendar across month boundaries', async () => {
    const { api, ports } = await plan('weekly')
    await run(ports, first + 1)
    const task = readStudioTasks(workspaceId)[0]
    expect(task.last?.status).toBe('missed')
    expect(task.next).toBe(+new Date(2030, 1, 6, 15, 30))
    vi.setSystemTime(+new Date(2030, 2, 1, 10, 0))
    await run(ports)
    expect(readStudioTasks(workspaceId)[0].next).toBe(+new Date(2030, 2, 6, 15, 30))
    await updateStudioTasks(workspaceId, items => { items[0].paused = true })
    vi.setSystemTime(+new Date(2030, 2, 6, 15, 30))
    await run(ports)
    expect(api.createConversation).not.toHaveBeenCalled()
    expect(nextStudioTime({ first, frequency: 'once' }, first)).toBeNull()
  })

  it('stops after a route change and does not automatically retry when settings revert', async () => {
    const { view, ports, api } = await plan()
    view.connections[0].connection.revision++
    await run(ports)
    expect(readStudioTasks(workspaceId)[0]).toMatchObject({ paused: true, last: { status: 'failed' } })
    view.connections[0].connection.revision--
    await run(ports)
    expect(api.send).not.toHaveBeenCalled()
    expect(api.createConversation).not.toHaveBeenCalled()
  })

  it('reconciles a lost send response by its persisted submission id, without creating a second submission', async () => {
    const { api, ports } = await plan('once')
    api.send.mockRejectedValueOnce(new Error('transport'))
    api.submission.mockResolvedValue({ state: 'accepted', runId: 'r1' })
    await run(ports); await run(ports); await checkStudioReceipts(ports)
    const task = readStudioTasks(workspaceId)[0]
    expect(task.next).toBeNull()
    expect(task.last?.status).toBe('completed')
    expect(api.send).toHaveBeenCalledOnce()
    expect(api.submission).toHaveBeenCalledWith({ workspaceId, submissionId: task.last?.submissionId, conversationId: task.last?.conversationId })
  })

  it('blocks further sends on an unacknowledged result, a revoked plan, or storage corruption', async () => {
    const { api, ports } = await plan()
    api.send.mockRejectedValueOnce(new Error('transport'))
    await run(ports)
    expect(readStudioTasks(workspaceId)[0]).toMatchObject({ paused: true, last: { status: 'unknown' } })
    localStorage.setItem(scheduleKey(workspaceId), 'invalid')
    await expect(run(ports)).rejects.toThrow()
    expect(localStorage.getItem(scheduleKey(workspaceId))).toBe('invalid')
    expect(api.send).toHaveBeenCalledOnce()
  })

  it('recovers a late running receipt on clock remount and skips the next slot without losing its identity', async () => {
    const { api, ports } = await plan()
    api.send.mockRejectedValueOnce(new Error('lost ACK'))
    await run(ports)
    const [lost] = readStudioTasks(workspaceId)
    expect(lost.last?.status).toBe('unknown')
    vi.setSystemTime(first + 180000)
    api.submission.mockResolvedValue({ state: 'accepted', runId: 'late' })
    api.run.mockResolvedValue({ status: 'running' })
    const clock = render(<StudioClock {...ports} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    const [found] = readStudioTasks(workspaceId)
    expect(found).toMatchObject({ paused: true, last: { submissionId: lost.last!.submissionId, status: 'running' } })
    expect(found.last?.message).toBeUndefined()
    clock.unmount()
    render(<StudioSchedule {...ports} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '恢复' })) })
    expect(readStudioTasks(workspaceId)[0].paused).toBe(false)
    vi.setSystemTime(lost.next!)
    await run(ports)
    expect(readStudioTasks(workspaceId)[0]).toMatchObject({ last: found.last, skipped: lost.next })
    expect(api.send).toHaveBeenCalledOnce()
  })

  it('keeps an unresolved submission paused until resume finds its real completion, then sends only a fresh slot', async () => {
    const { api, ports } = await plan()
    api.send.mockRejectedValueOnce(new Error('lost ACK'))
    await run(ports)
    const [lost] = readStudioTasks(workspaceId)
    const panel = render(<StudioSchedule {...ports} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    const resume = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: '恢复' })) })
    await resume()
    expect(readStudioTasks(workspaceId)[0]).toEqual(lost)
    expect(screen.getByRole('alert')).toHaveTextContent('回执')
    api.submission.mockResolvedValue({ state: 'accepted', runId: 'original' })
    await resume()
    expect(api.submission).toHaveBeenLastCalledWith({ workspaceId, conversationId: lost.last!.conversationId,
      submissionId: lost.last!.submissionId })
    expect(api.run).toHaveBeenCalledWith('original')
    expect(readStudioTasks(workspaceId)[0]).toMatchObject({ paused: false, last: { status: 'completed' } })
    expect(api.send).toHaveBeenCalledOnce()
    panel.unmount()
    vi.setSystemTime(lost.next!)
    await run(ports)
    expect(api.send).toHaveBeenCalledTimes(2)
    expect(readStudioTasks(workspaceId)[0].last?.submissionId).not.toBe(lost.last!.submissionId)
  })

  it('protects an already resumed unknown occurrence in storage without blocking another plan', async () => {
    const { api, ports, view } = await plan()
    api.send.mockRejectedValueOnce(new Error('lost ACK'))
    await run(ports)
    const [lost] = readStudioTasks(workspaceId)
    await updateStudioTasks(workspaceId, tasks => { tasks[0].paused = false }) // Older clients allowed this.
    await addStudioTask(workspaceId, lost.next!, 'once', '另一份简报', scheduleRoute(view))
    vi.setSystemTime(lost.next!)
    await run(ports)
    expect(readStudioTasks(workspaceId)).toMatchObject([
      { text: '另一份简报', last: { status: 'completed' } },
      { last: lost.last, skipped: lost.next },
    ])
    expect(api.send).toHaveBeenCalledTimes(2)
    expect(api.send.mock.calls[1][0]).toMatchObject({ text: '另一份简报', permission: 'read-only' })
  })

  it('does not replace an acknowledged run with a late empty lookup from another window', async () => {
    const { api, ports } = await plan()
    let finishLookup!: (value: null) => void
    let checking!: Promise<void>
    api.submission.mockImplementationOnce(() => new Promise(resolve => { finishLookup = resolve }))
    api.send.mockImplementationOnce(async () => {
      vi.setSystemTime(first + 180000)
      checking = checkStudioReceipts(ports)
      return { submission: { state: 'accepted', runId: 'r1' }, run: { status: 'running' } }
    })
    await run(ports)
    finishLookup(null)
    await checking
    expect(readStudioTasks(workspaceId)[0]).toMatchObject({ paused: false, last: { status: 'running' } })
    expect(api.send).toHaveBeenCalledOnce()
  })

  it('rechecks deletion while the host is creating a conversation', async () => {
    const { api, ports } = await plan()
    api.createConversation.mockImplementationOnce(async () => {
      await updateStudioTasks(workspaceId, items => { items.splice(0) })
      return { workspaceId, conversationId: crypto.randomUUID(), revision: 1 }
    })
    await run(ports)
    expect(api.send).not.toHaveBeenCalled()
    expect(readStudioTasks(workspaceId)).toEqual([])
  })

  it('does not schedule while a different workspace is active or after clock teardown', async () => {
    const { api, ports } = await plan()
    vi.setSystemTime(mounted)
    const mountedClock = render(<StudioClock {...ports} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(15000) })
    mountedClock.rerender(<StudioClock {...ports} workspaceId="other" />)
    await act(async () => { await vi.advanceTimersByTimeAsync(50000) })
    mountedClock.unmount()
    await act(async () => { await vi.advanceTimersByTimeAsync(60000) })
    expect(api.send).not.toHaveBeenCalled()
    expect(readStudioTasks(workspaceId)[0].last).toBeUndefined()
  })

  it('fires once with two clocks and refuses a dispatch if the slot cannot be durably claimed', async () => {
    const { api, ports } = await plan()
    vi.setSystemTime(mounted)
    const clocks = render(<><StudioClock {...ports} /><StudioClock {...ports} /></>)
    await act(async () => { await vi.advanceTimersByTimeAsync(65000) })
    expect(api.send).toHaveBeenCalledOnce()
    clocks.unmount()
    vi.setSystemTime(first + 86400000)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('No space') })
    await expect(run(ports)).rejects.toThrow('No space')
    expect(api.send).toHaveBeenCalledOnce()
    expect(api.createConversation).toHaveBeenCalledOnce()
  })

  it('lists all configured routes in the consent and never sends without a lock', async () => {
    const { api, ports, view } = await plan()
    view.profile.roles.vision = { ...view.profile.roles.conversation!, model: 'vision' }
    const { model } = scheduleRoute(view)
    expect(model).toContain('provider · assistant · 按量计费')
    expect(model).toContain('provider · vision · 按量计费')
    Reflect.deleteProperty(navigator, 'locks')
    await expect(run(ports)).rejects.toThrow('安全锁定')
    expect(api.send).not.toHaveBeenCalled()
  })

  it('refreshes the open schedule without losing form input or carrying consent to a changed route', async () => {
    const { api, ports, view, settingsAPI } = fixture()
    const unavailable = { ...view, connections: [] }
    settingsAPI.read.mockResolvedValueOnce(unavailable)
    const panel = render(<StudioSchedule {...ports} />)
    await screen.findByText('请先在设置中配置可用的对话模型。')
    const consent = screen.getByRole('checkbox') as HTMLInputElement
    expect(consent.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('任务内容'), { target: { value: '下次整理周报的提纲' } })
    fireEvent.change(screen.getByLabelText('首次运行'), { target: { value: '2030-02-15T13:50' } })
    fireEvent.change(screen.getByLabelText('重复'), { target: { value: 'weekly' } })
    panel.rerender(<StudioSchedule {...ports} settings={view} />)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(consent.disabled).toBe(false)
    fireEvent.click(consent)
    panel.rerender(<StudioSchedule {...ports} settings={{ ...view }} />)
    expect(consent.checked).toBe(true)

    const changed = structuredClone(view)
    changed.profile.roles.conversation!.model = 'updated'
    panel.rerender(<StudioSchedule {...ports} settings={changed} />)
    expect(screen.getByText(/provider · updated/)).toBeTruthy()
    expect(consent.checked).toBe(false)
    fireEvent.click(consent)
    panel.rerender(<StudioSchedule {...ports} settings={unavailable} />)
    expect(consent.checked).toBe(false)
    expect(consent.disabled).toBe(true)
    expect(screen.getByDisplayValue('下次整理周报的提纲')).toBeTruthy()
    expect((screen.getByLabelText('首次运行') as HTMLInputElement).value).toBe('2030-02-15T13:50')
    expect((screen.getByLabelText('重复') as HTMLSelectElement).value).toBe('weekly')
    expect(screen.getByText(/填写内容尚未保存/)).toBeTruthy()
    expect(readStudioTasks(workspaceId)).toEqual([])
    expect(api.send).not.toHaveBeenCalled()
  })

  it('requires explicit consent, clears it on edits, and can pause, resume and delete without calling the model', async () => {
    const { api, ports } = fixture()
    render(<StudioSchedule {...ports} />)
    const consent = screen.getByRole('checkbox')
    await waitFor(() => expect((consent as HTMLInputElement).disabled).toBe(false))
    const create = screen.getByRole('button', { name: '启用计划' })
    fireEvent.change(screen.getByLabelText('任务内容'), { target: { value: '复核数据' } })
    expect((create as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(consent)
    fireEvent.change(screen.getByLabelText('重复'), { target: { value: 'weekly' } })
    expect((consent as HTMLInputElement).checked).toBe(false)
    fireEvent.click(consent)
    fireEvent.click(create)
    fireEvent.click(await screen.findByRole('button', { name: '暂停' }))
    fireEvent.click(await screen.findByRole('button', { name: '恢复' }))
    await screen.findByRole('button', { name: '暂停' })
    fireEvent.click(screen.getByRole('button', { name: '删除' }))
    fireEvent.click(screen.getByRole('button', { name: '确认删除计划' }))
    await waitFor(() => expect(readStudioTasks(workspaceId)).toHaveLength(0))
    expect(api.send).not.toHaveBeenCalled()
  })
})
