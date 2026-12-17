// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { createCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { WorkspaceFiles } from '../../src/main/workbench/WorkspaceFiles'
import { WorkspaceFilesDesktopService } from '../../src/main/workbench/workspaceFilesDesktopService'
import { createDocx } from '../../src/main/workbench/office/docxContent'
import { createPptx } from '../../src/main/workbench/office/pptxContent'
import { applyOfficeFields, inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { createXlsx } from '../../src/main/workbench/office/xlsxContent'
import type { WorkspaceSourceLink } from '../../src/shared/contracts/component-platform/project'
import { resourceContentSha256 } from '../../src/shared/resourceContent'

it('follows the exact workbook through a second GLX, Word and PPT once, excluding namesakes and pinned links', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'workspace-book-chain-'))
  const files = new WorkspaceFiles(), desktop = new WorkspaceFilesDesktopService(files)
  onTestFinished(async () => { desktop.dispose(); await rm(root, { recursive: true, force: true }) })
  const source = '年级组.glx', relay = '班级.glx', word = '通知.docx', slides = '家长会.pptx'
  const name = '统计.xlsx', sheet = '报名', cell = 'A1', title = '报名 23', commit = 'a'.repeat(40)
  const [book, doc, ppt] = await Promise.all([
    createXlsx({ format: 'xlsx', operation: 'create', sheets: [{ name: sheet, rows: [[23]] }] }),
    createDocx({ format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', heading: 'title', text: title }] }),
    createPptx({ format: 'pptx', operation: 'create', slides: [{ title }] }),
  ])
  const version = resourceContentSha256(book)
  function course() {
    const project = createBlankCourseProjectV10(), assets: Record<string, Uint8Array> = {}
    project.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
    function place(id: string, assetId: string, workspaceLink?: WorkspaceSourceLink) {
      assets[assetId] = book
      project.assets[assetId] ??= { id: assetId, filename: name, path: 'workbooks/' + assetId + '.xlsx', workbookVersion: version, workspaceLink }
      project.instances[id] = { id, definitionId: WEB_DEFINITION.id, data: { html: '<table><tr><td>23</td></tr></table>' },
        authoring: { workbook: { assetId, sheet, range: cell } } }
      project.instances[project.rootIds[0]].childIds!.push(id)
      return { projectId: project.id, assetId, name }
    }
    return { place, archive: () => createCourseProjectV10Archive({ project, resources: { assets, components: {} } }) }
  }
  const a = course(), b = course()
  const upstream = { path: source, embedded: a.place('table', 'original'), mode: 'live', version } as const
  const active = b.place('table', 'current', upstream)
  b.place('second-view', 'current')
  // Same filename, sheet, address and even bytes. Only the first asset follows the source.
  const unrelated = b.place('other', 'independent')
  const fixed = b.place('old', 'historical', { ...upstream, mode: 'pinned', commit })
  const notice = (embedded: typeof active, pinned = false) => applyOfficeFields(doc, {
    type: 'bind', paragraphId: 'p0', start: 3, text: '23', value: '23', adoptedVersion: version,
    source: { path: relay, embedded, sheet, cell, anchor: { sheet, cell, from: 0 },
      ...(pinned ? { mode: 'pinned', commit } as const : { mode: 'live' } as const) },
  }).bytes
  const current = notice(active)
  const deck = applyOfficeFields(ppt, {
    type: 'bind', paragraphId: inspectOfficeFields(ppt).paragraphs[0].id, start: 0, text: title, value: title,
    adoptedVersion: resourceContentSha256(current), source: { kind: 'docx', path: word, target: { kind: 'title' }, mode: 'manual' },
  }).bytes
  const save = (path: string, bytes: Uint8Array) => writeFile(join(root, path), bytes)
  await Promise.all([save(source, a.archive()), save(relay, b.archive()), save(word, current), save(slides, deck),
    save('同名表.docx', notice(unrelated)), save('上游已固定.docx', notice(fixed)), save('字段已固定.docx', notice(active, true))])
  const { workspaceId, rootEntryId } = await desktop.authorizeRoot(root)
  const { entries } = await files.listChildren({ workspaceId, directoryEntryId: rootEntryId })
  const entry = entries.find(item => item.name === source)
  if (entry?.status !== 'accessible') throw new Error('未找到来源工程')
  const report = await desktop.operate({ type: 'workspace-links', workspaceId, request: { action: 'inspect', entryId: entry.entryId } })
  expect(report.skipped).toEqual([])
  expect(report.via).toHaveLength(2)
  expect(report.via).toEqual(expect.arrayContaining([
    expect.objectContaining({ source, document: relay, project: word, mode: 'live' }),
    expect.objectContaining({ source, document: relay, intermediate: [word], project: slides, mode: 'manual' }),
  ]))
}, 15_000)
