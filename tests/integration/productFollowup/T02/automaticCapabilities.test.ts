// @vitest-environment node
import { closeTestDocuments } from '../../../helpers/closeTestDocuments'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { DocumentHostService } from '../../../../src/main/workbench/DocumentHostService'
import { createGlxModel } from '../../../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { BundledSkillService } from '../../../../src/main/workbench/skills/BundledSkillService'

it('exposes project.edit without tools.load only for the whole project and respects a frozen block grant', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'followup-t02-'))
  const host = new DocumentHostService(path.join(directory, 'recovery'))
  try {
    const block = { id: 'title', pageId: 'start', shared: true, path: 'title.html', frame: { x: 30, y: 40, w: 250, h: 90, z: 2 } }
    const initial = await host.createGlx(createGlxModel({ title: '自动能力', files: {
      'title.html': Buffer.from('<h1>教师原稿</h1>'),
      '.guoling/canvas.json': Buffer.from(JSON.stringify({ blocks: [block], cameras: [], states: [] })),
    } }))
    const { documentId } = initial
    const resize = (operationId: string, expectedRevision: number, w: number) => ({ name: 'project.edit',
      input: { operationId, expectedRevision, operations: [{ op: 'block.resize', blockId: block.id, w, h: 90 }] } })
    await host.tools.beginRun({ runId: 'whole', actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
    expect((await host.tools.describeRun('whole')).map(tool => tool.name)).toContain('project.edit')
    expect(await host.tools.execute('whole', 'property', resize('property', initial.revision, 320)))
      .toMatchObject({ kind: 'read', data: { status: 'applied' } })
    const current = await host.internalAPI.read(documentId)
    const project = modelToProjectData(current.model)
    expect(current.undoDepth).toBe(1)
    expect(project.canvas.blocks).toEqual([{ ...block, frame: { ...block.frame, w: 320 } }])
    expect(project.files[block.path]).toBe('<h1>教师原稿</h1>')
    const target = { kind: 'course-instance' as const, surfaceId: block.pageId, instanceId: block.id }
    await host.tools.beginRun({ runId: 'block', actor: 'agent', documents: [{ documentId, writable: [target] }] })
    expect((await host.tools.describeRun('block')).map(tool => tool.name)).not.toContain('project.edit')
    expect(await host.tools.execute('block', 'cannot-widen', resize('cannot-widen', current.revision, 999)))
      .toMatchObject({ kind: 'error', code: 'service-unavailable' })
    expect(await host.internalAPI.read(documentId)).toEqual(current)
  } finally {
    await host.tools.stop('whole')
    await host.tools.stop('block')
    await closeTestDocuments(host)
    await fs.rm(directory, { recursive: true, force: true })
  }
})

it('reading a Chinese teaching method keeps ordinary read inspect and original read-only authority', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'followup-t02-method-'))
  const host = new DocumentHostService(path.join(directory, 'recovery'))
  try {
    const initial = await host.internalAPI.create({ kind: 'markdown', source: '教师原稿', resources: { assets: {}, components: {} } }, 'notes.md')
    host.tools.configureHostServices({ skills: new BundledSkillService({ manifest: { skills: [{ name: 'orchestrate-courseware', description: '教学创作方法',
      path: 'skills/orchestrate-courseware/SKILL.md', references: [], version: 'one' }] }, files: { 'skills/orchestrate-courseware/SKILL.md': '先确定教学主线，然后组织内容。' } }) })
    await host.tools.beginRun({ runId: 'method', actor: 'agent', documents: [{ documentId: initial.documentId, writable: [] }],
      fileAccess: { permission: 'read-only', workspaceRoot: directory } })
    const handle = await host.tools.issueTarget('method', initial.documentId, { kind: 'document' })
    const before = (await host.tools.describeRun('method')).map(tool => tool.name)
    expect(before).toEqual(expect.arrayContaining(['read', 'inspect']))
    host.tools.setInitialToolProfile('method', 'general', { capabilityProfile: 'general', skills: ['orchestrate-courseware'] })
    expect(await host.tools.prepareTaskSkills('method')).toMatchObject([{ skill: 'orchestrate-courseware',
      result: { kind: 'read', data: { content: '先确定教学主线，然后组织内容。' } } }])
    expect(host.tools.runFileAccess('method')?.permission).toBe('read-only')
    const after = (await host.tools.describeRun('method')).map(tool => tool.name)
    expect(after).toEqual(expect.arrayContaining(['read', 'inspect']))
    expect(await host.tools.execute('method', 'read-again', { name: 'read', input: { target: handle } })).toMatchObject({ kind: 'read' })
    expect(await host.tools.execute('method', 'inspect-again', { name: 'inspect', input: { target: handle } })).toMatchObject({ kind: 'read' })
    expect(await host.tools.execute('method', 'cannot-write', { name: 'text.replace', input: { target: handle, content: '不应写入' } })).toMatchObject({ kind: 'error' })
    expect(await host.internalAPI.read(initial.documentId)).toMatchObject({ revision: 0, model: { source: '教师原稿' } })
  } finally {
    await host.tools.stop('method')
    await closeTestDocuments(host)
    await fs.rm(directory, { recursive: true, force: true })
  }
})
