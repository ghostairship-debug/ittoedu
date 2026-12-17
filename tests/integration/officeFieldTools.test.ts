// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { HostToolCoordinator } from '../../src/core/tools/HostToolServices'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import type { OfficeFieldInspection } from '../../src/shared/workbench/officeFields'
import type { WordSourceItem } from '../../src/shared/workbench/workspaceOfficeLinks'

const doc = '通知.docx', ppt = '讲解.pptx', xlsx = '人数.xlsx'
const cell = { path: xlsx, sheet: '报名', cell: 'A1', mode: 'manual' }
async function workbook(value: number) {
  return (await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: cell.sheet, rows: [[value]] }] })).bytes
}

async function workspace(root: string, table?: { rows: string[][] }) {
  const host = new DocumentHostService(path.join(root, 'owner')), office = new OfficeFileService(host)
  const runId = 'independent', access = { runId, workspaceRoot: root, permission: 'workspace' as const }
  const tools = new HostToolCoordinator({ office: { execute: async request => {
    const { signal, assertActive, operationId, name, input } = request
    return { kind: 'read', ...await host.agentFiles.executeOffice({ ...access, signal, assertActive }, name, input, operationId) }
  } } }, host.registry, {} as never)
  await tools.beginRun({ runId, actor: 'agent', documents: [], fileAccess: access })
  const [word, slides, book] = await Promise.all([
    applyOfficeContent(undefined, { operation: 'create', format: 'docx', blocks: [{ type: 'paragraph', heading: 'title', text: '春游通知' }] }),
    applyOfficeContent(undefined, { operation: 'create', format: 'pptx', slides: [{ title: '今日待填', table }] }),
    workbook(15),
  ])
  const file = (name: string) => path.join(root, name)
  await Promise.all([fs.writeFile(file(doc), word.bytes), fs.writeFile(file(ppt), slides.bytes), fs.writeFile(file(xlsx), book)])
  let counter = 0
  async function inspect(name: string, links: true | { path: string; sheet?: string }) {
    const result = await tools.executeOffice(runId, 'read' + ++counter, 'office.inspect', { path: name, links })
    if (result.kind !== 'read') throw new Error(JSON.stringify(result))
    expect(JSON.stringify(result.data)).not.toMatch(/observedBytes|sourceVersion/)
    return (result.data as { links: OfficeFieldInspection & { word?: WordSourceItem[] } }).links
  }
  const change = (name: string, field: object, id = 'edit' + ++counter) => tools.executeOffice(runId, id, 'office.edit',
    { path: name, content: { format: path.extname(name).slice(1), field } })
  const close = async () => {
    await tools.stop(runId)
    host.agentFiles.releaseRun(runId)
    await Promise.all([office.closeWorking(file(ppt), true), office.closeWorking(file(doc), true)])
  }
  return { access, host, office, inspect, change, file, close }
}

it('binds a saved Word title in an open PPT draft with no GLX and preserves the closed-draft boundary', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-ppt-fields-'))
  const { office, inspect, change, file, close } = await workspace(root)
  try {
    const [opened, word] = await Promise.all([office.bindWorking(file(ppt), true), office.bindWorking(file(doc), true)])
    const newer = await office.edit(word, { operation: 'edit', format: 'docx',
      edits: [{ type: 'paragraph', index: 0, text: '秋游通知' }] }, { actor: 'human' })
    const links = await inspect(ppt, { path: doc })
    expect(links.word).toMatchObject([{ target: { kind: 'title' }, value: '春游通知' }])
    const paragraph = links.paragraphs.find(item => item.text === '今日待填')!
    const source = { kind: 'docx', path: doc, target: links.word![0].target, mode: 'live' }
    const bind = { action: 'bind', paragraphId: paragraph.id, start: 2, text: '待填', source }
    const first = await change(ppt, bind, 'bind')
    expect(first).toMatchObject({ data: { status: 'draft', saved: false, applied: true,
      inspection: { workspaceFields: [{ source, value: '春游通知' }] } } })
    expect(await change(ppt, bind, 'bind')).toEqual(first)
    const [{ id }] = (await inspect(ppt, true)).fields
    await office.saveWorking(newer.binding)
    await expect(change(ppt, { action: 'refresh' })).rejects.toThrow(/单处/)
    expect(await change(ppt, { action: 'refresh', id })).toMatchObject({ data: { saved: false,
      inspection: { workspaceFields: [{ id, value: '秋游通知' }] } } })
    expect((await office.history(await office.bindWorking(opened.path))).entries).toMatchObject([{ actor: 'ai' }])
    await office.closeWorking(opened.path, true)
    await expect(change(ppt, { action: 'unlink', id })).rejects.toThrow(/草稿已关闭/)
    expect(inspectOfficeFields(await fs.readFile(file(ppt))).fields).toEqual([])
  } finally { await close(); await fs.rm(root, { recursive: true, force: true }) }
}, 30_000)

it('retains physical Office edit semantics, rechecks a previewed source and refuses temporary sources', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-word-fields-'))
  const { access, host, office, inspect, change, file, close } = await workspace(root)
  try {
    const candidate = await inspect(doc, { path: xlsx, sheet: cell.sheet })
    expect(candidate).toMatchObject({ workbook: { sheet: cell.sheet, cells: [{ cell: 'A1', value: '15' }] } })
    const bind = { action: 'bind', paragraphId: candidate.paragraphs[0].id, text: '春游', start: 0, source: cell }
    const input = { path: doc, content: { format: 'docx', field: bind } }
    await expect(host.agentFiles.executeOffice({ ...access, permission: 'read-only' }, 'office.edit', input, 'readonly')).rejects.toThrow(/只读/)
    const assemblyRoot = file('临时')
    await fs.mkdir(assemblyRoot)
    await fs.copyFile(file(xlsx), path.join(assemblyRoot, xlsx))
    const temp = { ...cell, path: '临时/' + xlsx }
    await expect(host.agentFiles.executeOffice({ ...access, assemblyRoot }, 'office.inspect',
      { path: doc, links: { path: temp.path } }, 'temporary')).rejects.toThrow(/临时装配/)
    await expect(change(doc, { ...bind, source: { ...cell, path: '../' + xlsx } })).rejects.toThrow()
    expect(await change(doc, bind)).toMatchObject({ data: { saved: true, applied: true, status: 'saved' } })
    const saved = async () => inspectOfficeFields(await fs.readFile(file(doc)))
    const [{ id }] = (await saved()).fields
    expect((await saved()).paragraphs[0].text).toBe('15通知')
    const replace = { action: 'relink', id, source: { ...cell, mode: 'live' } }
    await fs.writeFile(file(xlsx), await workbook(23))
    await expect(change(doc, replace)).rejects.toThrow(/来源已变化/)
    await inspect(doc, { path: xlsx })
    expect(await change(doc, replace)).toMatchObject({ data: { saved: true, inspection: { workspaceFields: [{ id, value: '23' }] } } })
    await fs.rm(file(xlsx))
    expect(await change(doc, { action: 'unlink', id })).toMatchObject({ data: { saved: true, applied: true } })
    expect(await saved()).toMatchObject({ fields: [], paragraphs: [{ text: '23通知' }] })
    expect((await office.bindWorking(file(doc))).fileVersion).not.toMatch(/^office-draft:/)
  } finally { await close(); await fs.rm(root, { recursive: true, force: true }) }
}, 30_000)

it('checks a field against the captured PPT text, including other words in the same paragraph', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-card-fields-'))
  const { access, host, office, inspect, change, file, close } = await workspace(root)
  try {
    const binding = await office.bindWorking(file(ppt), true)
    const [position] = (await inspect(ppt, true)).paragraphs
    host.agentFiles.captureOfficeDraftTargets(access.runId, { references: [], openFiles: [],
      officeCard: { ...binding, restrictToSelection: true, selection: { format: 'pptx', page: 0,
        part: position.id.split('#')[0], shapeIds: [position.shapeId!],
        text: [{ paragraph: 0, run: 0, from: 2, to: 4, prefix: '今日', suffix: '' }] } } })
    const bind = { action: 'bind', paragraphId: position.id, source: cell }
    await expect(change(ppt, { ...bind, start: 0, text: '今日' })).rejects.toThrow(/选区/)
    expect(await change(ppt, { ...bind, start: 2, text: '待填' })).toMatchObject({ data: { saved: false, applied: true } })
  } finally { await close(); await fs.rm(root, { recursive: true, force: true }) }
}, 30_000)

it('checks the exact selected PPT table cell after multiple paragraphs and a merged cell', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-table-fields-'))
  const { access, host, office, inspect, change, file, close } = await workspace(root, { rows: [
    ['班级', '人数', '报名'], ['甲班', '待填', '待填'],
  ] })
  try {
    const pkg = new OfficePackage(await fs.readFile(file(ppt))), part = 'ppt/slides/slide1.xml'
    const cells = descendants(pkg.xml(part), NS.drawing, 'tc')
    cells[0].setAttribute('gridSpan', '2')
    cells[1].setAttribute('hMerge', '1')
    const first = descendants(cells[0], NS.drawing, 'p')[0]
    first.parentNode!.appendChild(first.cloneNode(true))
    pkg.write(part)
    await fs.writeFile(file(ppt), pkg.save())
    const binding = await office.bindWorking(file(ppt), true)
    const { paragraphs } = await inspect(ppt, true)
    const targets = paragraphs.filter(p => p.tableCell?.row === 1 && p.text === '待填')
    expect(targets.map(p => p.tableCell?.column)).toEqual([1, 2])
    const continuation = paragraphs.find(p => p.tableCell?.continuation)!
    host.agentFiles.captureOfficeDraftTargets(access.runId, { references: [], openFiles: [],
      officeCard: { ...binding, restrictToSelection: true, selection: { format: 'pptx', page: 0,
        part, shapeIds: [targets[1].shapeId!], tableCells: [{ row: 1, column: 2 }] } } })
    const bind = (p: typeof continuation) => change(ppt, { action: 'bind', paragraphId: p.id, start: 0, text: p.text, source: cell })
    await expect(bind(continuation)).rejects.toThrow(/合并单元格/)
    await expect(bind(targets[0])).rejects.toThrow(/超出表格选区/)
    expect(await bind(targets[1])).toMatchObject({ data: { saved: false, applied: true } })
    const updated = (await inspect(ppt, true)).paragraphs.filter(p => p.tableCell?.row === 1)
    expect(updated.map(p => p.text)).toEqual(['甲班', '待填', '15'])
  } finally { await close(); await fs.rm(root, { recursive: true, force: true }) }
}, 30_000)
