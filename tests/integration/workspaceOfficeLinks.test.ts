// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { applyOfficeFields, inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { operateWorkspaceOfficeLinks } from '../../src/main/workbench/office/workspaceOfficeLinks'
import { operateWorkspaceVersions } from '../../src/main/workbench/workspaceVersions'
import { workspaceFilesRequestSchema } from '../../src/shared/workbench/workspaceFiles'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import type { WorkspaceOfficeLinksRequest } from '../../src/shared/workbench/workspaceOfficeLinks'
import type { FileArtifactBinding } from '../../src/shared/workbench/mediaFiles'

async function openWorkspace(home: string, root: string) {
  const host = new DocumentHostService(path.join(home, 'cache')), office = new OfficeFileService(host)
  const { workspaceId, rootEntryId } = await host.files.registerRoot(root)
  const versions = path.join(home, '版本')
  const run = (binding: FileArtifactBinding, request: WorkspaceOfficeLinksRequest['request']) => {
    const input = workspaceFilesRequestSchema.parse({ type: 'workspace-office-links', workspaceId, binding, request })
    if (input.type !== 'workspace-office-links') throw new Error('Unexpected IPC operation')
    return operateWorkspaceOfficeLinks(host.files, input, office, versions)
  }
  return { host, office, workspaceId, rootEntryId, versions, run }
}

it('recovers lost PPT links from a specific Git revision into the draft while preserving manual text', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'ppt-recover-links-'))
  try {
    const root = path.join(home, '报名')
    await fs.mkdir(root)
    const { host, office, workspaceId, rootEntryId, versions, run } = await openWorkspace(home, root)
    const previous = '旧稿.pptx', oldFile = path.join(root, previous), target = path.join(root, '汇报.pptx')
    const source = { path: '名单.xlsx', sheet: '登记', cell: 'A1', mode: 'live' as const }
    const [deck, book] = await Promise.all([
      applyOfficeContent(undefined, { operation: 'create', format: 'pptx', slides: [{ title: '甲班 23 人' }, { title: '乙班 31 人' }] }),
      applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [{ name: source.sheet, rows: [[26, 32]] }] }),
    ])
    let original = deck.bytes
    for (const [cell, text] of [['A1', '23'], ['B1', '31']]) {
      const paragraph = inspectOfficeFields(original).paragraphs.find(p => p.text.includes(text))!
      original = applyOfficeFields(original, { type: 'bind', paragraphId: paragraph.id, start: paragraph.text.indexOf(text),
        text, value: text, source: { ...source, cell } }).bytes
    }
    await Promise.all([fs.writeFile(oldFile, original), fs.writeFile(target, deck.bytes), fs.writeFile(path.join(root, source.path), book.bytes)])
    const { entries } = await host.files.listChildren({ workspaceId, directoryEntryId: rootEntryId })
    const entry = entries.find(item => item.name === previous)
    if (entry?.status !== 'accessible') throw Error('Expected the original PowerPoint')
    const { commit } = await operateWorkspaceVersions(host.files, { type: 'workspace-versions', workspaceId,
      request: { action: 'create', name: '有关联的旧稿', entryIds: [entry.entryId] } }, versions)

    // The file on disk has lost its tags. A human has since edited only the open draft.
    const opened = await office.bindWorking(target, true)
    const pkg = new OfficePackage(deck.bytes), part = 'ppt/slides/slide2.xml'
    descendants(pkg.xml(part), NS.drawing, 't').find(node => node.textContent === '乙班 31 人')!.textContent = '乙班 35 人'
    pkg.write(part)
    const { binding } = await office.commitCandidate(opened, pkg.save(), 'pptx', { actor: 'human', expectedVersion: opened.fileVersion })
    const compared = await run(binding, { action: 'compare', path: previous })
    expect(compared.changed).toBe(false)
    expect(compared.recovery?.missing.map(item => item.candidates)).toMatchObject([
      [{ text: '23', conflict: false }], [{ text: '35', conflict: true }],
    ])
    const disk = compared.recovery!
    await fs.writeFile(oldFile, deck.bytes)
    await expect(run(binding, { action: 'recover', path: previous, version: disk.version,
      choices: disk.missing.map(item => item.candidates[0]) })).rejects.toThrow('重新比对')
    expect(inspectOfficeFields(await office.readWorking(binding)).fields).toEqual([])

    // The history entry still has the links even when the old file is gone.
    await fs.rm(oldFile)
    const history = (await run(binding, { action: 'compare', path: previous, commit })).recovery!
    const [first, second] = history.missing.map(item => item.field.id)
    const recovered = await run(binding, { action: 'recover', path: previous, commit, version: history.version,
      choices: history.missing.map(item => item.candidates[0]) })
    expect(recovered.changed).toBe(true)
    const expected = [
      { id: first, source, value: '23', lastValue: '23', conflict: false },
      { id: second, source: { ...source, cell: 'B1' }, value: '35', lastValue: '31', conflict: true },
    ]
    expect(recovered.inspection.fields).toMatchObject(expected)
    expect(recovered.inspection.paragraphs.map(p => p.text)).toEqual(compared.inspection.paragraphs.map(p => p.text))
    const savedFields = async () => inspectOfficeFields(await fs.readFile(target)).fields
    expect(await savedFields()).toEqual([])
    const saved = await office.saveWorking(recovered.binding)
    expect(await savedFields()).toMatchObject(expected)
    const undone = await office.moveHistory(saved, 'undo')
    expect(inspectOfficeFields(await office.readWorking(undone.binding))).toMatchObject({ fields: [], paragraphs: compared.inspection.paragraphs })
    const redone = await office.moveHistory(undone.binding, 'redo')
    const again = await run(redone.binding, { action: 'compare', path: previous, commit })
    expect(again.recovery).toMatchObject({ retained: 2, missing: [] })
    const refreshed = await run(redone.binding, { action: 'refresh' })
    expect(refreshed.conflicts).toEqual([second])
    expect(refreshed.inspection.fields).toMatchObject([{ id: first, value: '26' }, expected[1]])
    expect(await savedFields()).toMatchObject(expected)
    await office.saveWorking(refreshed.binding)
    expect((await savedFields()).map(f => f.value)).toEqual(['26', '35'])
  } finally { await fs.rm(home, { recursive: true, force: true }) }
}, 40_000)

it.each(['docx', 'pptx'] as const)('keeps a %s edit typed during an Excel refresh, including undo, redo and save', async format => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'office-typing-'))
  try {
    const root = path.join(home, '同步')
    await fs.mkdir(root)
    const { office, run } = await openWorkspace(home, root)
    const file = path.join(root, '报告.' + format)
    const source = { path: '人数.xlsx', sheet: '报名', cell: 'A1', mode: 'live' as const }
    const text = '甲 23 乙 24'
    const original = await applyOfficeContent(undefined, format === 'docx'
      ? { operation: 'create', format, blocks: [{ type: 'paragraph', text }] }
      : { operation: 'create', format, slides: [{ title: text }] })
    const paragraphId = inspectOfficeFields(original.bytes).paragraphs.find(p => p.text === text)!.id
    const first = applyOfficeFields(original.bytes, { type: 'bind', paragraphId, start: 2, text: '23', source, value: '23' })
    const both = applyOfficeFields(first.bytes, { type: 'bind', paragraphId, start: 7, text: '24', source: { ...source, cell: 'B1' }, value: '24' })
    const book = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [{ name: source.sheet, rows: [[26, 30]] }] })
    await Promise.all([fs.writeFile(file, both.bytes), fs.writeFile(path.join(root, source.path), book.bytes)])
    const opened = await office.bindWorking(file, true)
    const before = await office.readWorking(opened)
    // The text editor still holds the previous binding when the background read finishes.
    const refreshed = await run(opened, { action: 'refresh', liveOnly: true })
    expect(refreshed.inspection.fields.map(f => f.value)).toEqual(['26', '30'])
    const context = { expectedVersion: opened.fileVersion, actor: 'human' as const }
    const saved = format === 'docx' ? await office.edit(opened, { operation: 'edit', format, edits: [{
      type: 'replaceRange', start: { paragraph: 0, offset: 2 }, end: { paragraph: 0, offset: 4 },
      paragraphs: [{ runs: [{ text: '29' }] }],
    }] }, context) : await (async () => {
      const pkg = new OfficePackage(before), part = 'ppt/slides/slide1.xml'
      descendants(pkg.xml(part), NS.drawing, 't').find(node => node.textContent === '23')!.textContent = '29'
      pkg.write(part)
      return office.commitCandidate(opened, pkg.save(), format, context)
    })()
    const read = (bytes: Uint8Array) => inspectOfficeFields(bytes).fields.map(f => [f.value, f.conflict])
    expect(read(await office.readWorking(saved.binding))).toEqual([['29', true], ['30', false]])
    const undo = await office.moveHistory(saved.binding, 'undo')
    expect(read(await office.readWorking(undo.binding))).toEqual([['26', false], ['30', false]])
    const redo = await office.moveHistory(undo.binding, 'redo')
    await office.saveWorking(redo.binding)
    expect(read(await fs.readFile(file))).toEqual([['29', true], ['30', false]])
  } finally { await fs.rm(home, { recursive: true, force: true }) }
}, 30_000)

it('keeps the selected Word text when the previewed Excel row moves before binding', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'office-cell-preview-'))
  try {
    const root = path.join(home, '工作空间')
    await fs.mkdir(root)
    const { office, run } = await openWorkspace(home, root)
    const source = { path: '实报.xlsx', sheet: '报名', cell: 'B2', mode: 'manual' as const }
    const file = path.join(root, source.path), word = path.join(root, '通知.docx')
    const [book, doc] = await Promise.all([
      applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [{ name: source.sheet, rows: [['甲班', 18], ['乙班', 23]] }] }),
      applyOfficeContent(undefined, { operation: 'create', format: 'docx', blocks: [{ type: 'paragraph', text: '乙班实报待定人' }] }),
    ])
    await Promise.all([fs.writeFile(file, book.bytes), fs.writeFile(word, doc.bytes)])
    const binding = await office.bindWorking(word, true)
    const read = () => run(binding, { action: 'sheet', path: source.path })
    const first = await read()
    expect(first.workbook?.cells).toContainEqual({ cell: 'B2', value: '23' })
    const moved = await applyOfficeContent(book.bytes, { operation: 'edit', format: 'xlsx',
      edits: [{ type: 'insertRows', sheet: source.sheet, index: 1, count: 1 }] })
    await fs.writeFile(file, moved.bytes)
    const target = { action: 'bind' as const, paragraphId: first.inspection.paragraphs[0].id, start: 4, text: '待定' }
    await expect(run(binding, { ...target, source, sourceVersion: first.sourceVersion })).rejects.toThrow('来源已变化')
    expect(office.isDraftDirty(word)).toBe(false)
    const next = await read()
    expect(next.inspection.paragraphs[0].text).toBe('乙班实报待定人')
    expect(next.workbook?.cells).toContainEqual({ cell: 'B2', value: '18' })
    const updated = await run(binding, { ...target, source: { ...source, cell: 'B3' }, sourceVersion: next.sourceVersion })
    await office.saveWorking(updated.binding)
    await office.closeWorking(word, false)
    const reopened = await office.inspect(await office.bindWorking(word, true), 'docx')
    expect(reopened.inspection).toMatchObject({ paragraphs: [{ text: '乙班实报23人' }], workspaceFields: [{ source: { cell: 'B3' } }] })
  } finally { await fs.rm(home, { recursive: true, force: true }) }
}, 30_000)

it('links a saved Excel calculation to Word and PPT drafts without a GLX, preserving mode, undo and the originals', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'office-linked-'))
  try {
    const root = path.join(home, '年度报告')
    await fs.mkdir(path.join(root, '表格'), { recursive: true })
    const { office, run } = await openWorkspace(home, root)
    const source = { path: '表格/进度.xlsx', sheet: '进度', cell: 'C1', mode: 'live' as const }
    const sourceFile = path.join(root, source.path)
    const workbook = async (n: number) => {
      const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [{
        name: source.sheet, rows: [[n, 20, { formula: 'A1/B1' }]], regions: [{ range: 'C1', role: 'output', numberFormat: '0%' }],
      }] })
      await fs.writeFile(sourceFile, bytes)
    }
    const text = '当前达成率待定'
    const word = path.join(root, '报告.docx'), ppt = path.join(root, '汇报.pptx')
    const [doc, slides] = await Promise.all([
      applyOfficeContent(undefined, { operation: 'create', format: 'docx', blocks: [{ type: 'paragraph', text }, { type: 'paragraph', text: '保留这一段' }] }),
      applyOfficeContent(undefined, { operation: 'create', format: 'pptx', slides: [{ title: text }] }),
    ])
    await Promise.all([fs.writeFile(word, doc.bytes), fs.writeFile(ppt, slides.bytes), workbook(14)])
    const bind = async (filename: string, mode: 'live' | 'manual') => {
      const binding = await office.bindWorking(filename, true)
      const selection = await run(binding, { action: 'sheet', path: source.path })
      expect(selection.workbook?.cells).toContainEqual({ cell: source.cell, value: '70%' })
      const paragraph = selection.inspection.paragraphs.find(item => item.text === text)!
      const next = await run(binding, { action: 'bind', paragraphId: paragraph.id, start: text.indexOf('待定'), text: '待定', source: { ...source, mode } })
      expect(next.inspection.fields[0]).toMatchObject({ value: '70%', source: { ...source, mode } })
      const field = next.inspection.fields[0]
      expect(field.adoptedVersion).toBeTruthy()
      expect(next.observed?.[field.id]).toBe(field.adoptedVersion)
      return next.binding
    }
    const live = await bind(word, 'live')
    const manual = await bind(ppt, 'manual')
    expect(inspectOfficeContent(await fs.readFile(word), 'docx')).toMatchObject({ paragraphs: [{ text }, { text: '保留这一段' }] })
    await office.saveWorking(live)
    await office.closeWorking(word, false)
    const reopened = await office.bindWorking(word, true)
    const { inspection } = await office.inspect(reopened, 'docx')
    expect(inspection).toMatchObject({ paragraphs: [{ text: '当前达成率70%' }, { text: '保留这一段' }], workspaceFields: [{ source }] })

    await workbook(15)
    const refresh = { action: 'refresh' as const, liveOnly: true, changedPaths: [source.path] }
    const check = await run(reopened, { ...refresh, checkOnly: true })
    const field = check.inspection.fields[0]
    expect(check.changed).toBe(false)
    expect(check.review).toEqual([field.id])
    expect(field.value).toBe('70%')
    expect(check.observed?.[field.id]).not.toBe(field.adoptedVersion)
    expect(office.isDraftDirty(word)).toBe(false)
    const blocked = await run(reopened, { ...refresh, observed: check.observed, review: check.review, fieldIds: [field.id] })
    expect(blocked.review).toEqual([field.id])
    expect(blocked.changed).toBe(false)
    const update = await run(reopened, { action: 'refresh', id: field.id })
    expect(update.inspection.fields[0].value).toBe('75%')
    expect(update.inspection.fields[0].adoptedVersion).toBe(check.observed?.[field.id])
    expect((await run(manual, refresh)).changed).toBe(false)
    await expect(run(reopened, refresh)).rejects.toThrow('草稿已更新')
    const undo = await office.moveHistory(update.binding, 'undo')
    expect(undo.inspection).toMatchObject({ workspaceFields: [{ value: '70%' }] })
    await fs.writeFile(sourceFile, await fs.readFile(sourceFile))
    const duplicate = await run(undo.binding, { ...refresh, observed: update.observed })
    expect(duplicate.changed).toBe(false)
    expect(duplicate.inspection.fields[0].value).toBe('70%')
    const redo = await office.moveHistory(undo.binding, 'redo')
    expect(redo.inspection).toMatchObject({ workspaceFields: [{ value: '75%' }] })
    const pptLink = (await run(manual, { action: 'inspect' })).inspection.fields[0]
    const enabled = await run(manual, { action: 'mode', id: pptLink.id, mode: 'live' })
    expect((await office.inspect(enabled.binding, 'pptx')).inspection).toMatchObject({ workspaceFields: [{ value: '75%', source }] })
    const detached = await run(enabled.binding, { action: 'unlink', id: pptLink.id })
    expect(detached.inspection.fields).toEqual([])
    await office.saveWorking(detached.binding)
    expect(inspectOfficeContent(await fs.readFile(ppt), 'pptx')).toMatchObject({
      slides: [{ shapes: expect.arrayContaining([expect.objectContaining({ text: '当前达成率75%' })]) }],
    })

    const empty = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
      sheets: [{ name: source.sheet, rows: [[16, 20]] }] })
    await fs.writeFile(sourceFile, empty.bytes)
    const waiting = await run(redo.binding, { ...refresh, observed: update.observed, fieldIds: [field.id] })
    expect(waiting.inspection.fields[0]).toMatchObject({ value: '待填', source })
    await expect(run(waiting.binding, { action: 'relink', id: field.id, source })).rejects.toThrow('有内容')
    await workbook(16)
    const latest = await run(waiting.binding, { ...refresh, observed: waiting.observed, fieldIds: [field.id] })
    expect(latest.inspection.fields[0].value).toBe('80%')
    await fs.rename(sourceFile, path.join(root, '移走的表格.xlsx'))
    const missing = await run(latest.binding, { action: 'refresh' })
    expect(missing.notices[0]).toContain(source.path)
    expect(missing.changed).toBe(false)
    expect(missing.inspection.fields[0].value).toBe('80%')
  } finally { await fs.rm(home, { recursive: true, force: true }) }
}, 60_000)

it('can relink a Word field to a local Git version and keep the value without the source or the version store', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'office-frozen-'))
  try {
    const root = path.join(home, '使用中')
    await fs.mkdir(root)
    const { host, office, workspaceId, rootEntryId, versions, run } = await openWorkspace(home, root)
    const word = path.join(root, '计划.docx'), filename = '名单.xlsx'
    const [doc, xlsx] = await Promise.all([
      applyOfficeContent(undefined, { operation: 'create', format: 'docx', blocks: [{ type: 'paragraph', text: '待定' }] }),
      applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [{ name: '名单', rows: [['第一班', '第二班']] }] }),
    ])
    await Promise.all([fs.writeFile(word, doc.bytes), fs.writeFile(path.join(root, filename), xlsx.bytes)])
    const entries = await host.files.listChildren({ workspaceId, directoryEntryId: rootEntryId })
    const file = entries.entries.find(entry => entry.name === filename)
    if (file?.status !== 'accessible') throw new Error('Missing workbook')
    const { commit } = await operateWorkspaceVersions(host.files, { type: 'workspace-versions', workspaceId,
      request: { action: 'create', name: '第一版', entryIds: [file.entryId] } }, versions)
    const binding = await office.bindWorking(word, true)
    const source = { path: filename, sheet: '名单', cell: 'A1', mode: 'live' as const }
    const original = await run(binding, { action: 'bind', paragraphId: 'p0', text: '待定', start: 0, source })
    const { id } = original.inspection.fields[0]
    await fs.rename(path.join(root, filename), path.join(home, filename))
    const pinned = { ...source, cell: 'B1', mode: 'pinned' as const, commit }
    const updated = await run(original.binding, { action: 'relink', id, source: pinned })
    expect(updated.inspection.fields[0]).toMatchObject({ id, value: '第二班', source: pinned })
    await office.saveWorking(updated.binding)
    await office.closeWorking(word, false)
    await fs.rename(versions, path.join(home, '移走的版本'))
    const reopened = await office.bindWorking(word, true)
    const refresh = await run(reopened, { action: 'refresh' })
    expect(refresh).toMatchObject({ changed: false, notices: [], inspection: { fields: [{ id, value: '第二班', source: pinned }] } })
    const resume = await run(reopened, { action: 'mode', mode: 'live', id })
    expect(resume.changed).toBe(false)
    expect(resume.notices[0]).toContain('找不到来源工作簿')
    await fs.rename(path.join(home, filename), path.join(root, filename))
    const back = await run(reopened, { action: 'mode', mode: 'live', id })
    expect(back.inspection.fields[0].source).toEqual({ ...source, cell: 'B1' })
  } finally { await fs.rm(home, { recursive: true, force: true }) }
}, 30_000)

it('uses saved Word titles, paragraph ids and unique linked sentences in PPT, preserving the last unambiguous text', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'word-to-ppt-'))
  try {
    const root = path.join(home, '资料')
    await fs.mkdir(root)
    const { host, office, run, workspaceId, rootEntryId, versions } = await openWorkspace(home, root)
    const doc = '通知.docx', filename = path.join(root, doc), deck = path.join(root, '讲解.pptx')
    const [word, ppt] = await Promise.all([
      applyOfficeContent(undefined, { operation: 'create', format: 'docx', blocks: [
        { type: 'paragraph', heading: 'title', text: '出行通知' },
        { type: 'paragraph', text: '请带水杯' },
        { type: 'paragraph', text: '此次春游暂缓。' },
      ] }),
      applyOfficeContent(undefined, { operation: 'create', format: 'pptx', slides: [{ title: '待填' }] }),
    ])
    const pkg = new OfficePackage(word.bytes), part = pkg.main()
    const rows = descendants(pkg.xml(part), NS.word, 'p')
    const paraId = '0011ABCD'
    rows[1].setAttributeNS('http://schemas.microsoft.com/office/word/2010/wordml', 'w14:paraId', paraId)
    pkg.write(part)
    const marked = applyOfficeFields(pkg.save(), { type: 'bind', paragraphId: 'p2', text: '暂缓', start: 4,
      source: { path: '未携带.xlsx', sheet: '报名', cell: 'I1', mode: 'live' }, value: '暂缓' })
    const excelId = marked.inspection.fields[0].id
    await Promise.all([fs.writeFile(filename, marked.bytes), fs.writeFile(deck, ppt.bytes)])
    const opened = await office.bindWorking(deck, true), wordDraft = await office.bindWorking(filename, true)
    const title = { kind: 'docx' as const, path: doc, target: { kind: 'title' as const }, mode: 'live' as const }
    const wordRequest = { action: 'word' as const, path: doc }
    await expect(run(wordDraft, wordRequest)).rejects.toThrow('仅 PowerPoint')
    await expect(run(wordDraft, { action: 'bind', paragraphId: 'p0', start: 0, text: '出行通知', source: title })).rejects.toThrow('仅 PowerPoint')
    const selection = await run(opened, wordRequest)
    expect(selection.sourceVersion).toBe(resourceContentSha256(marked.bytes))
    const byParagraph = { kind: 'paragraph' as const, paraId }
    const byField = { kind: 'field' as const, id: excelId }
    expect(selection.word).toMatchObject([
      { target: title.target, value: '出行通知' }, { target: byParagraph, value: '请带水杯' }, { target: byField, value: '此次春游暂缓。' },
    ])
    const addressed = selection.inspection.paragraphs.find(p => p.text === '待填')!
    const linked = await run(opened, { action: 'bind', paragraphId: addressed.id, start: 0, text: '待填', source: title })
    const { id } = linked.inspection.fields[0]
    expect(linked.inspection.fields[0].value).toBe('出行通知')
    const moved = await run(linked.binding, { action: 'relink', id, source: { ...title, target: byParagraph } })
    expect(moved.inspection.fields[0].value).toBe('请带水杯')
    const sentence = await run(moved.binding, { action: 'relink', id, source: { ...title, target: byField }, sourceVersion: selection.sourceVersion })
    expect(sentence.inspection.fields[0].value).toBe('此次春游暂缓。')
    expect(office.isDraftDirty(filename)).toBe(false)
    const { entries } = await host.files.listChildren({ workspaceId, directoryEntryId: rootEntryId })
    const file = entries.find(item => item.name === doc)
    if (file?.status !== 'accessible') throw new Error('Missing source')
    const { commit } = await operateWorkspaceVersions(host.files, { type: 'workspace-versions', workspaceId,
      request: { action: 'create', name: '第一稿', entryIds: [file.entryId] } }, versions)
    const changed = applyOfficeFields(marked.bytes, { type: 'refresh', values: { [excelId]: '成行' } })
    const reordered = new OfficePackage(changed.bytes)
    const [first, , last] = descendants(reordered.xml(part), NS.word, 'p')
    first.parentNode!.insertBefore(last, first); reordered.write(part)
    await fs.writeFile(filename, reordered.save())
    await expect(run(sentence.binding, { action: 'relink', id, source: { ...title, target: byField },
      sourceVersion: selection.sourceVersion })).rejects.toThrow('来源已变化')
    const checked = await run(sentence.binding, wordRequest)
    expect(checked.inspection.fields[0].value).toBe('此次春游暂缓。')
    expect(checked.word).toContainEqual(expect.objectContaining({ target: byField, value: '此次春游成行。' }))
    expect(checked.sourceVersion).toBe(resourceContentSha256(await fs.readFile(filename)))
    const updated = await run(sentence.binding, { action: 'refresh', changedPaths: [doc], liveOnly: true })
    expect(updated.inspection.fields[0]).toMatchObject({ id, value: '此次春游成行。' })
    for (const row of descendants(reordered.xml(part), NS.word, 'p')) row.parentNode!.insertBefore(row.cloneNode(true), row)
    reordered.write(part)
    await fs.writeFile(filename, reordered.save())
    const duplicated = await run(updated.binding, wordRequest)
    expect(duplicated.word).toEqual([])
    expect(duplicated.notices[0]).toContain('多个非空主标题')
    const skipped = await run(updated.binding, { action: 'refresh' })
    expect(skipped.changed).toBe(false)
    expect(skipped.notices[0]).toContain('复制到多处')
    expect(skipped.inspection.fields[0].value).toBe('此次春游成行。')
    await fs.rename(filename, path.join(home, doc))
    expect((await run(updated.binding, { ...wordRequest, commit })).word).toEqual(selection.word)
    const pinned = await run(updated.binding, { action: 'relink', id, source: { ...title, target: byField, mode: 'pinned', commit } })
    expect(pinned.inspection.fields[0].value).toBe('此次春游暂缓。')
    await office.saveWorking(pinned.binding)
    expect(inspectOfficeFields(await fs.readFile(deck)).fields[0]).toMatchObject({ id, source: { target: byField, commit } })
  } finally { await fs.rm(home, { recursive: true, force: true }) }
}, 40_000)

it.each(['xlsx', 'docx'] as const)('reconnects a renamed %s without adopting changed readings or following a historical copy', async kind => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'office-move-'))
  try {
    const root = path.join(home, '工作空间')
    await fs.mkdir(root)
    const { host, office, workspaceId, rootEntryId, versions, run } = await openWorkspace(home, root)
    const from = '来源.' + kind, to = '新名字.' + kind
    const source = kind === 'docx'
      ? { kind, path: from, target: { kind: 'title' as const }, mode: 'live' as const }
      : { path: from, sheet: '签到', cell: 'A1', mode: 'live' as const }
    const recipient = path.join(root, kind === 'docx' ? '受众.pptx' : '受众.docx')
    const build = (text: string) => applyOfficeContent(undefined, kind === 'docx'
      ? { operation: 'create', format: kind, blocks: [{ type: 'paragraph', heading: 'title', text }] }
      : { operation: 'create', format: 'xlsx', sheets: [{ name: '签到', rows: [[text]] }] })
    const [original, changed, target] = await Promise.all([build('已报名'), build('已成行'),
      applyOfficeContent(undefined, kind === 'docx' ? { operation: 'create', format: 'pptx', slides: [{ title: '待定' }] }
        : { operation: 'create', format: 'docx', blocks: [{ type: 'paragraph', text: '待定' }] })])
    await Promise.all([fs.writeFile(path.join(root, from), original.bytes), fs.writeFile(recipient, target.bytes)])
    const opened = await office.bindWorking(recipient, true)
    const paragraph = inspectOfficeFields(target.bytes).paragraphs.find(p => p.text === '待定')!
    const bound = await run(opened, { action: 'bind', paragraphId: paragraph.id, start: 0, text: '待定', source })
    const field = bound.inspection.fields[0]
    const relocate = { action: 'relocate' as const, from, to, fieldIds: [field.id] }
    const { entries } = await host.files.listChildren({ workspaceId, directoryEntryId: rootEntryId })
    const file = entries.find(item => item.name === from)
    if (file?.status !== 'accessible') throw new Error('Missing source')
    const { commit } = await operateWorkspaceVersions(host.files, { type: 'workspace-versions', workspaceId,
      request: { action: 'create', name: '第一稿', entryIds: [file.entryId] } }, versions)
    const copy = await operateWorkspaceVersions(host.files, { type: 'workspace-versions', workspaceId,
      request: { action: 'restore', commit } }, versions)
    await expect(run(bound.binding, { ...relocate, to: copy.directory + '/' + from })).rejects.toThrow(/副本/)
    await expect(run(bound.binding, { ...relocate, to: kind === 'docx' ? '报名.xlsx' : '通知.docx' })).rejects.toThrow(/格式/)
    const move = await host.files.rename({ workspaceId, operationId: 'rename-source', sourceEntryId: file.entryId, name: to })
    expect(move.status).toBe('success')
    await fs.writeFile(path.join(root, to), changed.bytes)
    const result = await run(bound.binding, relocate)
    expect(result.inspection.fields).toEqual([{ ...field, source: { ...field.source, path: to } }])
    expect(result.observed).toBeUndefined()
    const check = await run(result.binding, { action: 'refresh', liveOnly: true, checkOnly: true, changedPaths: [to] })
    expect(check.review).toEqual([field.id])
    expect(check.changed).toBe(false)
    const undo = await office.moveHistory(result.binding, 'undo')
    expect(inspectOfficeFields(await office.readWorking(undo.binding)).fields).toEqual([field])
    const redo = await office.moveHistory(undo.binding, 'redo')
    await office.saveWorking(redo.binding)
    expect(inspectOfficeFields(await fs.readFile(recipient)).fields).toEqual(result.inspection.fields)
  } finally { await fs.rm(home, { recursive: true, force: true }) }
}, 30_000)
