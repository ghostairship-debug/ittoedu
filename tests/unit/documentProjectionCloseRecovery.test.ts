// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { deferred, projectionRecoveryFixture } from '../helpers/projectionRecoveryFixture'

it('keeps the final input queued while close is pending and resumes it exactly once on cancellation', async () => {
  const { projection, api, snapshot } = await projectionRecoveryFixture()
  const started = deferred(), release = deferred(), dispatch = api.dispatch.bind(api)
  const sent = vi.spyOn(api, 'dispatch').mockImplementationOnce(async (...args) => {
    started.resolve()
    await release.promise
    return dispatch(...args)
  })
  const pending = projection.edit({ type: 'markdown.replace', source: '中间输入' })
  await started.promise
  const final = projection.edit({ type: 'markdown.replace', source: '最终输入' })
  projection.suspendForClose()
  release.resolve()
  await pending
  expect(projection.read()).toMatchObject({ draft: { source: '最终输入' }, pending: [{ status: 'queued' }] })
  expect((await api.read(snapshot.documentId)).model.source).toBe('中间输入')
  expect(sent).toHaveBeenCalledOnce()
  projection.resumeAfterCloseCancelled()
  await final
  expect(await projection.drain()).toMatchObject({ model: { source: '最终输入' }, undoDepth: 2 })
  expect(sent).toHaveBeenCalledTimes(2)
})

it('accepts suspended input only after cancelling close', async () => {
  const { projection, api, snapshot } = await projectionRecoveryFixture()
  const command = { type: 'markdown.replace' as const, source: '最终输入' }
  projection.suspendForClose()
  await expect(projection.edit(command)).rejects.toThrow('正在关闭文档')
  expect((await api.read(snapshot.documentId)).undoDepth).toBe(0)
  projection.resumeAfterCloseCancelled()
  await projection.edit(command)
  expect(await projection.drain()).toMatchObject({ model: { source: '最终输入' }, undoDepth: 1 })
})
