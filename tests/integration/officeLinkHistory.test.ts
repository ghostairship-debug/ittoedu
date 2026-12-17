// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OfficeFileService, type OfficeFileContext } from '../../src/main/workbench/office/OfficeFileService'
import { inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { operateWorkspaceOfficeLinks } from '../../src/main/workbench/office/workspaceOfficeLinks'
import type { FileArtifactBinding } from '../../src/shared/workbench/mediaFiles'
import type { WorkspaceOfficeLinksRequest } from '../../src/shared/workbench/workspaceOfficeLinks'

const ai = { actor: 'ai', historyGroup: 'task-1', operationId: 'bind-1' } as const

async function fixture(format: 'docx' | 'pptx') {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'office-link-history-'))
  onTestFinished(async () => {
    if (path.dirname(path.resolve(home)) === path.resolve(os.tmpdir())) await fs.rm(home, { recursive: true, force: true })
  })
  const root = path.join(home, 'work')
  await fs.mkdir(root)
  const host = new DocumentHostService(path.join(home, 'cache')), office = new OfficeFileService(host)
  const { workspaceId } = await host.files.registerRoot(root)
  const file = path.join(root, '说明.' + format)
  const run = (binding: FileArtifactBinding, request: WorkspaceOfficeLinksRequest['request'],
    context?: OfficeFileContext & { sourceVersion?: string }) =>
    operateWorkspaceOfficeLinks(host.files, { type: 'workspace-office-links', workspaceId, binding, request },
      office, path.join(home, 'versions'), context)
  const { bytes } = await applyOfficeContent(undefined, format === 'docx'
    ? { format, operation: 'create', blocks: [{ type: 'paragraph', text: '已报名 18 人' }] }
    : { format, operation: 'create', slides: [{ title: '旧标题' }] })
  await fs.writeFile(file, bytes)
  const disk = async () => inspectOfficeFields(await fs.readFile(file))
  return { root, file, host, office, run, disk }
}

it('keeps the exact source observation, groups AI draft operations and keeps a human unlink independently undoable', async () => {
  const { root, file, office, run, disk } = await fixture('docx')
  const source = { path: '报名.xlsx', sheet: '名单', cell: 'A1', mode: 'live' } as const
  const book = async (count: number) => {
    const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
      sheets: [{ name: source.sheet, rows: [[count, 25]] }] })
    await fs.writeFile(path.join(root, source.path), bytes)
  }
  await book(20)
  const opened = await office.bindWorking(file, true)
  const sheet = { action: 'sheet', path: source.path } as const
  const first = await run(opened, sheet, ai)
  expect(first.sourceVersion).toBeTruthy()
  expect(first.officeResult).toMatchObject({ status: 'draft', applied: false, binding: opened })
  const paragraph = first.inspection.paragraphs.find(item => item.text === '已报名 18 人')!
  const request = { action: 'bind', source, paragraphId: paragraph.id, start: paragraph.text.indexOf('18'), text: '18' } as const
  await book(21)
  await expect(run(opened, request, { ...ai, sourceVersion: first.sourceVersion })).rejects.toThrow('来源已变化')
  const next = await run(opened, sheet, ai)
  const bound = await run(opened, request, { ...ai, sourceVersion: next.sourceVersion, expectedVersion: opened.fileVersion })
  expect(bound.officeResult).toMatchObject({ status: 'draft', applied: true, binding: bound.binding })
  expect(inspectOfficeFields(bound.officeResult!.observedBytes!).fields).toMatchObject([{ source, value: '21' }])
  const id = bound.inspection.fields[0].id
  const relinked = await run(bound.binding, { action: 'relink', id, source: { ...source, cell: 'B1', mode: 'manual' } },
    { ...ai, sourceVersion: next.sourceVersion, operationId: 'relink-2' })
  expect(relinked.inspection.fields).toMatchObject([{ id, value: '25' }])
  const unlink = { action: 'unlink', id } as const
  await expect(run(bound.binding, unlink, ai)).rejects.toThrow('草稿已更新')
  await expect(run(relinked.binding, unlink, { ...ai, expectedVersion: opened.fileVersion })).rejects.toThrow('版本已改变')
  const human = await run(relinked.binding, unlink)
  expect(human.officeResult).toBeUndefined()
  expect((await office.history(human.binding)).entries).toMatchObject([{ actor: 'ai', id: 'bind-1' }, { actor: 'human' }])
  const undo = await office.moveHistory(human.binding, 'undo')
  expect((await run(undo.binding, { action: 'inspect' })).inspection.fields).toMatchObject([{ id, value: '25' }])
  const original = await office.moveHistory(undo.binding, 'undo')
  expect((await run(original.binding, { action: 'inspect' })).inspection).toEqual(await disk())
  expect((await disk()).fields).toEqual([])
  await office.closeWorking(file, true)
  await expect(run(original.binding, request, ai)).rejects.toThrow('已关闭')
}, 30_000)

it('uses the ordinary physical writer for an observed PPT, checking cancellation before commit and never enabling background writes', async () => {
  const { root, file, office, host, run, disk } = await fixture('pptx')
  const source = { kind: 'docx', path: '通知.docx', target: { kind: 'title' }, mode: 'manual' } as const
  const word = async (text: string) => {
    const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'docx',
      blocks: [{ type: 'paragraph', heading: 'title', text }] })
    await fs.writeFile(path.join(root, source.path), bytes)
  }
  await word('家长通知')
  const binding = await office.bindWorking(file)
  const inspected = await run(binding, { action: 'word', path: source.path }, ai)
  expect(inspected.word).toContainEqual(expect.objectContaining({ target: source.target, value: '家长通知' }))
  expect(inspected.officeResult?.status).toBe('saved')
  const paragraph = inspected.inspection.paragraphs.find(item => item.text === '旧标题')!
  const request = { action: 'bind', source, paragraphId: paragraph.id, start: 0, text: paragraph.text } as const
  const context = { ...ai, sourceVersion: inspected.sourceVersion, expectedVersion: binding.fileVersion }
  await expect(run(binding, request)).rejects.toThrow('已关闭')
  let active = true
  const replace = host.artifacts.replace.bind(host.artifacts)
  const spy = vi.spyOn(host.artifacts, 'replace').mockImplementationOnce((...args) => { active = false; return replace(...args) })
  await expect(run(binding, request, { ...context, assertActive: () => { if (!active) throw new Error('任务已停止') } })).rejects.toThrow('任务已停止')
  spy.mockRestore()
  expect((await disk()).fields).toEqual([])
  const bound = await run(binding, request, context)
  expect(bound.officeResult).toMatchObject({ status: 'saved', binding: bound.binding })
  const id = bound.inspection.fields[0].id
  expect((await disk()).fields).toMatchObject([{ id, source, value: '家长通知' }])
  await word('周五出发')
  await expect(run(bound.binding, { action: 'refresh', id, liveOnly: true }, ai)).rejects.toThrow('明确选择')
  const updated = await run(bound.binding, { action: 'refresh', id }, { ...ai, operationId: 'refresh-2' })
  expect((await disk()).fields).toMatchObject([{ id, value: '周五出发' }])
  const same = await run(updated.binding, { action: 'refresh', id }, ai)
  expect(same.officeResult).toMatchObject({ binding: updated.binding, applied: false })
  expect((await office.history(same.binding)).entries).toMatchObject([{ id: 'bind-1', actor: 'ai' }])
  const undo = await office.moveHistory(same.binding, 'undo')
  expect(undo.status).toBe('saved')
  expect((await disk()).paragraphs.map(item => item.text)).toContain('旧标题')
}, 30_000)
