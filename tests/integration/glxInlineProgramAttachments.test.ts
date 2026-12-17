// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import { collectPageFiles } from '../../src/main/workbench/execution/directHtml'
import { createXlsx } from '../../src/main/workbench/office/xlsxContent'

it('uses the selected Excel attachment and never a namesake or another task’s workbook', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inline-workbook-'))
  const host = new DocumentHostService(join(root, 'session'))
  try {
    const materials = new AttachmentService({ directory: join(root, 'materials') })
    const books = await Promise.all([4, 12].map(async value => materials.receiveBytes({ name: '余位.xlsx', source: { kind: 'paste' },
      bytes: await createXlsx({ operation: 'create', format: 'xlsx', sheets: [{ name: '活动', rows: [[value]] }] }) })))
    const initial = await host.internalAPI.create({ kind: 'course-v10', project: createBlankCourseProjectV10(),
      resources: { assets: {}, components: {} } }, '活动.glx')
    const reads: string[] = []
    await host.tools.beginRun({ runId: 'book', actor: 'agent', documents: [{ documentId: initial.documentId, writable: [{ kind: 'document' }] }],
      materialIds: [books[0].id], fileAccess: { permission: 'workspace', workspaceRoot: root } }, undefined,
    async id => { reads.push(id); return materials.readOriginal(id) })
    const apply = (attachmentId: string) => host.tools.execute('book', attachmentId, { name: 'project.apply', input: {
      path: 'entry.html', intent: 'program.set', content: '<script>document.title=workbook.sheet("活动").cell("A1")</script>',
      workbook: { attachmentId, sheet: '活动', read: ['A1'] },
    } })
    expect(await apply(books[1].id)).toMatchObject({ kind: 'error', code: 'not-authorized' })
    expect((await host.internalAPI.read(initial.documentId)).revision).toBe(initial.revision)
    expect(await apply(books[0].id)).toMatchObject({ kind: 'read', data: { commit: 'committed' } })
    const after = await host.internalAPI.read(initial.documentId)
    if (after.model.kind !== 'course-v10') throw new Error('Expected GLX')
    expect(after.undoDepth).toBe(1)
    expect(reads).toEqual([books[0].id])
    const { project } = after.model
    const link = project.instances[project.rootIds[0]].authoring!.workbookProgram!
    expect(JSON.parse(link.values).cells.A1).toBe(4)
  } finally {
    await host.tools.stop('book')
    await rm(root, { recursive: true, force: true })
  }
})

it('admits only referenced, unambiguous attachments to an inline GLX program and saves them with the source', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inline-program-'))
  const host = new DocumentHostService(join(root, 'session'))
  try {
    const materials = new AttachmentService({ directory: join(root, 'materials') })
    const attach = async (name: string, background: string, width: number) => {
      const bytes = await sharp({ create: { width, height: 9, channels: 4, background } }).png().toBuffer()
      const photo = await materials.receiveBytes({ name, bytes, source: { kind: 'paste' } })
      return { attachmentId: photo.id, representationId: 'original-image', delivery: 'inline' as const, role: 'reference' as const }
    }
    const attachments = await Promise.all([attach('lake.png', '#926642', 18), attach('unused.png', 'orange', 30),
      attach('ambiguous.png', 'red', 21), attach('ambiguous.png', 'blue', 24)])
    const initial = await host.internalAPI.create({ kind: 'course-v10', project: createBlankCourseProjectV10('湖上'),
      resources: { assets: {}, components: {} } }, 'scene.glx')
    await host.tools.beginRun({ runId: 'scene', actor: 'agent', documents: [{ documentId: initial.documentId, writable: [{ kind: 'document' }] }],
      materialIds: attachments.map(a => a.attachmentId), fileAccess: { permission: 'workspace', workspaceRoot: root } },
    async html => new Map(Object.entries((await collectPageFiles(html, attachments, materials, true)).resources.assets)))
    const result = await host.tools.execute('scene', 'apply', { name: 'project.apply', input: {
      path: 'entry.html', intent: 'program.set', content: '<img src="./lake.png"><img src="ambiguous.png"><img src="missing.png"><button onclick="this.hidden=true">探索</button>',
    } })
    expect(result).toMatchObject({ kind: 'read', data: { commit: 'committed', diagnostics: expect.arrayContaining([
      expect.objectContaining({ reference: 'missing.png' }), expect.objectContaining({ reference: 'ambiguous.png' }),
    ]) } })
    const saved = join(root, 'scene.glx')
    await host.internalAPI.save(initial.documentId, saved)
    const { model } = await new DocumentHostService(join(root, 'cold')).internalAPI.open(saved)
    if (model.kind !== 'course-v10') throw new Error('Expected GLX')
    const entry = model.project.instances[model.project.entry!.rootInstanceId]!
    expect(entry.data).toMatchObject({ html: expect.stringContaining('this.hidden=true') })
    const assets = Object.values(model.project.assets)
    expect(assets).toMatchObject([{ mimeType: 'image/png', width: 18, height: 9 }])
    expect(model.resources.assets[assets[0]!.id]!.byteLength).toBeGreaterThan(0)
  } finally {
    await host.tools.stop('scene')
    await rm(root, { recursive: true, force: true })
  }
})
