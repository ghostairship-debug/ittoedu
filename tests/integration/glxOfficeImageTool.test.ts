// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { embeddedOfficeSource, planOfficeInsertion, type OfficeRenderer } from '../../src/core/course/embeddedOffice'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'

it('uses a run image in a GLX Word edit and returns its metadata without sending the image back as text', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'office-image-tool-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const host = new DocumentHostService(join(root, 'recovery'))
  // Only the renderer is replaced. The actual gateway, image decoder, OOXML
  // writer and session handle the same command as the desktop app.
  const render: OfficeRenderer = async ({ inspection }) => {
    if (inspection.format !== 'docx') throw new Error('expected DOCX')
    return '<p>' + inspection.paragraphs.flatMap(p => p.images ?? []).map(i => i.alt).join('') + '</p>'
  }
  host.setOfficeRenderer(render)
  const project = createBlankCourseProjectV10()
  const blank = { kind: 'course-v10' as const, project, resources: { assets: {}, components: {} } }
  const word = await projectEmbeddedOffice({ id: 'notice', format: 'docx' })
  const { instanceId, edits } = await planOfficeInsertion(blank, project.rootIds[0], { name: '通知.docx' }, word, render)
  const model = new CourseV10Driver().apply(blank, captureComponentOperation(project, edits))
  if (model.kind !== 'course-v10') throw new Error('expected GLX')
  const initial = await host.internalAPI.create(model, '通知.glx')
  const { documentId } = initial, runId = 'notice'
  const path = model.project.assets[embeddedOfficeSource(model, instanceId).id].path
  await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }],
    fileAccess: { permission: 'workspace', workspaceRoot: root } })
  try {
    const read = (id: string) => host.tools.execute(runId, id, { name: 'project.read', input: { path } })
    const insert = (id: string, source: string) => host.tools.execute(runId, id, { name: 'project.apply', input: {
      path, content: JSON.stringify({ edits: [{ type: 'insertImage', source, after: 0, width: 20, alt: '站点图' }] }),
    } })
    expect(await read('before')).toMatchObject({ kind: 'read' })
    expect(await insert('unknown', 'not-a-run-image')).toMatchObject({ kind: 'error' })
    expect((await host.internalAPI.read(documentId)).revision).toBe(initial.revision)
    const bytes = await readFile('tests/fixtures/g20M17/local-media.png')
    const source = await host.tools.provideImage(runId, documentId, { filename: 'station.png', mimeType: 'image/png', bytes })
    expect(await insert('authorized', source)).toMatchObject({ kind: 'read', data: { commit: 'committed' } })
    const updated = await host.internalAPI.read(documentId)
    if (updated.model.kind !== 'course-v10') throw new Error('expected GLX')
    expect(updated.undoDepth).toBe(initial.undoDepth + 1)
    const content = inspectOfficeContent(embeddedOfficeSource(updated.model, instanceId).bytes, 'docx')
    if (content.format !== 'docx') throw new Error('expected DOCX')
    expect(content.paragraphs.flatMap(p => p.images ?? [])).toMatchObject([{ width: 20, height: 20, alt: '站点图' }])
    const result = await read('after')
    expect(result.kind).toBe('read')
    expect(JSON.stringify(result)).toContain('站点图')
    expect(JSON.stringify(result)).not.toContain('data:image')
  } finally { await host.tools.stop(runId) }
}, 30_000)
