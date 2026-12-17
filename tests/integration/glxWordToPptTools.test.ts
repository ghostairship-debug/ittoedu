// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'

it('uses the observed Word source in a PPT selection and updates Excel → Word → PPT in one history entry', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'glx-word-ppt-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const [book, word, deck] = await Promise.all([
    applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: '报名', rows: [[23, 42]] }] }),
    applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
      { type: 'paragraph', heading: 'title', text: '春游通知' }, { type: 'paragraph', text: '周五出发' },
      { type: 'paragraph', text: '报名人数待定。' },
    ] }),
    applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [
      { title: '封面' }, { title: '提醒（待填）' }, { title: '结束' },
    ] }),
  ])
  const pkg = new OfficePackage(word.bytes), part = pkg.main()
  descendants(pkg.xml(part), NS.word, 'p')[1].setAttributeNS('http://schemas.microsoft.com/office/word/2010/wordml', 'w14:paraId', '0011ABCD')
  pkg.write(part)
  await Promise.all([writeFile(join(root, '报名.xlsx'), book.bytes), writeFile(join(root, '通知.docx'), pkg.save()),
    writeFile(join(root, '投影.pptx'), deck.bytes)])
  const host = new DocumentHostService(join(root, 'recovery'))
  host.setOfficeRenderer(async ({ inspection }, view) => {
    if (inspection.format === 'docx') return '<p>' + inspection.paragraphs.map(p => p.text).join('|') + '</p>'
    if (inspection.format !== 'pptx' || view.format !== 'pptx') throw Error('unexpected view')
    return '<p>' + inspection.slides.find(s => s.part === view.slidePart)!.shapes.map(s => s.text).join('|') + '</p>'
  })
  const initial = await host.internalAPI.create({ kind: 'course-v10', project: createBlankCourseProjectV10(),
    resources: { assets: {}, components: {} } }, '春游.glx')
  const run = 'word-ppt', documentId = initial.documentId
  await host.tools.beginRun({ runId: run, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }],
    fileAccess: { permission: 'workspace', workspaceRoot: root } })
  onTestFinished(() => host.tools.stop(run))
  let step = 0
  async function call(name: string, input: Record<string, unknown>) {
    const result = await host.tools.execute(run, 'call-' + ++step, { name, input })
    if (result.kind !== 'read') throw Error(JSON.stringify(result))
    const data = result.data as { files: { path: string; type: string }[]; office: string; workbook: string; content: string; commit?: string }
    if (name === 'project.apply') expect(data.commit, JSON.stringify(data)).toBe('committed')
    return data
  }
  const page = (await call('project.list', {})).files.find(f => f.type === 'structure' && f.path.startsWith('pages/'))!.path
  const insert = (from: string, view = {}) => call('project.apply', { path: page, intent: 'insert', from, content: JSON.stringify(view) })
  const { workbook } = await insert('报名.xlsx', { sheet: '报名', range: 'A1' })
  const { office: doc } = await insert('通知.docx')
  const { office: ppt } = await insert('投影.pptx', { slide: 1 })
  const read = async (path: string) => JSON.parse((await call('project.read', { path })).content)
  const apply = (path: string, content: object) => call('project.apply', { path, content: JSON.stringify(content) })
  const { paragraphId } = (await read(doc)).positions.find((p: { paragraph: number }) => p.paragraph === 2)
  await apply(doc, { field: { type: 'bind', paragraphId, start: 4, text: '待定', workbook, sheet: '报名', cell: 'A1' } })
  const source = await read(doc)
  expect(source.paragraphs[0].targets).toContainEqual({ kind: 'title' })
  const [paragraph] = source.paragraphs[1].targets
  expect(paragraph).toEqual({ kind: 'paragraph', paraId: '0011ABCD' })
  const field = source.paragraphs[2].targets.find((item: { kind: string }) => item.kind === 'field')
  expect(field).toEqual({ kind: 'field', id: source.fields[0].id })
  const position = (await read(ppt)).positions.find((p: { slide: number }) => p.slide === 1)
  await apply(ppt, { field: { type: 'bindWord', paragraphId: position.paragraphId, start: 3, text: '待填', word: doc, target: paragraph } })
  const [bound] = (await read(ppt)).fields
  expect(bound).toMatchObject({ word: doc, value: '周五出发', target: paragraph })
  expect((await read(doc)).usedBy).toEqual([{ document: ppt, field: bound.id, target: paragraph }])
  await apply(doc, { edits: [{ type: 'paragraph', index: 1, text: '周六出发' }] })
  expect((await read(ppt)).fields[0].value).toBe('周六出发')
  await read(doc)
  await apply(ppt, { field: { type: 'relinkWord', id: bound.id, word: doc, target: field } })
  expect((await read(ppt)).fields[0]).toMatchObject({ id: bound.id, word: doc, value: '报名人数23。', target: field })
  expect((await read(workbook)).office).toEqual([{ document: doc, field: source.fields[0].id, sheet: '报名', cell: 'A1' }])
  const before = await host.internalAPI.read(documentId)
  await apply(workbook, { edits: [{ sheet: '报名', cell: 'A1', value: 26 }] })
  const after = await host.internalAPI.read(documentId)
  expect(after.undoDepth).toBe(before.undoDepth + 1)
  expect((await read(doc)).paragraphs[2].text).toBe('报名人数26。')
  const titles = async () => (await read(ppt)).slides.map((s: { shapes: { text: string }[] }) => s.shapes.find(shape => shape.text)?.text)
  expect(await titles()).toEqual(['封面', '提醒（报名人数26。）', '结束'])
  expect(await host.internalAPI.dispatch({ documentId, epoch: after.epoch, baseRevision: after.revision,
    actor: 'human', operationId: 'undo-together', mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
  expect((await read(doc)).paragraphs[2].text).toBe('报名人数23。')
  expect(await titles()).toEqual(['封面', '提醒（报名人数23。）', '结束'])
  // A Word source may remain solely as a dependency of a visible PPT.
  const undone = await host.internalAPI.read(documentId)
  if (undone.model.kind !== 'course-v10') throw Error('expected GLX')
  const project = undone.model.project
  const view = Object.values(project.instances).find(instance => instance.authoring?.officeView?.format === 'docx')!
  expect(await host.internalAPI.dispatch({ documentId, epoch: undone.epoch, baseRevision: undone.revision,
    actor: 'human', operationId: 'remove-view', mutation: { type: 'command', command: captureComponentOperation(project,
      [{ type: 'instance.remove', instanceId: view.id }]) } })).toMatchObject({ status: 'applied' })
  expect((await read(doc)).usedBy).toEqual([{ document: ppt, field: bound.id, target: field }])
  await apply(doc, { field: { type: 'relink', id: source.fields[0].id, workbook, sheet: '报名', cell: 'B1' } })
  expect(await titles()).toEqual(['封面', '提醒（报名人数42。）', '结束'])
  await read(doc)
  await apply(ppt, { field: { type: 'relinkWord', id: bound.id, word: doc, target: paragraph } })
  await read(doc)
  await apply(doc, { edits: [{ type: 'paragraph', index: 1, text: '周日出发' }] })
  expect(await titles()).toEqual(['封面', '提醒（周日出发）', '结束'])
  await read(doc)
  await call('project.apply', { path: doc, workspaceLink: { action: 'link', path: '通知.docx', mode: 'manual' } })
  expect(await titles()).toEqual(['封面', '提醒（周五出发）', '结束'])
  await apply(ppt, { field: { type: 'unlink', id: bound.id } })
  expect((await read(doc)).usedBy).toBeUndefined()
  const unused = await host.tools.execute(run, 'unused-word', { name: 'project.apply', input: {
    path: doc, content: JSON.stringify({ edits: [{ type: 'paragraph', index: 1, text: '不应改写' }] }) } })
  expect(unused.kind).toBe('error')
  await call('project.list', {})
  expect((await insert(doc)).office).toBe(doc)
  expect((await read(doc)).paragraphs[1].text).toBe('周五出发')
  expect(await titles()).toEqual(['封面', '提醒（周五出发）', '结束'])
}, 40_000)
