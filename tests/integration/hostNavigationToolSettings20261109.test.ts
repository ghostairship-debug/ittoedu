import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { ContentApplyService } from '../../src/main/workbench/contentApply/applyService'
import { buildPublishedCourseV3 } from '../../src/core/publish/componentPlatform/buildPublishedCourseV3'
import type { JsonObject } from '../../src/shared/contracts/component-platform/project'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'
import { withTestTeacherController } from '../helpers/glxWorkFixture'

async function settingsHost(authoredNavigation = true) {
  const project = createBlankCourseProjectV10('模板中的作品')
  if (authoredNavigation) {
    withTestTeacherController(project)
    const controller = project.instances[project.global.overlay[0]]
    controller.data = { ...(controller.data as JsonObject), title: '探索章节', presentation: 'side', defaultCollapsed: false }
  }
  const host = await createV10StoreHost(project)
  const gateway = new DocumentToolGateway(host.registry, [host.driver], () => crypto.randomUUID(), {
    componentContent: {
      async source() { throw new Error('Settings do not read external content') },
      async apply(input) {
        input.assertActive()
        return new ContentApplyService({
          session: {
            project: () => input.baseline.model.project,
            resources: () => input.baseline.model.resources,
            dispatch: command => host.first.execute({ documentId: input.baseline.documentId, epoch: input.baseline.epoch,
              baseRevision: input.baseline.revision, operationId: input.operationId, requestDigest: input.requestDigest,
              runId: input.runId, runLeaseId: input.runLeaseId, actor: input.actor, mutation: { type: 'command', command } }),
          },
          compilation: { async compile() { throw new Error('Settings do not compile content') } },
          async measure() { throw new Error('Settings do not measure content') },
        }).apply(input.request)
      },
    },
  })
  await gateway.beginRun({ runId: 'navigation-intent', actor: 'agent',
    documents: [{ documentId: host.first.documentId, writable: [{ kind: 'document' }] }] })
  return { ...host, gateway,
    call: (name: string, input: Record<string, unknown>) => gateway.execute('navigation-intent', crypto.randomUUID(), { name, input }),
    target: () => gateway.issueTarget('navigation-intent', host.first.documentId, { kind: 'document' }),
    async close() { await gateway.stop('navigation-intent'); host.bridge.dispose() },
  }
}

it.each(['course.configure', 'project.apply'] as const)('%s carries explicit host intent through real author transactions, History, save and Published while retaining template navigation', async entry => {
  const host = await settingsHost()
  try {
    const before = structuredClone(host.model().project), undoDepth = host.first.read().undoDepth
    const playback = { hostNavigation: 'intentionally-hidden' as const }
    if (entry === 'course.configure') {
      await host.gateway.loadToolFamilies('navigation-intent', ['layout'], [])
      const tool = (await host.gateway.describeRun('navigation-intent')).find(tool => tool.name === entry)
      expect(tool).toBeDefined()
      expect(JSON.stringify(tool!.schema)).toContain('"hostNavigation"')
      expect(JSON.stringify(tool!.schema)).toContain('"intentionally-hidden"')
      expect(await host.call(entry, { target: await host.target(), settings: { playback } }))
        .toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    } else {
      expect(await host.call('project.read', { path: 'project.json' })).toMatchObject({ kind: 'read' })
      expect(await host.call(entry, { path: 'project.json', content: JSON.stringify({ playback }) }))
        .toMatchObject({ kind: 'read', data: { commit: 'committed' } })
    }
    expect(host.model().project.playback).toEqual({ ...before.playback, ...playback })
    expect(host.model().project.instances).toEqual(before.instances)
    expect(host.model().project.definitions).toEqual(before.definitions)
    expect(host.model().project.global).toEqual(before.global)
    expect(host.first.read().undoDepth).toBe(undoDepth + 1)
    await host.bridge.undo()
    expect(host.model().project.playback).toEqual(before.playback)
    await host.bridge.redo()
    expect(host.model().project.playback).toEqual({ ...before.playback, ...playback })

    await host.api.save(host.first.documentId, 'navigation-intent.glx')
    const reopened = await host.driver.load(host.disk.get('navigation-intent.glx')!)
    if (reopened.kind !== 'course-v10') throw new Error('Expected course after save')
    expect(reopened.project.playback).toEqual({ ...before.playback, ...playback })
    expect(reopened.project.instances).toEqual(before.instances)
    const published = await buildPublishedCourseV3({ project: reopened.project, assetBytes: {} })
    expect(published.payload.playback).toEqual(reopened.project.playback)
    expect(published.payload.global).toEqual(before.global)
    for (const id of before.global.overlay) expect(published.payload.instances[id].data).toEqual(before.instances[id].data)

    expect(await host.call('course.configure', { target: await host.target(), settings: { playback: { hostNavigation: 'auto' } } }))
      .toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    expect(host.model().project.playback).toEqual({ ...before.playback, hostNavigation: 'auto' })
    expect(host.model().project.instances).toEqual(before.instances)
  } finally { await host.close() }
})

it('accepts a work without authored controls and rejects an invalid host policy without a write', async () => {
  const host = await settingsHost(false)
  try {
    const before = structuredClone(host.model().project)
    const settings = { playback: { hostNavigation: 'intentionally-hidden', keyboardNavigation: false,
      presenter: { ...before.playback!.presenter, enabled: false } } }
    expect(await host.call('course.configure', { target: await host.target(), settings }))
      .toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    expect(host.model().project.playback).toEqual({ ...before.playback, ...settings.playback })
    expect(host.model().project.instances).toEqual(before.instances)
    expect(host.model().project.global).toEqual(before.global)
    const revision = host.first.read().revision, undoDepth = host.first.read().undoDepth
    expect(await host.call('course.configure', { target: await host.target(), settings: { playback: { hostNavigation: 'none' } } }))
      .toMatchObject({ kind: 'error' })
    expect(host.first.read().revision).toBe(revision)
    expect(host.first.read().undoDepth).toBe(undoDepth)
    expect(host.model().project.playback).toEqual({ ...before.playback, ...settings.playback })
  } finally { await host.close() }
})
