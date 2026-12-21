// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createGlxBytes } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { projectModel } from '../helpers/glxOfficeSession'
import { workspaceEmbeddedWorkbooks } from '../../src/main/workbench/workspaceEmbeddedReferences'
import { WorkspaceFiles } from '../../src/main/workbench/WorkspaceFiles'
import { WorkspaceFilesDesktopService } from '../../src/main/workbench/workspaceFilesDesktopService'
import { createDocx } from '../../src/main/workbench/office/docxContent'
import { createPptx } from '../../src/main/workbench/office/pptxContent'
import { applyOfficeFields, inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { createXlsx } from '../../src/main/workbench/office/xlsxContent'
import { resourceContentSha256 } from '../../src/shared/resourceContent'

it('follows the exact workbook through saved GLX, Word and PPT once, excluding namesakes and pinned links', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'workspace-book-chain-'))
  const files = new WorkspaceFiles(), desktop = new WorkspaceFilesDesktopService(files)
  onTestFinished(async () => { desktop.dispose(); await rm(root, { recursive: true, force: true }) })
  const source = '年级组.glx', word = '通知.docx', slides = '家长会.pptx'
  const name = '统计.xlsx', sheet = '报名', cell = 'A1', title = '报名 23', commit = 'a'.repeat(40)
  const [book, doc, ppt] = await Promise.all([
    createXlsx({ format: 'xlsx', operation: 'create', sheets: [{ name: sheet, rows: [[23]] }] }),
    createDocx({ format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', heading: 'title', text: title }] }),
    createPptx({ format: 'pptx', operation: 'create', slides: [{ title }] }),
  ])
  const version = resourceContentSha256(book)
  const primary = '一班/' + name, second = '二班/' + name
  const model = projectModel({ [primary]: book, [second]: book }, { links: [],
    publicCells: [primary, second].map(path => ({ path, sheet, cells: [cell] })) })
  const [active, unrelated] = workspaceEmbeddedWorkbooks({ snapshot: () => modelToProjectData(model) })
  const peer = projectModel({ [primary]: book }, { links: [], publicCells: [{ path: primary, sheet, cells: [cell] }] })
  const [peerBook] = workspaceEmbeddedWorkbooks({ snapshot: () => modelToProjectData(peer) })
  const notice = (embedded: typeof active, pinned = false) => applyOfficeFields(doc, {
    type: 'bind', paragraphId: 'p0', start: 3, text: '23', value: '23', adoptedVersion: version,
    source: { path: embedded === peerBook ? '班级.glx' : source, embedded, sheet, cell, anchor: { sheet, cell, from: 0 },
      ...(pinned ? { mode: 'pinned', commit } as const : { mode: 'live' } as const) },
  }).bytes
  const current = notice(active)
  const deck = applyOfficeFields(ppt, {
    type: 'bind', paragraphId: inspectOfficeFields(ppt).paragraphs[0].id, start: 0, text: title, value: title,
    adoptedVersion: resourceContentSha256(current), source: { kind: 'docx', path: word, target: { kind: 'title' }, mode: 'manual' },
  }).bytes
  const save = (path: string, bytes: Uint8Array) => writeFile(join(root, path), bytes)
  await Promise.all([save(source, await createGlxBytes(model)), save('班级.glx', await createGlxBytes(peer)), save(word, current), save(slides, deck),
    save('同名表.docx', notice(unrelated)), save('上游已固定.docx', notice(peerBook)), save('字段已固定.docx', notice(active, true))])
  const { workspaceId, rootEntryId } = await desktop.authorizeRoot(root)
  const { entries } = await files.listChildren({ workspaceId, directoryEntryId: rootEntryId })
  const entry = entries.find(item => item.name === source)
  if (entry?.status !== 'accessible') throw new Error('未找到来源工程')
  const report = await desktop.operate({ type: 'workspace-links', workspaceId, request: { action: 'inspect', entryId: entry.entryId } })
  expect(report.skipped).toEqual([])
  expect(report.references).toHaveLength(3)
  expect(report.references).toEqual(expect.arrayContaining([
    expect.objectContaining({ destination: word, embedded: active, state: 'current' }),
    expect.objectContaining({ destination: '同名表.docx', embedded: unrelated, state: 'current' }),
    expect.objectContaining({ destination: '字段已固定.docx', mode: 'pinned', state: 'pinned' }),
  ]))
  expect(report.via).toEqual([{ source, document: word, project: slides, mode: 'manual' }])
}, 15_000)
