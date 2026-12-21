// @vitest-environment node
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { glxOfficeSession } from '../helpers/glxOfficeSession'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { operateWorkspaceOfficeLinks } from '../../src/main/workbench/office/workspaceOfficeLinks'
import { workspaceEmbeddedWorkbooks } from '../../src/main/workbench/workspaceEmbeddedReferences'
import type { FileArtifactBinding } from '../../src/shared/workbench/mediaFiles'
import type { WorkspaceOfficeLinksRequest } from '../../src/shared/workbench/workspaceOfficeLinks'

it('keeps a Word field aligned across same-name GLX workbook switches, insertion, refresh and undo', async () => {
  const sheet = '报名', first = '一班/人数.xlsx', second = '二班/人数.xlsx'
  const base = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create',
    sheets: [{ name: sheet, rows: [['班级', '人数'], ['乙', 23]] }] })
  const row = { type: 'insertRows', sheet, index: 2, count: 1 } as const
  const other = await applyOfficeContent(base.bytes, { format: 'xlsx', operation: 'edit',
    edits: [row, { sheet, cell: 'A2', value: '甲' }, { sheet, cell: 'B2', value: 19 }] })
  const scope = await glxOfficeSession({ [first]: base.bytes, [second]: other.bytes }, {
    links: [], publicCells: [first, second].map(path => ({ path, sheet, cells: ['B2'] })),
  })
  const { root, host } = scope
  const word = join(root, '通知.docx')
  const office = new OfficeFileService(host)
  const { workspaceId } = await host.files.registerRoot(root)
  const update = (binding: FileArtifactBinding, request: WorkspaceOfficeLinksRequest['request']) =>
    operateWorkspaceOfficeLinks(host.files, { type: 'workspace-office-links', workspaceId, binding, request }, office, join(root, 'versions'))

  await scope.edit(first, [row, { sheet, cell: 'A2', value: '甲' }, { sheet, cell: 'B2', value: 18 }])
  await scope.save('A.glx')
  const [primary, namesake] = workspaceEmbeddedWorkbooks(scope.session)
  const doc = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: '甲班18人' }] })
  await writeFile(word, doc.bytes)
  const origin = (embedded: typeof primary) => ({ path: 'A.glx', embedded, mode: 'live' as const, sheet, cell: 'B2' })
  let draft = await update(await office.bindWorking(word, true), {
    action: 'bind', paragraphId: 'p0', start: 2, text: '18', source: origin(primary),
  })
  function check(embedded: typeof primary, cell: string, count: number) {
    expect(draft.notices).toEqual([])
    expect(draft.inspection.fields).toMatchObject([{ source: { cell, embedded }, value: String(count) }])
    expect(draft.inspection.paragraphs[0].text).toBe('甲班' + count + '人')
  }
  check(primary, 'B2', 18)
  for (const embedded of [namesake, primary]) {
    draft = await update(draft.binding, { action: 'relink', id: draft.inspection.fields[0].id, source: origin(embedded) })
    check(embedded, 'B2', embedded === primary ? 18 : 19)
  }
  const refresh = async () => {
    await scope.save('A.glx')
    draft = await update(draft.binding, { action: 'refresh', changedPaths: ['A.glx'], liveOnly: true, observed: draft.observed })
  }
  await scope.edit(first, [row, { sheet, cell: 'B2', value: 99 }, { sheet, cell: 'B3', value: 20 }])
  await refresh()
  check(primary, 'B3', 20)
  await scope.history('undo')
  await refresh()
  check(primary, 'B2', 18)
}, 30000)
