// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { componentSurfaces, type CourseProjectV10 } from '../../src/shared/contracts/component-platform/project'

const source = path.resolve('docs/creative-production/works/blue-descent/delivery/深蓝之下.glx')
const guide = path.resolve('output/creation-speed-20261123/cases/亲子导览编辑稿.md')

// The fixed museum brief uses exactly these four columns. Establish the expected edits
// directly in the original native text frames; no product field discovery or table parser.
function expectedProject(original: CourseProjectV10, brief: string) {
  const expected = structuredClone(original)
  const pages = componentSurfaces(expected)
  const rows = [...brief.matchAll(/^\| (\d\d) \| [^|]* \| ([^|]*) \| ([^|]*) \|$/gm)]
  expect(rows).toHaveLength(21)
  expect(new Set(rows.map(row => row[1])).size).toBe(20)
  for (const [, pageNumber, before, after] of rows) {
    const page = pages[Number(pageNumber) - 1]!
    const texts = page.childIds.flatMap(id => {
      const data = expected.instances[id]!.data as { content?: { inlines?: { type: string; text: string }[] } }
      return data.content?.inlines ?? []
    })
    const matches = texts.filter(inline => inline.type === 'text' && inline.text === before!.replaceAll('\\n', '\n'))
    expect(matches, page.title).toHaveLength(1)
    matches[0]!.text = after!.replaceAll('\\n', '\n')
  }
  return expected
}

// The full-size creative deliverable and its dated brief are supplied by the benchmark.
it.skipIf(!existsSync(source) || !existsSync(guide))('applies the real twenty-page guide table from a file.open target and reports unresolved rows', async () => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-guide-table-'))
  const workspace = path.join(temporary, 'workspace')
  const runId = 'museum-guide'
  const host = new DocumentHostService(path.join(temporary, 'session'))
  try {
    await fs.mkdir(workspace)
    const copy = path.join(workspace, '海底寻食.glx')
    await fs.copyFile(source, copy)
    const tableFile = path.join(workspace, path.basename(guide))
    await fs.copyFile(guide, tableFile)
    const original = (await openCourseProjectV10Archive(await fs.readFile(source))).project
    const expected = expectedProject(original, (await fs.readFile(guide, 'utf8')).replaceAll('\r\n', '\n'))
    const grant = { runId, workspaceRoot: workspace, permission: 'workspace' as const }
    await host.tools.beginRun({ runId, actor: 'agent', documents: [], fileAccess: grant })
    const outcome = await host.agentFiles.execute(grant, 'file.open', { path: copy }, randomUUID())
    expect(outcome.opened?.writable).toBe(true)
    const { target, documentId } = await host.tools.completeOpenedDocument(runId, outcome.opened!, { selection: 'select' })
    const fillTable = (from: string) => host.tools.execute(runId, randomUUID(), { name: 'course.productivity',
      input: { target, request: { kind: 'fields', scope: 'course', table: { from,
        columns: { page: '页', original: '原文', replacement: '导览文案' }, lineBreak: '\\n' } } } })
    const outside = path.join(temporary, '未授权的表格.md')
    await fs.copyFile(tableFile, outside)
    const initial = await host.internalAPI.read(documentId)
    expect(await fillTable(outside)).toMatchObject({ kind: 'error', message: expect.stringMatching(/权限|工作空间外|授权/) })
    expect((await host.internalAPI.read(documentId)).revision).toBe(initial.revision)

    const result = await fillTable(path.basename(tableFile))
    expect(result, JSON.stringify(result)).toMatchObject({ kind: 'document-operation', result: { status: 'applied' },
      templateRows: { matched: 21, total: 21, issues: [] } })
    const saved = await host.saveToPath(documentId)
    expect(saved.undoDepth).toBe(initial.undoDepth + 1)
    const persisted = (await openCourseProjectV10Archive(await fs.readFile(copy))).project
    expected.revision = persisted.revision
    expect(persisted).toEqual(expected)
    expect((await openCourseProjectV10Archive(await fs.readFile(source))).project).toEqual(original)

    const partial = path.join(workspace, '追加勘误.md')
    await fs.writeFile(partial, [
      '| 页 | 原文 | 导览文案 |', '|---|---|---|',
      '| 01 | 海底寻食 | 海底寻食 · 亲子场 |',
      '| 18 | “动物停在喷口附近。” | 不猜测两处的目标 |',
      '| 19 | 母稿不存在的句子 | 也不应出现 |',
    ].join('\n'))
    const mixed = await fillTable(partial)
    expect(mixed, JSON.stringify(mixed)).toMatchObject({ kind: 'document-operation', result: { status: 'applied' },
      templateRows: { matched: 1, total: 3, issues: [
        { original: '“动物停在喷口附近。”', matches: 2, reason: expect.any(String) },
        { original: '母稿不存在的句子', matches: 0, reason: expect.any(String) },
      ] } })
    const latest = await host.internalAPI.read(documentId)
    if (latest.model.kind !== 'course-v10') throw new Error('Expected a native GLX')
    expect(latest.undoDepth).toBe(saved.undoDepth + 1)
    const heading = Object.values(expected.instances).find(item => {
      const data = item.data as { content?: { inlines?: { text: string }[] } }
      return data.content?.inlines?.[0]?.text === '海底寻食'
    })!
    const headingData = heading.data as { content: { inlines: { text: string }[] } }
    headingData.content.inlines[0]!.text = '海底寻食 · 亲子场'
    expected.revision = latest.model.project.revision
    expect(latest.model.project).toEqual(expected)
  } finally {
    await host.tools.stop(runId)
    await host.settleSaveObservations()
    await fs.rm(temporary, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 })
  }
}, 120_000)
