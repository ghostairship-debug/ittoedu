// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { executeGlxOffice } from '../../../src/main/workbench/glx/GlxOffice'
import { applyOfficeContent, inspectOfficeContent } from '../../../src/main/workbench/office/OfficeContentService'
import { executionFileContextSchema } from '../../../src/shared/workbench/fileContext'
import { glxOfficeSession, roster } from '../../helpers/glxOfficeSession'

it('uses a GLX Office card on the unsaved deck, confines a locked edit and undoes only adjacent edits from this run', async () => {
  const path = '材料/现场.pptx'
  const original = await applyOfficeContent(undefined, { operation: 'create', format: 'pptx',
    slides: [{ title: '活动', labels: [{ x: 100, y: 210, w: 360, h: 80, text: '凭票' }] }] })
  const h = await glxOfficeSession({ [path]: original.bytes })
  const read = () => {
    const deck = inspectOfficeContent(h.bytes(path), 'pptx')
    if (deck.format !== 'pptx') throw new Error('缺少演示文稿')
    return deck.slides[0]
  }
  const title = read().shapes.find(shape => shape.text === '活动')!.shapeId
  const label = read().shapes.find(shape => shape.text === '凭票')!.shapeId
  const human = (text: string) => h.edit(path, [{ slide: 0, shapeId: title, text }])
  await human('未存标题')
  const runId = randomUUID(), { documentId, epoch } = h
  const card = executionFileContextSchema.parse({ openFiles: [], references: [], officeCard: {
    ...(await h.read(path)).binding, path: 'project:' + path, project: { documentId, epoch, revision: h.session.revision },
    restrictToSelection: true, selection: { format: 'pptx', page: 0, part: read().part, shapeIds: [label] },
  } }).officeCard!
  const tools = h.host.tools
  await tools.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }],
    projectOfficeCard: card, fileAccess: { permission: 'workspace', workspaceRoot: h.root } })
  const inspect = () => tools.execute(runId, randomUUID(), { name: 'office.inspect', input: { path: card.path } })
  const change = (shapeId: string, text: string) => tools.execute(runId, randomUUID(), {
    name: 'office.edit', input: { path: card.path, content: { format: 'pptx', edits: [{ slide: 0, shapeId, text }] } },
  })
  try {
    expect(await inspect()).toMatchObject({ kind: 'read', data: { inspection: { slides: [{ shapes:
      expect.arrayContaining([expect.objectContaining({ text: '未存标题' })]) }] } } })
    expect(await change(title, '越界')).toMatchObject({ kind: 'error' })
    expect(await change(label, '凭票入场')).toMatchObject({ kind: 'read', data: { applied: true } })
    expect(await change(label, '请凭票入场')).toMatchObject({ kind: 'read', data: { applied: true } })
    expect(h.owner.read()).toMatchObject({ dirty: true, undoDepth: 2 })
    await human('手改保留')
    await inspect()
    expect(await change(label, '覆盖')).toMatchObject({ kind: 'error' })
    await h.history('undo')
    expect(read().shapes.map(shape => shape.text)).toEqual(expect.arrayContaining(['未存标题', '请凭票入场']))
    await h.history('undo')
    expect(read().shapes.map(shape => shape.text)).toEqual(expect.arrayContaining(['未存标题', '凭票']))
  } finally { await tools.stop(runId) }
  const stale = randomUUID()
  await tools.beginRun({ runId: stale, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }],
    projectOfficeCard: { ...card, restrictToSelection: false }, fileAccess: { permission: 'workspace', workspaceRoot: h.root } })
  try {
    await human('另一次人改')
    await tools.execute(stale, randomUUID(), { name: 'office.inspect', input: { path: card.path } })
    expect(await tools.execute(stale, randomUUID(), { name: 'office.edit', input: { path: card.path,
      content: { format: 'pptx', edits: [{ slide: 0, shapeId: title, text: '覆盖' }] } } })).toMatchObject({ kind: 'error' })
    expect(read().shapes.map(shape => shape.text)).toContain('另一次人改')
  } finally { await tools.stop(stale) }
}, 25000)

it('splits a shared workbook and the chosen placement in the same undo step as its first edit', async () => {
  const path = '原件/登记.xlsx'
  const h = await glxOfficeSession({ [path]: await roster() })
  const project = h.snapshot(), pageId = project.deck.pages[0].id
  project.canvas.blocks.push(...['a', 'b'].map((id, z) => ({ id, path, pageId, shared: true,
    frame: { x: z * 120, y: 20, w: 100, h: 50, z } })))
  await h.session.commit(project, h.session.revision)
  const version = (await h.read(path)).binding.fileVersion, depth = h.owner.read().undoDepth
  const edit = (sheet: string) => executeGlxOffice(h.session, 'office.edit', {
    path, separateBlockId: 'a', expectedVersion: version, content: { format: 'xlsx', edits: [{ sheet, cell: 'B2', value: 60 }] },
  }, { nativeEditor: true, expectedRevision: h.session.revision })
  await expect(edit('没有这张表')).rejects.toThrow()
  expect(h.snapshot().canvas.blocks.map(block => block.path)).toEqual([path, path])
  const { data } = await edit('原表')
  expect(data.path).not.toBe(path)
  expect(h.owner.read().undoDepth).toBe(depth + 1)
  expect(h.snapshot().canvas.blocks.map(block => block.path)).toEqual([data.path, path])
  const number = async (file: string) => {
    const { inspection } = await h.read(file)
    return inspection?.format === 'xlsx' && inspection.sheets[1].cells.find(cell => cell.cell === 'B2')?.value
  }
  expect(await number(data.path)).toBe(60)
  expect(await number(path)).toBe(42)
  const before = await h.history('undo')
  expect(before.canvas.blocks.map(block => block.path)).toEqual([path, path])
  expect(before.files[data.path]).toBeUndefined()
  const { documentId, epoch } = h, runId = randomUUID(), tools = h.host.tools
  const card = executionFileContextSchema.parse({ openFiles: [], references: [], officeCard: {
    ...(await h.read(path)).binding, path: 'project:' + path, project: { documentId, epoch, revision: h.session.revision },
    separateBlockId: 'b', restrictToSelection: true, selection: { format: 'xlsx', sheet: '原表', range: 'B2' },
  } }).officeCard!
  await tools.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }],
    projectOfficeCard: card, fileAccess: { permission: 'workspace', workspaceRoot: h.root } })
  try {
    await tools.execute(runId, randomUUID(), { name: 'office.inspect', input: { path: card.path } })
    expect(h.snapshot().canvas.blocks.map(block => block.path)).toEqual([path, path])
    for (const value of [61, 62]) {
      expect(await tools.execute(runId, randomUUID(), { name: 'office.edit', input: { path: card.path,
        content: { format: 'xlsx', edits: [{ sheet: '原表', cell: 'B2', value }] } } })).toMatchObject({ kind: 'read', data: { applied: true } })
    }
    const [a, b] = h.snapshot().canvas.blocks
    expect(await number(a.path)).toBe(42)
    expect(await number(b.path)).toBe(62)
    expect(h.owner.read().undoDepth).toBe(depth + 1)
    expect((await h.history('undo')).canvas.blocks.map(block => block.path)).toEqual([path, path])
  } finally { await tools.stop(runId) }
}, 20000)
