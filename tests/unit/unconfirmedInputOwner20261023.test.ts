// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { deferred, projectionRecoveryFixture as fixture } from '../helpers/projectionRecoveryFixture'
import type { DocumentOperationResult } from '../../src/shared/workbench/document'

const deletion = { type: 'markdown.splice' as const, from: 0, to: 4, text: '' }

it('can query the original deletion after its control vanished without replaying or changing the foreground document', async () => {
  const h = await fixture(), dispatch = h.api.dispatch.bind(h.api)
  const sent = vi.spyOn(h.api, 'dispatch').mockImplementationOnce(async (...args) => {
    await dispatch(...args); throw new Error('ACK lost after deletion')
  })
  const failure = await h.projection.edit(deletion).catch(error => error)
  const { documentId } = h.snapshot
  expect((await h.api.read(documentId)).model.source).toBe('正文')
  expect(h.projection.read().pending).toMatchObject([{ operationId: failure.operationId, status: 'unknown' }])
  const other = await h.api.create({ kind: 'text', source: '其他', resources: { assets: {}, components: {} } }, 'other.txt')
  const foreground = await h.attach(other.documentId), before = foreground.read()
  const lookup = vi.spyOn(h.api, 'lookup')
  const outcome = await h.projection.queryInputResolution(failure.operationId)
  expect(outcome).toMatchObject({ status: 'settled', result: { status: 'applied', operationId: failure.operationId, revision: 1 } })
  expect(lookup).toHaveBeenCalledWith(documentId, failure.operationId)
  expect(sent).toHaveBeenCalledTimes(1)
  expect(foreground.read()).toEqual(before)
  expect(h.projection.read()).toMatchObject({ committed: { undoDepth: 1 }, pending: [], error: null })
})

it('keeps a missing original receipt pending and rejects the same identity after the session changes', async () => {
  const h = await fixture()
  const sent = vi.spyOn(h.api, 'dispatch').mockRejectedValueOnce(new Error('transport unavailable'))
  const { operationId } = await h.projection.edit(deletion).catch(error => error)
  const lookup = vi.spyOn(h.api, 'lookup')
  expect(await h.projection.queryInputResolution(operationId)).toEqual({ status: 'pending' })
  await expect(h.projection.releaseRejectedOperation(operationId)).rejects.toThrow('请先核实')
  expect(h.projection.read().pending).toHaveLength(1)
  expect((await h.api.read(h.snapshot.documentId)).model.source).toBe(h.snapshot.model.source)
  expect(sent).toHaveBeenCalledTimes(1)
  h.projection.dispose()
  await h.api.close(h.snapshot.documentId, true)
  const reopened = await h.api.open(h.filename), next = await h.attach(reopened.documentId)
  expect(reopened.epoch).not.toBe(h.snapshot.epoch)
  const before = lookup.mock.calls.length
  await expect(next.queryInputResolution(operationId)).rejects.toThrow('原输入操作已不可定位')
  expect(lookup).toHaveBeenCalledTimes(before)
  expect(next.read().pending).toEqual([])
})

it('ends only the confirmed unapplied proposal without a read gate or releasing its foreign dependent', async () => {
  const h = await fixture(), started = deferred(), release = deferred()
  const sent = vi.spyOn(h.api, 'dispatch').mockImplementationOnce(async operation => {
    started.resolve(); await release.promise
    return { status: 'failed', applied: false, documentId: operation.documentId,
      operationId: operation.operationId, code: 'refused', message: 'Definite zero-write refusal' } satisfies DocumentOperationResult
  })
  const first = h.projection.edit(deletion)
  await started.promise
  const second = h.projection.edit({ type: 'markdown.replace', source: '后续' }).catch(error => error)
  await vi.waitFor(() => expect(h.projection.read().pending).toHaveLength(2))
  release.resolve()
  const failure = await first, dependent = await second
  expect(failure.status).toBe('failed')
  const read = vi.spyOn(h.api, 'read').mockRejectedValue(new Error('temporary snapshot failure'))
  await h.projection.releaseRejectedOperation(failure.operationId)
  expect(h.projection.read().pending).toMatchObject([{ operationId: dependent.operationId, status: 'blocked' }])
  expect(h.host.registry.get(h.snapshot.documentId).read()).toMatchObject({ undoDepth: 0, model: h.snapshot.model })
  await h.projection.releaseUnsubmittedOperation(dependent.operationId)
  expect(h.projection.read().pending).toEqual([])
  expect(read).not.toHaveBeenCalled()
  expect(sent).toHaveBeenCalledTimes(1)
})
