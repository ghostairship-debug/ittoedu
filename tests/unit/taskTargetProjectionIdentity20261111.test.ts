// @vitest-environment node
import { expect, it } from 'vitest'
import { firstPage, otherPage, openTaskProject, taskModel } from '../helpers/glxTaskProject'

it('rejects a page removed and recreated with the same path and a new identity', async () => {
  const { run, tools, humanEdit, close } = await openTaskProject()
  try {
    const old = await tools.taskTargetContext(run, { path: firstPage })
    const replacement = taskModel(800, 'new-id')
    await humanEdit(replacement.resources.assets)
    await expect(tools.prepareTaskTargetInputs(run, undefined, old)).rejects.toMatchObject({ code: 'stale-epoch' })
    expect(await tools.taskTargetContext(run, { path: firstPage })).toMatchObject({ target: { container: { pageId: 'new-id' } } })
  } finally { await close() }
})

it('never broadens a page grant to another page or treats a block or dependency as a page', async () => {
  const { run, tools, close } = await openTaskProject([{ kind: 'course-surface', surfaceId: 'start' }])
  try {
    expect(await tools.taskTargetContext(run, { path: firstPage })).toMatchObject({ path: firstPage })
    await expect(tools.prepareTaskTargetInputs(run, { path: otherPage })).rejects.toMatchObject({ code: 'not-authorized' })
    for (const path of ['pages/app.js', 'card.html', 'unknown.html'])
      await expect(tools.prepareTaskTargetInputs(run, { path })).rejects.toMatchObject({ code: 'invalid-target' })
  } finally { await close() }
})

it('rejects an instance-only grant for the containing page', async () => {
  const { run, tools, close } = await openTaskProject([{ kind: 'course-instance', surfaceId: 'start', instanceId: 'card' }])
  try {
    await expect(tools.prepareTaskTargetInputs(run, { path: firstPage })).rejects.toMatchObject({ code: 'not-authorized' })
  } finally { await close() }
})
