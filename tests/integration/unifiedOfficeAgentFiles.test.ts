// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import { hasPendingOfficeDraft } from '../../src/main/workbench/execution/existingDelivery'
import type { AgentFileContext } from '../../src/core/tools/AgentFileTools'
import type { ExecutionToolRecord } from '../../src/shared/workbench/execution'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { OfficePackage } from '../../src/main/workbench/office/officePackage'
import { complexPptxFixture } from '../helpers/officeComplexFixture20261103'

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) {
    const resolved = path.resolve(root)
    if (!resolved.startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('fixture outside temp')
    await fs.rm(resolved, { recursive: true, force: true })
  }
})
async function fixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'unified-office-agent-')); roots.push(directory)
  const workspace = path.join(directory, 'workspace'), outside = path.join(directory, 'outside')
  await fs.mkdir(workspace); await fs.mkdir(outside)
  const prepared = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: 'Before' }] })
  await fs.writeFile(path.join(workspace, 'lesson.docx'), prepared.bytes)
  await fs.writeFile(path.join(outside, 'external.docx'), prepared.bytes)
  const host = new DocumentHostService(path.join(directory, 'owner')), files = new AgentFileService(host)
  const context: AgentFileContext = { runId: 'office-run', workspaceRoot: workspace, permission: 'workspace' }
  return { workspace, outside, host, files, context }
}
const editedContent = { format: 'docx' as const, edits: [{ type: 'paragraph' as const, index: 0, text: 'After' }] }
async function editedDraft() {
  const f = await fixture(), office = new OfficeFileService(f.host)
  const filename = path.join(f.workspace, 'lesson.docx'), file = { path: 'lesson.docx' }
  const opened = await office.bindWorking(filename, true)
  await f.files.executeOffice(f.context, 'office.inspect', file, 'read')
  const edit = await f.files.executeOffice(f.context, 'office.edit', { ...file, content: editedContent }, 'edit')
  const draft = await office.bindWorking(filename)
  expect(edit.data).toMatchObject({ status: 'draft', applied: true, binding: draft })
  const disk = async (target = filename) => inspectOfficeContent(await fs.readFile(target), 'docx')
  return { ...f, office, filename, file, opened, draft, disk }
}
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

describe('Office agent file authority and observed versions', () => {
  it.runIf(process.platform === 'win32')('keeps separate observations for K.docx and K.docx with identical contents', async () => {
    const { files, context, workspace } = await fixture()
    const latin = path.join(workspace, 'K.docx'), kelvin = path.join(workspace, 'K.docx')
    await fs.rename(path.join(workspace, 'lesson.docx'), latin)
    await fs.copyFile(latin, kelvin)
    await files.executeOffice(context, 'office.inspect', { path: latin }, 'read-latin')
    await files.executeOffice(context, 'office.inspect', { path: kelvin }, 'read-kelvin')
    const edit = await files.executeOffice(context, 'office.edit', { path: 'k.docx', content: editedContent }, 'edit-latin')
    expect(edit.data).toMatchObject({ saved: true, path: latin })
    expect(inspectOfficeContent(await fs.readFile(latin), 'docx')).toMatchObject({ paragraphs: [{ text: 'After' }] })
    expect(inspectOfficeContent(await fs.readFile(kelvin), 'docx')).toMatchObject({ paragraphs: [{ text: 'Before' }] })
  })

  it('does not replace a document created while office.create is preparing the file', async () => {
    const { files, context, workspace } = await fixture()
    const name = 'entrant.docx', target = path.join(workspace, name)
    const external = await fs.readFile(path.join(workspace, 'lesson.docx'))
    const write = fs.writeFile.bind(fs)
    vi.spyOn(fs, 'writeFile').mockImplementation(async (...args) => {
      await write(...args)
      if (path.basename(String(args[0])).startsWith('.entrant.docx.g20-')) await write(target, external, { flag: 'wx' })
    })
    await expect(files.executeOffice(context, 'office.create', { name,
      content: { format: 'docx', blocks: [{ type: 'paragraph', text: 'New' }] } }, 'create-while-busy'))
      .rejects.toMatchObject({ code: 'same-name-conflict' })
    expect(inspectOfficeContent(await fs.readFile(target), 'docx')).toMatchObject({ paragraphs: [{ text: 'Before' }] })
  })

  it.each(['create', 'copy'])('does not acknowledge a replacement after office %s', async action => {
    const { files, context, workspace, file, office, filename, disk } = await editedDraft()
    const name = 'published.docx', target = path.join(workspace, name)
    const link = fs.link.bind(fs)
    vi.spyOn(fs, 'link').mockImplementation(async (from, to) => {
      await link(from, to)
      if (to === target) await fs.copyFile(filename, target)
    })
    const saving = action === 'create'
      ? files.executeOffice(context, 'office.create', { name,
        content: { format: 'docx', blocks: [{ type: 'paragraph', text: 'New' }] } }, 'create-replaced')
      : files.executeOffice(context, 'office.save', { ...file, action: 'copy', destination: name }, 'copy-replaced')
    await expect(saving).rejects.toMatchObject({ code: 'tool-outcome-unknown' })
    expect(await disk(target)).toMatchObject({ paragraphs: [{ text: 'Before' }] })
    expect(office.isDraftDirty(filename)).toBe(true)
  }, 15_000)

  it('office.save settles a two-sheet XLSX draft only after its values reach disk', async () => {
    const { files, context, workspace, host } = await fixture(), office = new OfficeFileService(host)
    const file = { path: '点位.xlsx' }, filename = path.join(workspace, file.path)
    const workbook = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [
      { name: '展厅', rows: [[80]] }, { name: '书亭', rows: [[35]] },
    ] })
    await fs.writeFile(filename, workbook.bytes)
    await office.bindWorking(filename, true)
    const tools: ExecutionToolRecord[] = []
    const invoke = async (name: 'office.inspect' | 'office.edit' | 'office.save', input: unknown) => {
      const callId = 'workbook-' + tools.length
      const { data } = await files.executeOffice(context, name, input, callId)
      tools.push({ callId, providerCallId: callId, requestId: context.runId, call: { name, input },
        state: 'returned', result: { kind: 'read', data } })
      return data
    }
    const values = (hall: number, kiosk: number) => ({ format: 'xlsx', sheets: [
      { name: '展厅', cells: [{ cell: 'A1', value: hall }] }, { name: '书亭', cells: [{ cell: 'A1', value: kiosk }] },
    ] })
    const disk = async () => inspectOfficeContent(await fs.readFile(filename), 'xlsx')
    await invoke('office.inspect', file)
    const edited = await invoke('office.edit', { ...file, content: { format: 'xlsx', edits: [
      { sheet: '展厅', cell: 'A1', value: 105 }, { sheet: '书亭', cell: 'A1', value: 41 },
    ] } })
    const draft = await office.bindWorking(filename)
    expect(edited).toMatchObject({ status: 'draft', saved: false, applied: true, binding: draft })
    expect(await invoke('office.inspect', file)).toMatchObject({ inspection: values(105, 41) })
    expect(await invoke('office.inspect', file)).toMatchObject({ binding: draft, inspection: values(105, 41) })
    expect(office.isDraftDirty(filename)).toBe(true)
    expect(await disk()).toMatchObject(values(80, 35))
    expect(hasPendingOfficeDraft(tools)).toBe(true)
    const saved = await invoke('office.save', { ...file, action: 'original', expectedVersion: draft.fileVersion })
    expect(saved).toMatchObject({ saved: true, sourcePath: filename, sourceVersion: draft.fileVersion,
      binding: await host.artifacts.bind(filename) })
    expect(await disk()).toMatchObject(values(105, 41))
    expect(hasPendingOfficeDraft(tools)).toBe(false)
  }, 15000)

  it('office.save writes a separate copy, then publishes the same draft to its original with disk bindings', async () => {
    const { files, context, office, host, workspace, file, filename, opened, draft, disk } = await editedDraft()
    const copy = path.join(workspace, 'copy.docx')
    const input = { ...file, action: 'copy', destination: 'copy.docx' }
    await expect(files.executeOffice(context, 'office.save', { ...input, expectedVersion: opened.fileVersion }, 'stale-copy'))
      .rejects.toThrow(/草稿|版本/)
    const saved = await files.executeOffice(context, 'office.save', { ...input, expectedVersion: draft.fileVersion }, 'copy')
    expect(saved.data).toMatchObject({ status: 'saved', saved: true, action: 'copy', path: copy, binding: await host.artifacts.bind(copy),
      sourcePath: filename, sourceVersion: draft.fileVersion })
    expect(await disk(copy)).toMatchObject({ paragraphs: [{ text: 'After' }] })
    expect(await disk()).toMatchObject({ paragraphs: [{ text: 'Before' }] })
    expect(office.isDraftDirty(filename)).toBe(true)
    await expect(files.executeOffice(context, 'office.save', input, 'existing-copy')).rejects.toThrow(/存在|覆盖|重名/)
    const original = await files.executeOffice(context, 'office.save', { ...file, action: 'original' }, 'original')
    expect(original.data).toMatchObject({ status: 'saved', saved: true, action: 'original', path: filename, binding: await host.artifacts.bind(filename),
      sourcePath: filename, sourceVersion: draft.fileVersion })
    expect(await disk()).toMatchObject({ paragraphs: [{ text: 'After' }] })
    expect(office.isDraftDirty(filename)).toBe(false)
  }, 15000)

  it('office.save refuses another task’s draft after inspection and after accepting an unchanged candidate', async () => {
    const { files, context, office, file, draft, disk } = await editedDraft()
    const other = { ...context, runId: 'observer' }
    const input = { ...file, action: 'original', expectedVersion: draft.fileVersion }
    await files.executeOffice(other, 'office.inspect', file, 'read-other')
    await expect(files.executeOffice(other, 'office.save', input, 'save-observed')).rejects.toThrow(/草稿|任务/)
    const bytes = await office.readWorking(draft), pkg = new OfficePackage(bytes), part = pkg.main()
    const same = await files.executeOffice(other, 'office.acceptCandidate', {
      ...file, expectedVersion: draft.fileVersion, source: 'compute-owned@unchanged.docx',
      content: { format: 'docx', changes: [{ part, partVersion: pkg.partVersion(part) }] },
    }, 'unchanged', bytes)
    expect(same.data).toMatchObject({ status: 'draft', applied: false, binding: draft })
    await expect(files.executeOffice(other, 'office.save', input, 'save-unchanged')).rejects.toThrow(/草稿|任务/)
    expect(await disk()).toMatchObject({ paragraphs: [{ text: 'Before' }] })
  }, 15000)

  it('office.save keeps a later human draft out of the task’s save even after a fresh inspection', async () => {
    const { files, context, file, office, draft, disk } = await editedDraft()
    const later = await office.edit(draft, { operation: 'edit', format: 'docx',
      edits: [{ type: 'paragraph', index: 0, text: 'Human' }] }, { actor: 'human' })
    const current = await files.executeOffice(context, 'office.inspect', file, 'read-newer')
    expect(current.data).toMatchObject({ binding: later.binding, inspection: { paragraphs: [{ text: 'Human' }] } })
    await expect(files.executeOffice(context, 'office.save', { ...file, action: 'original' }, 'conflict')).rejects.toThrow(/草稿|版本/)
    expect(await disk()).toMatchObject({ paragraphs: [{ text: 'Before' }] })
    expect((await office.inspect(later.binding, 'docx')).inspection).toMatchObject({ paragraphs: [{ text: 'Human' }] })
  }, 15000)

  it('office.save preserves an externally updated original and the task’s unsaved draft', async () => {
    const { files, context, file, filename, office, draft, disk } = await editedDraft()
    const external = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: 'External' }] })
    await fs.writeFile(filename, external.bytes)
    await expect(files.executeOffice(context, 'office.save', { ...file, action: 'original', expectedVersion: draft.fileVersion }, 'disk-conflict'))
      .rejects.toThrow(/磁盘|改变|版本|草稿/)
    expect(await disk()).toMatchObject({ paragraphs: [{ text: 'External' }] })
    expect(office.isDraftDirty(filename)).toBe(true)
    expect((await office.inspect(await office.bindWorking(filename), 'docx')).inspection).toMatchObject({ paragraphs: [{ text: 'After' }] })
  }, 15000)

  it('binds short PPT targets to observed revisions and validates explicit preconditions and card selection', async () => {
    const f = await fixture(), filename = path.join(f.workspace, 'chart.pptx')
    await fs.writeFile(filename, await complexPptxFixture())
    const office = new OfficeFileService(f.host), opened = await office.bindWorking(filename, true)
    const read = async () => {
      const result = await office.inspect(await office.bindWorking(filename), 'pptx')
      if (result.inspection.format !== 'pptx') throw new Error('expected PPTX')
      return result.inspection.slides[0]
    }
    const slide = await read(), chart = slide.shapes.find(s => s.chart)!, title = slide.shapes.find(s => s.name === 'title')!
    const change = { type: 'chartValue', slide: 0, shapeId: chart.shapeId, series: 0, point: 1, value: 45 }
    const edit = (edits: unknown[], id: string) => f.files.executeOffice(f.context, 'office.edit',
      { path: filename, content: { format: 'pptx', edits } }, id)
    await f.files.executeOffice(f.context, 'office.inspect', { path: filename }, 'read')
    await expect(edit([{ ...change, chartVersion: '0'.repeat(64) }], 'bad-chart')).rejects.toThrow('图表身份或版本')
    await expect(edit([{ ...change, partVersion: '0'.repeat(64) }], 'bad-slide')).rejects.toThrow('幻灯片内容已改变')
    await office.edit(opened, { format: 'pptx', operation: 'edit', edits: [{ slide: 0, shapeId: title.shapeId, text: 'Human' }] }, { actor: 'human' })
    await expect(edit([{ type: 'runText', slide: 0, shapeId: title.shapeId, paragraph: 0, run: 0, text: 'AI' }], 'conflict')).rejects.toThrow('冲突')
    await edit([change], 'chart')
    await edit([{ ...change, point: 0, value: 99 }, { type: 'animationTiming', slide: 0, timingId: '2', durationMs: 650 }], 'followup')
    const updated = await read()
    expect(updated.shapes.find(s => s.chart)?.chart?.series[0].values.map(point => point.value)).toEqual([99, 45, 33])
    expect(updated.shapes.find(s => s.shapeId === title.shapeId)?.text).toBe('Human')
    expect(updated.animations?.find(a => a.id === '2')?.duration).toBe('650')
    f.files.captureOfficeDraftTargets(f.context.runId, { references: [], openFiles: [], officeCard: {
      ...opened, restrictToSelection: true, selection: { format: 'pptx', page: 0, part: slide.part, shapeIds: [title.shapeId] },
    } })
    await expect(edit([change], 'outside')).rejects.toThrow('选区')
  }, 30_000)

  it('does not apply surrounding edits if the task cannot read the requested image', async () => {
    const f = await fixture(), filename = path.join(f.workspace, 'lesson.docx')
    await f.files.executeOffice(f.context, 'office.inspect', { path: filename }, 'read')
    await expect(f.files.executeOffice(f.context, 'office.edit', { path: filename, content: {
      format: 'docx', edits: [...editedContent.edits, { type: 'insertImage', after: 0, source: 'material:other-run' }],
    } }, 'denied', undefined, async () => { throw new Error('未授权图片') })).rejects.toThrow('未授权图片')
    expect(inspectOfficeContent(await fs.readFile(filename), 'docx')).toMatchObject({ paragraphs: [{ text: 'Before' }] })
  })

  it('resolves a native part version only from the observed file and retains explicit stale guards', async () => {
    const f = await fixture(), filename = path.join(f.workspace, 'lesson.docx')
    const office = new OfficeFileService(f.host)
    await office.bindWorking(filename, true)
    const part = 'word/document.xml'
    const update = (id: string, partVersion?: string) => f.files.executeOffice(f.context, 'office.deepEdit', {
      path: filename, content: { format: 'docx', packagePart: { part, partVersion },
        native: { path: [{ name: 'w:body' }, { name: 'w:p' }], xml: '<w:p><w:r><w:t>Revised</w:t></w:r></w:p>' } },
    }, id)
    await f.files.executeOffice(f.context, 'office.inspect', { path: filename }, 'regular')
    await expect(update('unobserved')).rejects.toThrow('未观察到目标部件')
    await f.files.executeOffice(f.context, 'office.inspect', { path: filename, object: { format: 'docx', packagePart: part } }, 'native')
    await expect(update('stale', '0'.repeat(64))).rejects.toThrow('部件版本已改变')
    expect((await update('observed')).data).toMatchObject({ status: 'draft', inspection: { paragraphs: [{ text: 'Revised' }] } })
  })

  it('keeps a captured open Office session across draft revisions and rejects disk fallback after close', async () => {
    const f = await fixture(), filename = path.join(f.workspace, 'lesson.docx')
    const office = new OfficeFileService(f.host), draft = await office.bindWorking(filename, true)
    f.files.captureOfficeDraftTargets(f.context.runId, {
      openFiles: [{ path: filename, format: 'docx', active: true, fileVersion: draft.fileVersion }],
      references: [{ path: filename, scope: 'file', pinned: true, fileVersion: draft.fileVersion }],
    })
    await office.edit(draft, { operation: 'edit', ...editedContent }, { actor: 'human' })
    expect((await f.files.executeOffice(f.context, 'office.inspect', { path: 'lesson.docx' }, 'new-draft-revision')).data)
      .toMatchObject({ inspection: { paragraphs: [{ text: 'After' }] } })
    await office.closeWorking(filename, true)
    await expect(f.files.executeOffice(f.context, 'office.inspect', { path: 'lesson.docx' }, 'closed-inspect')).rejects.toThrow('草稿已关闭')
    await expect(f.files.executeOffice(f.context, 'office.edit', { path: 'lesson.docx', content: editedContent }, 'closed-edit')).rejects.toThrow('草稿已关闭')
    await office.bindWorking(filename, true)
    await expect(f.files.executeOffice(f.context, 'office.inspect', { path: 'lesson.docx' }, 'replacement-inspect')).rejects.toThrow('草稿已关闭')
    f.files.releaseRun(f.context.runId)
    expect((await f.files.executeOffice(f.context, 'office.inspect', { path: 'lesson.docx' }, 'fresh-inspect')).data)
      .toMatchObject({ inspection: { paragraphs: [{ text: 'Before' }] } })
    expect(inspectOfficeContent(await fs.readFile(filename), 'docx')).toMatchObject({ paragraphs: [{ text: 'Before' }] })
  }, 15_000)
  it('allows read-only inspection, forbids read-only writes and requires the existing outside-path grant', async () => {
    const f = await fixture(), readonly = { ...f.context, permission: 'read-only' as const }
    expect((await f.files.executeOffice(readonly, 'office.inspect', { path: 'lesson.docx' }, 'inspect-readonly')).data).toMatchObject({ writable: false, inspection: { format: 'docx' } })
    await expect(f.files.executeOffice(readonly, 'office.edit', { path: 'lesson.docx', content: editedContent }, 'edit-readonly')).rejects.toThrow('只读')
    await expect(f.files.executeOffice(readonly, 'office.create', { name: 'new.docx', content: { format: 'docx', blocks: [{ type: 'paragraph', text: 'New' }] } }, 'create-readonly')).rejects.toThrow('只读')
    const external = path.join(f.outside, 'external.docx')
    await expect(f.files.executeOffice(f.context, 'office.inspect', { path: external }, 'inspect-outside')).rejects.toThrow('工作空间外')
    const readGrant = { ...f.context, readOnlyRoots: [f.outside] }
    expect((await f.files.executeOffice(readGrant, 'office.inspect', { path: external }, 'inspect-granted')).data).toMatchObject({ writable: false })
    expect(await f.files.preflightOffice(readGrant, 'office.edit', { path: external, content: editedContent })).toEqual({ paths: [external], outside: true })
    await expect(f.files.executeOffice(readGrant, 'office.edit', { path: external, content: editedContent }, 'edit-outside-denied')).rejects.toThrow('明确批准')
    // A path approval never converts an explicit read-only root into a writer.
    await expect(f.files.executeOffice({ ...readGrant, approvedOutsidePaths: [external] }, 'office.edit', { path: external, content: editedContent }, 'protected-root')).rejects.toThrow('明确批准')
    const writeGrant = { ...f.context, runId: 'separate-approved-task', boundPaths: [external], approvedOutsidePaths: [external] }
    expect((await f.files.executeOffice(writeGrant, 'office.inspect', { path: external }, 'inspect-approved')).data).toMatchObject({ writable: true })
    expect((await f.files.executeOffice(writeGrant, 'office.edit', { path: external, content: editedContent }, 'edit-granted')).data).toMatchObject({ status: 'saved', saved: true })
    expect(f.host.registry.list()).toHaveLength(0)
    await expect(f.files.execute(f.context, 'file.open', { path: 'lesson.docx' }, 'binary-text-denied')).rejects.toThrow()
  })

  it('accepts a sha256 prefix only on a matching Office disk version', async () => {
    const { files, context, workspace, host } = await fixture()
    const file = '借展.xlsx', filename = path.join(workspace, file), target = { sheet: '底账', cell: 'A1' }
    const workbook = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [{ name: '底账', rows: [[12]] }] })
    await fs.writeFile(filename, workbook.bytes)
    const { data } = await files.executeOffice(context, 'office.inspect', { path: file, object: { format: 'xlsx', target } }, 'inspect')
    const version = (data as { binding: { fileVersion: string } }).binding.fileVersion
    const edit = (expectedVersion: string, value: number) => files.executeOffice(context, 'office.edit', {
      path: file, expectedVersion, content: { format: 'xlsx', edits: [{ ...target, value }] },
    }, 'edit-' + value)
    expect(version).toMatch(/^[a-f0-9]{64}$/)
    await expect(edit('sha256:' + '0'.repeat(64), 35)).rejects.toThrow('Office 文件版本已改变')
    expect((await edit('sha256:' + version, 17)).data).toMatchObject({ saved: true })
    await expect(edit('sha256:' + version, 36)).rejects.toThrow(/文件绑定已失效|版本已改变/)
    const office = new OfficeFileService(host)
    const { binding } = await office.edit(await office.bindWorking(filename, true),
      { operation: 'edit', format: 'xlsx', edits: [{ ...target, value: 22 }] }, { actor: 'human' })
    await expect(edit('sha256:' + binding.fileVersion, 37)).rejects.toThrow('Office 文件版本已改变')
    const sheet = (value: number) => ({ sheets: [{ cells: [{ cell: 'A1', value }] }] })
    expect(inspectOfficeContent(await office.readWorking(binding), 'xlsx')).toMatchObject(sheet(22))
    expect(inspectOfficeContent(await fs.readFile(filename), 'xlsx')).toMatchObject(sheet(17))
  }, 15_000)

  it('uses the per-run inspected binding for edits and never silently binds a later external draft', async () => {
    const f = await fixture(), filename = path.join(f.workspace, 'lesson.docx')
    await expect(f.files.executeOffice(f.context, 'office.edit', { path: 'lesson.docx', content: editedContent }, 'no-inspection')).rejects.toThrow('请先使用 office.inspect')
    const observed = await f.files.executeOffice(f.context, 'office.inspect', { path: 'lesson.docx' }, 'inspect-original')
    expect(observed.data).toMatchObject({ inspection: { paragraphs: [{ text: 'Before' }] } })
    const external = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: 'External draft' }] })
    await fs.writeFile(filename, external.bytes)
    await expect(f.files.executeOffice(f.context, 'office.edit', { path: 'lesson.docx', content: editedContent }, 'stale-inspection')).rejects.toThrow('磁盘文件已改变')
    expect(inspectOfficeContent(await fs.readFile(filename), 'docx')).toMatchObject({ paragraphs: [{ text: 'External draft' }] })
    await f.files.executeOffice(f.context, 'office.inspect', { path: 'lesson.docx' }, 'inspect-current')
    expect((await f.files.executeOffice(f.context, 'office.edit', { path: 'lesson.docx', content: editedContent }, 'edit-current')).data).toMatchObject({ status: 'saved', inspection: { paragraphs: [{ text: 'After' }] } })
    f.files.releaseRun(f.context.runId)
    await expect(f.files.executeOffice(f.context, 'office.edit', { path: 'lesson.docx', content: editedContent }, 'released-inspection')).rejects.toThrow('请先使用 office.inspect')
    const created = await f.files.executeOffice(f.context, 'office.create', { name: 'new.xlsx', content: { format: 'xlsx', sheets: [{ name: 'Data', rows: [[4, { formula: 'A1*2' }]] }] } }, 'create-content')
    expect(created.data).toMatchObject({ status: 'saved', calculation: { status: 'complete', values: [{ sheet: 'Data', cell: 'B1', value: 8 }] } })
    expect(f.host.registry.list()).toHaveLength(0)
  })

  it('passes the task stop barrier to the existing file.create final publication boundary', async () => {
    const f = await fixture(), entered = deferred(), release = deferred(), queued = deferred()
    const blocker = f.host.fileCoordinator.withFileOperation(async () => { entered.resolve(); await release.promise })
    await entered.promise
    const create = f.host.files.createFile.bind(f.host.files)
    vi.spyOn(f.host.files, 'createFile').mockImplementation((...args) => { queued.resolve(); return create(...args) })
    let stopped = false
    const pending = f.files.execute({ ...f.context, assertActive: () => { if (stopped) throw new Error('任务已停止') } }, 'file.create', { name: 'stopped.md' }, 'stopped-file-create')
    await queued.promise; stopped = true; release.resolve(); await blocker
    const result = await pending
    expect(result.data).toMatchObject({ operation: { status: 'failed', items: [{ error: { message: '任务已停止' } }] } })
    expect(await fs.readdir(f.workspace)).toEqual(['lesson.docx'])
    expect(f.host.registry.list()).toHaveLength(0)
  })
})
