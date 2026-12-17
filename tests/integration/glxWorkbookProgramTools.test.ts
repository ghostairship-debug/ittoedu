// @vitest-environment node
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import ExcelJS from 'exceljs'
import { expect, it } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'
import { InMemoryComponentCompilation } from '../../src/core/components/compilation/InMemoryComponentCompilation'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { projectEntryDirectory } from '../../src/core/projectFiles/componentPlatform'
import { buildPublishedCourseV4 } from '../../src/core/publish/componentPlatform/buildPublishedCourseV3'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { createEsbuildComponentCompiler } from '../../src/main/workbench/contentApply/compilation/esbuildComponentCompiler'
import { currentEmbeddedSources } from '../../src/main/workbench/workspaceEmbeddedReferences'
import { packProgramWithCanvas } from '../../src/renderer/composition/programOriginal'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { projectWorkbookRuntime } from '../../src/shared/workbench/workbookRuntime'

function model(snapshot: DocumentSnapshot) {
  if (snapshot.model.kind !== 'course-v10') throw new Error('Expected GLX')
  return snapshot.model
}

async function inputs() {
  const dir = process.env.GLX_WORKBOOK_TOOL_INPUT
  if (dir) return {
    sheet: await readFile(join(dir, '报名.xlsx')), html: await readFile(join(dir, 'index.html'), 'utf8'),
    tool: await readFile(join(dir, 'spring-trip.py'), 'utf8'),
  }
  const book = new ExcelJS.Workbook(), tab = book.addWorksheet('原表')
  tab.addRows([['班级', '人数', '报名'], ['甲班', 20, 18], ['乙班', 40, 23]])
  tab.getCell('C3').dataValidation = { type: 'whole', operator: 'between', formulae: [0, 40] }
  tab.getCell('F1').value = 0.7
  tab.getCell('I1').value = { formula: 'IF(I4>=$F$1,"成行","暂缓")' }
  tab.getCell('I4').value = { formula: 'SUM(C2:C3)/SUM(B2:B3)' }
  tab.getCell('I4').numFmt = '0.0%'
  return { sheet: new Uint8Array(await book.xlsx.writeBuffer()), html: '<h1>报名</h1><script>document.title=workbook.sheet("原表").cell("F1")</script>', tool: 'print(123)' }
}

async function author(host: DocumentHostService, initial: DocumentSnapshot, root: string) {
  const runId = 'trip'
  await host.tools.beginRun({ runId, actor: 'agent',
    documents: [{ documentId: initial.documentId, writable: [{ kind: 'document' }] }],
    fileAccess: { permission: 'workspace', workspaceRoot: root } })
  let serial = 0
  const log: unknown[] = []
  const tool = async (name: string, input: Record<string, unknown>) => {
    const result = await host.tools.execute(runId, 'call-' + ++serial, { name, input })
    if (result.kind !== 'read') throw new Error(JSON.stringify(result))
    const data = result.data as { files: { path: string; name?: string; note?: string; type: string }[]
      content: string; commit?: string; workbook: string; note?: string; revision?: number; diagnostics?: unknown[] }
    log.push({ name, path: input.path, intent: input.intent, commit: data.commit, revision: data.revision,
      diagnostics: data.diagnostics, workbook: data.workbook })
    if (name === 'project.apply') expect(data.commit, JSON.stringify(data)).toBe('committed')
    return data
  }
  return { tool, log, current: () => host.internalAPI.read(initial.documentId),
    stop: () => host.tools.stop(runId) }
}

it('embeds a workbook directly in a continuous program without placing a table on the reader page', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'glx-program-book-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet('报名')
  sheet.addRows([['计划', '已报', '剩余', '内部备注'], [20, 14, { formula: 'A2-B2', result: -1 }, '私人名单']])
  book.addWorksheet('展厅').addRows([['编号', '净宽'], [1, 106]])
  await book.xlsx.writeFile(join(root, '排期.xlsx'))
  const host = new DocumentHostService(join(root, 'state'))
  const initial = await host.internalAPI.create({ kind: 'course-v10', project: createBlankCourseProjectV10(),
    resources: { assets: {}, components: {} } }, '导览.glx')
  const { tool, current, stop } = await author(host, initial, root)
  onTestFinished(stop)
  const path = 'entry.html'
  const html = '<!doctype html><h1>预约</h1><output></output><script>document.querySelector("output").value=workbook.sheet("报名").cell("C2")</script>'
  await tool('project.apply', { path, intent: 'program.set', content: html })
  await tool('project.read', { path })
  const before = await current()
  const { workbook } = await tool('project.apply', { path, intent: 'insert', from: '排期.xlsx',
    content: JSON.stringify({ sheet: '报名', read: ['C2', '展厅!B2'] }) })
  const after = await current(), id = model(after).project.entry!.rootInstanceId
  expect(after.undoDepth).toBe(before.undoDepth + 1)
  expect(projectEntryDirectory(after.model)?.workbook).toMatchObject({ path: workbook, sheet: '报名', read: ['C2', '展厅!B2'] })
  expect(Object.keys(model(after).project.instances)).toEqual([id])
  const originals = currentEmbeddedSources(model(after))
  expect(originals.find(item => item.format === 'xlsx')).toMatchObject({ name: '排期.xlsx', views: [], readers: [{ id }] })
  const history = async (type: 'undo' | 'redo') => {
    expect(await host.internalAPI.dispatch({ documentId: initial.documentId, epoch: initial.epoch, actor: 'human',
      baseRevision: (await current()).revision, operationId: type, mutation: { type } })).toMatchObject({ status: 'applied' })
  }
  await history('undo')
  expect(currentEmbeddedSources(model(await current())).some(item => item.format === 'xlsx')).toBe(false)
  await history('redo')
  expect((await tool('project.read', { path })).note).toContain(workbook)
  const sheetData = JSON.parse((await tool('project.read', { path: workbook })).content)
  expect(sheetData.programs).toHaveLength(1)
  expect(sheetData.sheets[0].cells).toContainEqual(expect.objectContaining({ cell: 'C2', value: 6, formula: 'A2-B2' }))
  await tool('project.apply', { path: workbook, content: JSON.stringify({ edits: [{ sheet: '报名', cell: 'B2', value: 18 }] }) })
  const saved = join(root, '当前稿.glx')
  await host.internalAPI.save(initial.documentId, saved)
  const cold = model(await new DocumentHostService(join(root, 'cold')).internalAPI.open(saved))
  const entry = cold.project.instances[id]
  expect(JSON.parse(entry.authoring!.workbookProgram!.values)).toEqual({ name: '报名', cells: { C2: 2 }, additional: [{ name: '展厅', cells: { B2: 106 } }] })
  expect(entry.data).toMatchObject({ html })
  const files = unzipSync((await packProgramWithCanvas(cold, id)).bytes)
  expect(Object.keys(files)).toEqual(['index.html'])
  const { payload } = await buildPublishedCourseV4({ project: cold.project, assetBytes: cold.resources.assets },
    { compilation: new InMemoryComponentCompilation(createEsbuildComponentCompiler()) })
  expect(payload.assets).toEqual({})
  for (const output of [strFromU8(files['index.html']), (payload.instances[id].data as { html: string }).html]) {
    const script = /<script[^>]*>(.*?)<\/script>/s.exec(output)![1]
    const reader = runInNewContext(script + ';window.workbook.sheet("报名")', { window: {} })
    expect(reader.cell('C2')).toBe(2)
    expect(runInNewContext(script + ';window.workbook.sheet("展厅").cell("B2")', { window: {} })).toBe(106)
    expect(() => reader.cell('D2')).toThrow('没有开放')
    expect(output).not.toMatch(/私人名单|内部备注|排期\.xlsx|workbooks\//)
  }
}, 30000)

function runEntry(snapshot: DocumentSnapshot) {
  const { project } = model(snapshot)
  const entry = project.instances[project.entry!.rootInstanceId]!
  const { html } = projectWorkbookRuntime(entry).data as { html: string }
  const code = Array.from(html.matchAll(/<script[^>]*>(.*?)<\/script>/gs), match => match[1]).join('\n')
  return runInNewContext(code + ';window', { window: {} })
}

it('creates a program with an explicitly live XLSX in one apply and keeps the link and script on reopen', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'glx-program-live-book-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const book = new ExcelJS.Workbook()
  book.addWorksheet('报名').addRows([['计划', '已报', '剩余'], [20, 14, { formula: 'A2-B2', result: -1 }]])
  await book.xlsx.writeFile(join(root, '排期.xlsx'))
  const host = new DocumentHostService(join(root, 'state'))
  const initial = await host.internalAPI.create({ kind: 'course-v10', project: createBlankCourseProjectV10(),
    resources: { assets: {}, components: {} } }, '报名.glx')
  const { tool, current, stop } = await author(host, initial, root)
  onTestFinished(stop)
  const html = '<h1>余位</h1><script>window.remaining = window.workbook.sheet("报名").cell("C2")</script>'
  await tool('project.apply', { path: 'entry.html', intent: 'program.set', content: html,
    workbook: { from: '排期.xlsx', sheet: '报名', read: ['C2'], live: true } })
  const check = (snapshot: DocumentSnapshot) => {
    const { project } = model(snapshot)
    const entry = project.instances[project.entry!.rootInstanceId]!
    const link = entry.authoring!.workbookProgram!
    expect(project.assets[link.assetId].workspaceLink).toMatchObject({ path: '排期.xlsx', mode: 'live' })
    expect(entry.data).toMatchObject({ html })
    expect(runEntry(snapshot).remaining).toBe(6)
  }
  const after = await current()
  expect(after.undoDepth).toBe(initial.undoDepth + 1)
  check(after)
  const saved = join(root, '报名.glx')
  await host.internalAPI.save(initial.documentId, saved)
  check(await new DocumentHostService(join(root, 'cold')).internalAPI.open(saved))
}, 30_000)

it('appends a second XLSX to one HTML program, edits it by path and keeps both readings after reopening', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'glx-program-two-books-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  for (const [name, width] of [['织片', 48], ['展位', 106], ['巡展', 90]] as const) {
    const book = new ExcelJS.Workbook()
    book.addWorksheet(name).addRows([['名称', '宽度'], [name, width]])
    await book.xlsx.writeFile(join(root, name + '.xlsx'))
  }
  const host = new DocumentHostService(join(root, 'state'))
  const initial = await host.internalAPI.create({ kind: 'course-v10', project: createBlankCourseProjectV10(),
    resources: { assets: {}, components: {} } }, '试摆.glx')
  const { tool, current, stop } = await author(host, initial, root)
  onTestFinished(stop)
  const path = 'entry.html'
  await tool('project.apply', { path, intent: 'program.set',
    content: '<h1>试摆</h1><script>window.widthOf = name => window.workbook.sheet(name).cell("B2")</script>' })
  const connect = async (sheet: string, options?: { append?: boolean; live?: boolean }) => {
    await tool('project.read', { path })
    return (await tool('project.apply', { path, intent: 'insert', from: sheet + '.xlsx',
      content: JSON.stringify({ sheet, read: ['B2'], ...options }) })).workbook
  }
  const reader = (snapshot: DocumentSnapshot): ((sheet: string) => number) => runEntry(snapshot).widthOf
  const inspect = async (workbook: string, sheet: string, width: number) => {
    const data = JSON.parse((await tool('project.read', { path: workbook, refresh: true })).content)
    expect(data.programs).toEqual([expect.objectContaining({ sheet, read: ['B2'] })])
    expect(data.sheets[0].name).toBe(sheet)
    expect(data.sheets[0].cells).toContainEqual(expect.objectContaining({ cell: 'B2', value: width }))
  }
  const cloth = await connect('织片')
  expect(reader(await current())('织片')).toBe(48)
  const hall = await connect('展位', { append: true, live: true })
  expect(hall).not.toBe(cloth)
  const assets = Object.values(model(await current()).project.assets)
  expect(assets.find(asset => asset.path === cloth)!.workspaceLink).toBeUndefined()
  expect(assets.find(asset => asset.path === hall)!.workspaceLink).toMatchObject({ path: '展位.xlsx', mode: 'live' })
  await inspect(cloth, '织片', 48)
  await inspect(hall, '展位', 106)
  expect(['织片', '展位'].map(reader(await current()))).toEqual([48, 106])
  await tool('project.apply', { path: hall, content: JSON.stringify({ edits: [{ sheet: '展位', cell: 'B2', value: 95 }] }) })
  await inspect(cloth, '织片', 48)
  await inspect(hall, '展位', 95)
  expect(['织片', '展位'].map(reader(await current()))).toEqual([48, 95])
  const saved = join(root, '双表.glx')
  await host.internalAPI.save(initial.documentId, saved)
  const cold = await new DocumentHostService(join(root, 'cold')).internalAPI.open(saved)
  expect(['织片', '展位'].map(reader(cold))).toEqual([48, 95])

  // Omitting append keeps the original replacement behavior.
  await connect('巡展')
  const replaced = reader(await current())
  expect(replaced('巡展')).toBe(90)
  expect(() => replaced('织片')).toThrow()
  expect(() => replaced('展位')).toThrow()
}, 30_000)

it('shares visible cells without trial inputs and preserves the program and its readings when disconnected', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'glx-direct-readings-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet('登记')
  sheet.addRows([['班级', '人数', '内部备注'], ['甲班', 23, '暂缺']])
  sheet.getColumn(3).hidden = true
  const entry = '人数.html'
  const html = '<h1>人数</h1><script>document.title = String(window.workbook?.sheet("登记").cell("B2") ?? "待连接")</script>'
  await Promise.all([book.xlsx.writeFile(join(root, '人数.xlsx')), writeFile(join(root, entry), html)])
  const host = new DocumentHostService(join(root, 'cache'))
  const initial = await host.internalAPI.create({ kind: 'course-v10', project: createBlankCourseProjectV10(),
    resources: { assets: {}, components: {} } }, '人数.glx')
  const { tool, current, stop } = await author(host, initial, root)
  onTestFinished(stop)
  const page = (await tool('project.list', {})).files.find(f => f.type === 'structure' && f.path.startsWith('pages/'))!.path
  await tool('project.apply', { path: page, intent: 'insert', content: html })
  const program = (await tool('project.list', {})).files.find(f => f.path.endsWith('.content.html'))!.path
  const readProgram = () => tool('project.read', { path: program })
  await readProgram()
  await tool('project.apply', { path: program, workspaceLink: { action: 'link', path: entry, mode: 'manual' } })
  const authoring = async () => Object.values(model(await current()).project.instances).find(i => i.authoring?.programLink)?.authoring
  const before = await authoring()
  expect(before?.programOriginal?.entry).toBe(entry)
  const { workbook } = await tool('project.apply', { path: page, intent: 'insert', from: '人数.xlsx',
    content: JSON.stringify({ sheet: '登记', range: 'A1:B2' }) })
  const inspect = () => tool('project.read', { path: workbook })
  const apply = (change: object) => tool('project.apply', { path: workbook, content: JSON.stringify(change) })
  const data = await inspect()
  expect(data.note).toContain('"read":["B2"]')
  expect(JSON.parse(data.content).sheets[0].inputs).toEqual([])
  const link = { program, sheet: '登记', read: ['B2'] }
  await expect(apply({ ...link, input: 'B2' })).rejects.toThrow('同时提供 input 和 range')
  await expect(apply({ ...link, range: 'A1:B2' })).rejects.toThrow('同时提供 input 和 range')
  await expect(apply({ ...link, read: [] })).rejects.toThrow()
  await expect(apply({ ...link, read: ['C2'] })).rejects.toThrow('隐藏')
  await apply(link)
  expect(JSON.parse((await inspect()).content).programs).toEqual([link])
  const note = (await readProgram()).note!
  expect(note).toContain('workbook.sheet("登记")')
  expect(note).toContain('B2')
  expect(note).not.toMatch(/undefined|\.trial/)
  const values = async () => JSON.parse((await authoring())!.workbookProgram!.values)
  expect(await values()).toEqual({ name: '登记', cells: { B2: 23 } })
  const set = (value: number) => apply({ edits: [{ sheet: '登记', cell: 'B2', value }] })
  await set(26)
  expect(await values()).toEqual({ name: '登记', cells: { B2: 26 } })
  await apply({ program, unlink: true })
  expect((await readProgram()).note).toContain('快照')
  expect(JSON.parse((await inspect()).content).programs).toEqual([])
  await set(31)
  const frozen = await authoring()
  expect(frozen?.workbookProgram).toBeUndefined()
  expect(JSON.parse(frozen!.workbookSnapshot!)).toEqual({ name: '登记', cells: { B2: 26 } })
  const path = program.replace(/\.content\.html$/, '.authoring.json')
  const records = JSON.parse((await tool('project.read', { path })).content)
  await expect(tool('project.apply', { path, content: JSON.stringify({ ...records, workbookSnapshot: '{}' }) })).rejects.toThrow('读数快照')
  expect((await apply(link)).diagnostics).toContainEqual(expect.objectContaining({ code: 'workbook-snapshot-replaced' }))
  expect(await values()).toEqual({ name: '登记', cells: { B2: 31 } })
  const restored = await authoring()
  expect(restored?.workbookSnapshot).toBeUndefined()
  expect(restored?.programLink).toEqual(before?.programLink)
  expect(restored?.programOriginal).toEqual(before?.programOriginal)
}, 30_000)

it('inserts an editable source, links a free HTML program and retains an undoable workbook plus project script through the Gateway', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'glx-agent-workbook-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const files = await inputs()
  await writeFile(join(root, '报名.xlsx'), files.sheet)
  const project = createBlankCourseProjectV10('周五能一起出发吗？')
  project.instances[project.rootIds[0]!]!.container!.designSize = { width: 1440, height: 810 }
  const host = new DocumentHostService(join(root, 'recovery'))
  const initial = await host.internalAPI.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, '报名.glx')
  const { tool, current, stop, log } = await author(host, initial, root)
  onTestFinished(stop)
  const page = (await tool('project.list', {})).files.find(file => file.type === 'structure' && file.path.startsWith('pages/'))!.path
  await tool('project.apply', { path: page, intent: 'insert', content: files.html, region: { width: 900, height: 810, transform: [1, 0, 0, 1, 0, 0] } })
  const program = (await tool('project.list', {})).files.find(file => file.path.endsWith('.content.html'))!.path
  const { workbook } = await tool('project.apply', { path: page, intent: 'insert', from: '报名.xlsx',
    content: JSON.stringify({ sheet: '原表', range: 'A1:C3' }), region: { width: 500, height: 180, transform: [1, 0, 0, 1, 920, 40] } })
  expect(workbook).toMatch(/\.xlsx$/)
  const read = () => tool('project.read', { path: workbook })
  const source = await read()
  expect(source.note).toContain('workbook.sheet')
  expect(JSON.parse(source.content).sheets[0].inputs).toContainEqual({ input: 'C3', original: 23, minimum: 0, maximum: 40 })
  const shared = await tool('project.apply', { path: page, intent: 'insert', from: workbook,
    content: JSON.stringify({ sheet: '原表', range: 'H1:I4' }), region: { width: 500, height: 240, transform: [1, 0, 0, 1, 920, 300] } })
  expect(shared.workbook).toBe(workbook)
  const link = { program, sheet: '原表', range: 'H1:I4', input: 'C3', read: ['B2', 'B3', 'C2', 'C3', 'F1'] }
  await tool('project.apply', { path: workbook, content: JSON.stringify(link) })
  expect(JSON.parse((await read()).content).programs).toContainEqual(link)
  const script = 'tools/spring-trip.py'
  await tool('project.apply', { path: script, content: files.tool })
  expect((await tool('project.read', { path: script })).content).toBe(files.tool)
  const before = await current()
  await tool('project.apply', { path: workbook, content: JSON.stringify({ edits: [{ sheet: '原表', cell: 'F1', value: .65 }] }) })
  expect(JSON.parse((await read()).content).sheets[0].cells).toContainEqual(expect.objectContaining({ cell: 'I1', value: '成行' }))
  const after = await current()
  expect(after.undoDepth).toBe(before.undoDepth + 1)
  const views = Object.values(model(after).project.instances).filter(item => item.authoring?.workbook)
  expect(views).toHaveLength(2)
  expect(views[1]!.authoring!.workbook!.assetId).toBe(views[0]!.authoring!.workbook!.assetId)
  expect(views[1]!.data).toMatchObject({ html: expect.stringContaining('成行') })
  const binding = (snapshot: DocumentSnapshot) => Object.values(model(snapshot).project.instances)
    .find(item => item.authoring?.workbookProgram)?.authoring?.workbookProgram
  expect(binding(after)?.values).not.toEqual(binding(before)?.values)
  expect(await host.internalAPI.dispatch({ documentId: initial.documentId, epoch: initial.epoch, actor: 'human',
    baseRevision: after.revision, operationId: 'undo', mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
  expect(binding(await current())).toEqual(binding(before))
  // A supported source change can invalidate the reader's input. Keep the
  // original editable, report the broken program instead of returning old data.
  await read()
  const hidden = await tool('project.apply', { path: workbook, content: JSON.stringify({
    edits: [{ type: 'columnHidden', sheet: '原表', column: 3, hidden: true }],
  }) })
  expect(hidden.diagnostics).toContainEqual(expect.objectContaining({ code: 'workbook-program-unavailable' }))
  expect(JSON.parse((await read()).content).programs[0].error).toBeTruthy()
  const output = process.env.GLX_WORKBOOK_TOOL_OUTPUT
  if (output) {
    await mkdir(output, { recursive: true })
    await writeFile(join(output, 'gateway.json'), JSON.stringify(log, null, 2))
  }
}, 45000)

const original = process.env.GLX_WORKBOOK_TOOL_GLX, output = process.env.GLX_WORKBOOK_TOOL_OUTPUT
it.skipIf(!original || !output)('adapts the same edited GLX through its real program paths and retains unsaved human content', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'glx-agent-resume-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  await mkdir(output!, { recursive: true })
  const path = join(root, '春游.glx')
  await writeFile(path, await readFile(original!))
  const host = new DocumentHostService(join(root, 'recovery'))
  const initial = await host.internalAPI.open(path), { tool, log, current, stop } = await author(host, initial, root)
  onTestFinished(stop)
  const title = '周五能一起出发吗？ · 家长试算'
  const human = captureComponentOperation(model(initial).project, [{ type: 'project.title.set', title }])
  expect(await host.internalAPI.dispatch({ documentId: initial.documentId, epoch: initial.epoch, actor: 'human',
    baseRevision: initial.revision, operationId: 'human', mutation: { type: 'command', command: human } })).toMatchObject({ status: 'applied' })
  expect((await current()).dirty).toBe(true)
  const files = (await tool('project.list', {})).files
  const workbook = files.find(file => file.path.endsWith('.xlsx'))!.path
  const read = () => tool('project.read', { path: workbook })
  const source = JSON.parse((await read()).content)
  const program = source.programs[0].program
  const threshold = source.sheets[0].cells.find((cell: { cell: string }) => cell.cell === 'F1').value
  if (threshold !== .75) await tool('project.apply', { path: workbook,
    content: JSON.stringify({ edits: [{ sheet: '原表', cell: 'F1', value: .75 }] }) })
  expect(JSON.parse((await read()).content).sheets[0].cells).toContainEqual(expect.objectContaining({ cell: 'F1', value: .75 }))
  const before = await tool('project.read', { path: program })
  expect(before.note).toContain('workbook.sheet')
  const invitation = '还差一点就能出发了。如果方便，请在周四前告诉老师能否参加。'
  await tool('project.apply', { path: program, edits: [{ old: 'const opening = actualB', new: 'const opening = 24' },
    { old: '再添几位，能让春游号出发吗？', new: invitation }] })
  const next = await current()
  expect(model(next).project.title).toBe(title)
  expect(next.dirty).toBe(true)
  const saved = join(output!, '周五能一起出发吗-75-24.glx')
  await host.internalAPI.save(next.documentId, saved)
  const reopened = model(await new DocumentHostService(join(root, 'new-session')).internalAPI.open(saved))
  const linked = Object.values(reopened.project.instances).find(item => item.authoring?.workbookProgram)!
  const html = (linked.data as { html: string }).html
  for (const fact of ['const opening = 24', invitation, '去年按 70% 计算', '小鸭上车啦！少一位还能出发吗？', 'update(actualB)']) expect(html).toContain(fact)
  expect(reopened.project.title).toBe(title)
  await writeFile(join(output!, 'adaptation.json'), JSON.stringify({ source: original, title, opening: 24, threshold: .75,
    invitation, linked: linked.authoring?.workbookProgram?.sheet, log }, null, 2))
}, 30000)
