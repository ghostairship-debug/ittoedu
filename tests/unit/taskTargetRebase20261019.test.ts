// @vitest-environment node
import { expect, it } from 'vitest'
import { firstPage, openTaskProject, taskModel } from '../helpers/glxTaskProject'

it('re-resolves the stable page against the new run and the latest unsaved geometry', async () => {
  const { run, tools, documentId, humanEdit, close } = await openTaskProject()
  try {
    const original = await tools.taskTargetContext(run, { project: documentId, path: firstPage })
    await humanEdit({ '.guoling/deck.json': taskModel(900).resources.assets['.guoling/deck.json'] })
    await tools.beginRun({ runId: 'fresh', actor: 'agent', documents: [{ documentId, writable: [{ kind: 'course-surface', surfaceId: 'start' }] }] })
    try {
      const refreshed = await tools.taskTargetContext('fresh', undefined, { ...original, project: 'expired-parent-selector' })
      expect(refreshed).toMatchObject({ path: firstPage, revision: original!.revision + 1, viewport: { width: 900 }, target: original!.target })
      expect(refreshed).not.toHaveProperty('project')
      expect(original!.viewport.width).toBe(800)
    } finally { await tools.stop('fresh') }
  } finally { await close() }
})

it('does not treat a frozen declaration as fresh permission for another document, session or page', async () => {
  const { run, tools, documentId, close } = await openTaskProject()
  try {
    const old = await tools.taskTargetContext(run, { path: firstPage })
    await expect(tools.taskTargetContext(run, undefined, { ...old, documentId: 'another' })).rejects.toThrow()
    await expect(tools.taskTargetContext(run, undefined, { ...old, epoch: 'another' })).rejects.toMatchObject({ code: 'stale-epoch' })
    await tools.beginRun({ runId: 'limited', actor: 'agent', documents: [{ documentId, writable: [{ kind: 'course-surface', surfaceId: 'other' }] }] })
    try {
      await expect(tools.taskTargetContext('limited', undefined, old)).rejects.toMatchObject({ code: 'not-authorized' })
    } finally { await tools.stop('limited') }
  } finally { await close() }
})
