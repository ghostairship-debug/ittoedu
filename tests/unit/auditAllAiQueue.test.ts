// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { ExecutionDesktopService } from '../../src/main/workbench/execution/ExecutionDesktopService'

const proto = ExecutionDesktopService.prototype as any
function queue(records: any[], runs: any[] = []) {
  const conversation = { workspaceId: 'w', conversationId: 'c', messages: [], runIndex: { builtinRunIds: [] } }
  const h = Object.assign(Object.create(proto), {
    options: { documents: { registry: { list: () => [] } } }, queues: new Map(), acpControllers: new Map(), recoveryIssues: new Map(),
    stoppingConversations: new Set(),
    runs: { list: async () => runs, recoveryIssues: [] }, engine: { recover: vi.fn(async () => {}), read: async (id: string) => runs.find(run => run.runId === id) },
    conversations: { readConversation: async () => conversation },
    submissions: { list: async () => records, pausedReason: async () => undefined, clearEmptyPauses: async () => {},
      hasPendingInput: (id: string) => records.some(record => record.conversationId === id && ['queued', 'starting'].includes(record.state)),
      update: async (id: string, patch: any) => Object.assign(records.find(record => record.submissionId === id), patch) },
    clearElementCards: async () => {}, collectAttachmentReleases: async () => {}, activeRun: async () => null,
    bindRun: vi.fn(async () => conversation), collectReply: vi.fn(async () => {}),
    startSubmission: vi.fn(async (record: any) => Object.assign(record, { state: 'accepted', runId: `run-${record.submissionId}` })),
  })
  return h
}
it('1C-18 skips the submission directory after a run ends with no queued input', async () => {
  const h = queue([{ conversationId: 'c', state: 'accepted' }, { conversationId: 'other', state: 'queued' }],
    [{ runId: 'done', input: { conversationId: 'c', taskId: 'old' }, status: 'completed' }])
  h.submissions.read = async () => null
  const list = vi.spyOn(h.submissions, 'list')
  await h.afterRunEnd('done')
  expect(h.collectReply).toHaveBeenCalledOnce()
  expect(list).not.toHaveBeenCalled()
})

it('retries a transient recovery error on demand and rebinds original submissions without replay', async () => {
  const run = { runId: 'done', input: { taskId: 'old' }, status: 'completed' }
  const records = ['old', 'uncertain'].map(submissionId => ({ submissionId, state: 'starting', workspaceId: 'w', conversationId: 'c' }))
  const h = queue(records, [run])
  h.engine.stop = vi.fn(async () => run)
  h.submissions.list = vi.fn(async () => records).mockResolvedValueOnce(records)
    .mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }))
  const query = { type: 'submissions', workspaceId: 'w', conversationId: 'c' }
  await expect(h.operate(query)).rejects.toThrow()
  await expect(h.operate({ type: 'stop', runId: run.runId })).resolves.toEqual(run)
  expect(h.engine.stop).toHaveBeenCalledWith(run.runId)
  await expect(Promise.all([h.operate(query), h.operate(query)])).resolves.toMatchObject([
    [{ submissionId: 'old' }, { state: 'failed', failure: { code: 'submission-outcome-unknown' } }],
    [{ submissionId: 'old' }, { state: 'failed' }],
  ])
  expect(h.engine.recover).toHaveBeenCalledTimes(2)
  expect(h.bindRun).toHaveBeenCalledExactlyOnceWith(records[0], run)
  expect(h.startSubmission).not.toHaveBeenCalled()
})

it('allows stop and shutdown cleanup while the current recovery fails', async () => {
  const h = queue([])
  h.engine.recover.mockRejectedValue(new Error('busy'))
  h.engine.stop = vi.fn(async () => null)
  h.engine.shutdown = h.engine.settleDocumentBindings = async () => {}
  h.events = h.delegationProjection = { flush: async () => {}, flushPending: async () => {} }
  h.timelineViews = new Map()
  h.releaseElementChanges = vi.fn()
  await expect(h.operate({ type: 'stop', runId: 'live' })).resolves.toBeNull()
  expect(h.engine.stop).toHaveBeenCalledWith('live')
  await h.shutdown()
  expect(h.releaseElementChanges).toHaveBeenCalledOnce()
})

it('uses one ordered submission snapshot and pause lookup for a batch, independently reading a single item', async () => {
  const h = queue([])
  await h.ready(); await h.recoveryAndRebindPromise
  const records = ['queued', 'accepted', 'queued', 'queued'].map((state, i) => ({
    submissionId: crypto.randomUUID(), state, workspaceId: 'w', conversationId: i === 2 ? 'other' : 'c' }))
  h.submissions.list = vi.fn(async () => records)
  h.submissions.read = async () => records[3]
  h.submissions.pausedReason = vi.fn(async () => 'user')
  const scope = { workspaceId: 'w', conversationId: 'c' }
  expect(await h.operate({ ...scope, type: 'submissions' })).toEqual([
    { ...records[0], position: 1, queuePausedReason: 'user' }, records[1],
    { ...records[3], position: 2, queuePausedReason: 'user' },
  ])
  expect(h.submissions.list).toHaveBeenCalledOnce()
  expect(h.submissions.pausedReason).toHaveBeenCalledExactlyOnceWith('c')
  expect(await h.operate({ ...scope, type: 'submission', submissionId: records[3]!.submissionId })).toMatchObject({ position: 2, queuePausedReason: 'user' })
  expect(h.submissions.list).toHaveBeenCalledTimes(2)
  expect(h.submissions.pausedReason).toHaveBeenCalledTimes(2)
})

it('CA-007 retires a no-run starting record and starts the following input without replaying the old submission', async () => {
  const records = [{ submissionId: 'old', state: 'starting', workspaceId: 'w', conversationId: 'c' }, { submissionId: 'next', state: 'queued', workspaceId: 'w', conversationId: 'c' }]
  const h = queue(records)
  await h.ready(); await h.recoveryAndRebindPromise
  expect(records[0]).toMatchObject({ state: 'failed', failure: { code: 'submission-outcome-unknown' } })
  expect(h.startSubmission.mock.calls.map(([record]: any[]) => record.submissionId)).toEqual(['next'])
})
it('CA-054 continues after a local item failed before creating a run', async () => {
  const records = ['bad', 'good'].map(submissionId => ({ submissionId, state: 'queued', workspaceId: 'w', conversationId: 'c' }))
  const h = queue(records)
  h.startSubmission.mockImplementation(async (record: any) => Object.assign(record, { state: record.submissionId === 'bad' ? 'failed' : 'accepted' }))
  await h.startNext('c')
  expect(h.startSubmission.mock.calls.map(([record]: any[]) => record.submissionId)).toEqual(['bad', 'good'])
})
it('CA-124 projects an already terminal answer during rebind without another engine start', async () => {
  const run = { runId: 'done', input: { taskId: 'old' }, status: 'completed' }
  const h = queue([{ submissionId: 'old', state: 'accepted', workspaceId: 'w', conversationId: 'c' }], [run])
  await h.ready(); await h.recoveryAndRebindPromise
  expect(h.collectReply).toHaveBeenCalledWith(run)
  expect(h.startSubmission).not.toHaveBeenCalled()
})
