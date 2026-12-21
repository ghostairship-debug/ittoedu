// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { DocumentExactAckUnknownError } from '../../src/renderer/documents/DocumentProjection'
import { deferred, projectionRecoveryFixture } from '../helpers/projectionRecoveryFixture'

describe('document close lifecycle', () => {
  it('publishes no transient error on normal close and keeps a canceled view editable', async () => {
    const { api, snapshot, projection } = await projectionRecoveryFixture()
    const errors: string[] = []
    const stop = projection.subscribe(() => {
      const error = projection.read().error
      if (error) errors.push(error.kind)
    })
    try {
      projection.suspendForClose()
      projection.resumeAfterCloseCancelled()
      await projection.edit({ type: 'markdown.replace', source: 'after cancel' })
      expect(await projection.drain()).toMatchObject({ revision: 1, undoDepth: 1, model: { source: 'after cancel' } })
      projection.suspendForClose()
      await api.close(snapshot.documentId, true)
      expect(projection.read()).toMatchObject({ connected: false, error: null })
      expect(errors).toEqual([])
      expect(await api.list()).toEqual([])
    } finally { stop() }
  })

  it('retains an unacknowledged edit when Main closes before its dispatch resolves', async () => {
    const h = await projectionRecoveryFixture(), { projection } = h
    const sent = deferred(), hold = deferred(), dispatch = h.api.dispatch
    vi.spyOn(h.api, 'dispatch').mockImplementationOnce(async operation => {
      sent.resolve()
      await hold.promise
      return dispatch(operation)
    })
    const editing = projection.edit({ type: 'markdown.replace', source: 'recover input' }).catch(error => error)
    try {
      await sent.promise
      await h.api.close(h.snapshot.documentId, true)
      expect(projection.read()).toMatchObject({ connected: false, error: { kind: 'closed' }, pending: [{ status: 'sending' }],
        draft: { source: 'recover input' } })
      hold.resolve()
      expect(await editing).toBeInstanceOf(Error)
      expect(projection.read()).toMatchObject({ error: { kind: 'disconnected', code: 'ack-unknown' }, pending: [{ status: 'unknown' }],
        draft: { source: 'recover input' } })
    } finally { hold.resolve(); await editing }
  })

  it('keeps an exact operation with an unknown receipt diagnosable even outside the normal queue', async () => {
    const h = await projectionRecoveryFixture(), { projection } = h
    const snapshot = await projection.drain(), release = projection.reservePrecommit(), sent = deferred(), hold = deferred()
    vi.spyOn(h.api, 'dispatch').mockImplementationOnce(async () => {
      sent.resolve()
      await hold.promise
      throw new Error('receipt unavailable')
    })
    const editing = projection.editExact(snapshot, { type: 'markdown.replace', source: 'exact input' }, 'exact-close').catch(error => error)
    try {
      await sent.promise
      await h.api.close(snapshot.documentId, true)
      expect(projection.read()).toMatchObject({ connected: false, error: { kind: 'closed' }, pending: [], draft: null })
      hold.resolve()
      expect(await editing).toBeInstanceOf(DocumentExactAckUnknownError)
      expect(projection.read().error?.kind).toBe('closed')
    } finally { hold.resolve(); await editing; release(); projection.dispose() }
  })
})
