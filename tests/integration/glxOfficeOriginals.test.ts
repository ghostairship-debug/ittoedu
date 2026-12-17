// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'

it('embeds Word and PPT files from the workspace and reuses a specific view through project tools', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'glx-projections-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const host = new DocumentHostService(join(root, 'recovery'))
  // Renderer geometry is covered by desktop acceptance. Keep real source,
  // scope, command and history handling while inspecting the requested views.
  host.setOfficeRenderer(async ({ inspection }, view) => {
    if (inspection.format === 'docx' && view.format === 'docx')
      return '<p>' + inspection.paragraphs.slice((view.start ?? 1) - 1, view.end).map(p => p.text).join('|') + '</p>'
    if (inspection.format === 'pptx' && view.format === 'pptx')
      return '<p>' + inspection.slides.find(s => s.part === view.slidePart)!.shapes.map(s => s.text).join('|') + '</p>'
    throw Error('unexpected view')
  })
  const [word, deck] = await Promise.all([
    applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
      { type: 'paragraph', text: '报名须知' }, { type: 'paragraph', text: '周四截止' }] }),
    applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [{ title: '报名' }, { title: '行程安排' }] }),
  ])
  await Promise.all([writeFile(join(root, '通知.docx'), word.bytes), writeFile(join(root, '说明.pptx'), deck.bytes)])
  const project = createBlankCourseProjectV10()
  const initial = await host.internalAPI.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, '报名.glx')
  const runId = 'glx-hosted'
  await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId: initial.documentId, writable: [{ kind: 'document' }] }],
    fileAccess: { permission: 'workspace', workspaceRoot: root } })
  onTestFinished(() => host.tools.stop(runId))
  let seq = 0
  async function call(name: string, input: Record<string, unknown>) {
    const result = await host.tools.execute(runId, 'call-' + ++seq, { name, input })
    if (result.kind !== 'read') throw Error(JSON.stringify(result))
    const data = result.data as { files: { type: string; path: string }[]; office: string; content: string; commit?: string }
    if (name === 'project.apply') expect(data.commit, JSON.stringify(data)).toBe('committed')
    return data
  }
  const path = (await call('project.list', {})).files.find(f => f.type === 'structure' && f.path.startsWith('pages/'))!.path
  const insert = (from: string, view?: object) => call('project.apply', { path, intent: 'insert', from,
    ...(view && { content: JSON.stringify(view) }) })
  const doc = await insert('通知.docx')
  expect(doc.office).toMatch(/\.docx$/)
  expect(JSON.parse((await call('project.read', { path: doc.office })).content).paragraphs[1].text).toBe('周四截止')
  expect((await insert(doc.office, { start: 1, end: 1 })).office).toBe(doc.office)
  const slide = await insert('说明.pptx', { slide: 1 })
  expect(slide.office).toMatch(/\.pptx$/)
  await call('project.apply', { path: doc.office, content: JSON.stringify({ edits: [
    { type: 'replaceText', oldText: '周四截止', text: '周五截止' },
  ] }) })
  const latest = await host.internalAPI.read(initial.documentId)
  if (latest.model.kind !== 'course-v10') throw new Error('expected GLX')
  const model = latest.model
  expect(Object.values(model.project.assets).filter(asset => asset.officeVersion)).toHaveLength(2)
  const views = Object.values(model.project.instances).filter(instance => instance.authoring?.officeView)
  expect(views.map(item => (item.data as { html: string }).html)).toEqual(
    expect.arrayContaining(['<p>报名须知|周五截止</p>', '<p>周五截止</p>', expect.stringContaining('行程安排')]))
  expect(latest.undoDepth).toBe(initial.undoDepth + 4)
}, 40_000)
