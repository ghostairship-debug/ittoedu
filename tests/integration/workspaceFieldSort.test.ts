// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { applyOfficeFields, inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { operateWorkspaceOfficeLinks } from '../../src/main/workbench/office/workspaceOfficeLinks'
import { resourceContentSha256 } from '../../src/shared/resourceContent'

it('keeps a Word field on the same student after sorting the linked workbook, saving and reopening', async () => {
  const home = await mkdtemp(join(tmpdir(), 'field-sort-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const root = join(home, 'workspace'), storage = join(home, 'cache')
  await mkdir(root)
  const path = 'scores.xlsx', file = join(root, path), letter = join(root, 'letter.docx'), sheet = 'Scores'
  const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: sheet, rows: [['Student', 'Score'], ['Tom', 85], ['May', 98]] }] })
  const doc = await applyOfficeContent(undefined, { operation: 'create', format: 'docx',
    blocks: [{ type: 'paragraph', text: 'Tom 85' }] })
  const paragraphId = inspectOfficeFields(doc.bytes).paragraphs[0].id
  const linked = applyOfficeFields(doc.bytes, { type: 'bind', paragraphId, start: 4, text: '85', value: '85',
    adoptedVersion: resourceContentSha256(bytes), source: { path, sheet, cell: 'B2', mode: 'live' } })
  await writeFile(file, bytes)
  await writeFile(letter, linked.bytes)
  const office = new OfficeFileService(new DocumentHostService(storage))
  const edited = await office.edit(await office.bindWorking(file, true), { format: 'xlsx', operation: 'edit', edits: [
    { type: 'sortRange', sheet, range: 'A1:B3', column: 2, direction: 'desc', header: true },
    { sheet, cell: 'B3', value: 87 },
  ] })
  await office.saveWorking(edited.binding)
  const host = new DocumentHostService(storage), reopened = new OfficeFileService(host)
  const { workspaceId } = await host.files.registerRoot(root)
  const binding = await reopened.bindWorking(letter, true)
  const moved = await operateWorkspaceOfficeLinks(host.files, { type: 'workspace-office-links', workspaceId, binding,
    request: { action: 'refresh', liveOnly: true } }, reopened, join(home, 'versions'))
  await reopened.saveWorking(moved.binding)
  const saved = inspectOfficeFields(await readFile(letter))
  expect(saved.paragraphs[0].text).toBe('Tom 87')
  expect(saved.fields[0].source).toMatchObject({ sheet, cell: 'B3' })
}, 30000)
