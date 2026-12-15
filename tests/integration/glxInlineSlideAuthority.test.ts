// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'

it('binds inline slide assembly to the authorized blank version through attachment resolution', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inline-slide-authority-'))
  const host = new DocumentHostService(join(root, 'session')), runId = 'slides'
  try {
    const project = createBlankCourseProjectV10('新建讲演')
    const { documentId, epoch, revision } = await host.internalAPI.create({ kind: 'course-v10', project,
      resources: { assets: {}, components: {} } }, 'slides.glx')
    const expected = { documentId, epoch, revision }
    await host.tools.beginRun({ runId, actor: 'agent', documents: [], fileAccess: { permission: 'workspace', workspaceRoot: root } },
      async () => {
        await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: 'rename', actor: 'human',
          mutation: { type: 'command', command: captureComponentOperation(project, [{ type: 'project.title.set', title: '人工改名' }]) } })
        return new Map()
      })
    const opened = await host.tools.completeOpenedDocument(runId, { documentId, writable: true }, { includeCourseSurfaces: true })
    const input = { project: opened.target, path: 'pages', intent: 'surface.add', firstPage: opened.course!.surfaces[0]!.path,
      pages: [{ kind: 'slide', content: '<img src="lake.png"><button onclick="this.hidden=true">湖上</button>' },
        { kind: 'slide', content: '<h1>岸边</h1>' }] }
    const call = { name: 'project.apply', input }
    const readOnly = await host.tools.issueTarget(runId, documentId, { kind: 'document' }, { readOnly: true })
    expect(await host.tools.execute(runId, 'read-only', { ...call, input: { ...input, project: readOnly } }, expected))
      .toMatchObject({ kind: 'error', code: 'not-authorized' })
    expect(await host.tools.execute(runId, 'other', { ...call, input: { intent: 'surface.remove', path: input.firstPage } }, expected))
      .toMatchObject({ kind: 'error', code: 'invalid-save-expectation' })
    host.tools.captureHostOperation(runId, host.tools.operationIdentity(runId, 'apply'), call, expected)
    expect(await host.tools.lookup(runId, 'apply', call, { ...expected, revision: revision + 1 }))
      .toMatchObject({ kind: 'error', code: 'operation-payload-mismatch' })
    expect(await host.tools.execute(runId, 'apply', call, expected)).toMatchObject({ kind: 'error', code: 'stale-revision' })
    expect(await host.internalAPI.read(documentId)).toMatchObject({ revision: revision + 1, undoDepth: 1,
      model: { project: { title: '人工改名', rootIds: project.rootIds } } })
  } finally {
    await host.tools.stop(runId)
    await rm(root, { recursive: true, force: true })
  }
})
