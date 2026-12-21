// @vitest-environment node
import { expect, it } from 'vitest'
import { taskTargetDeclaration, taskTargetRegion, taskTargetViewport, type TaskFrame } from '../../src/shared/workbench/taskTargetContext'
import { firstPage, otherPage, openTaskProject } from '../helpers/glxTaskProject'

it('captures real geometry and preserves only an explicit region for this exact page', async () => {
  const { run, tools, close } = await openTaskProject()
  try {
    expect(await tools.taskTargetContext(run)).toBeUndefined()
    const page = (await tools.taskTargetContext(run, { path: firstPage }))!
    expect(taskTargetViewport(page)).toEqual({ width: 800, height: 600 })
    expect(taskTargetDeclaration(page)).toEqual({ path: firstPage })
    const region: TaskFrame = { width: 320, height: 200, transform: [1, 0, 0, 1, 20, 20] }
    const original = await tools.taskTargetContext(run, { path: firstPage, region })
    const resumed = (await tools.taskTargetContext(run, undefined, original))!
    expect(taskTargetViewport(resumed)).toEqual({ width: 320, height: 200 })
    expect(taskTargetDeclaration(resumed)).toEqual({ path: firstPage, region })
    expect(taskTargetRegion(resumed, page)).toEqual(region)
    expect(taskTargetRegion(resumed, (await tools.taskTargetContext(run, { path: otherPage }))!)).toBeUndefined()
    expect(taskTargetRegion(resumed, { ...page, epoch: 'reopened' })).toBeUndefined()
    expect(await tools.taskTargetContext(run, undefined, { ...original, regionStatus: 'current-object' })).not.toHaveProperty('region')
  } finally { await close() }
})
