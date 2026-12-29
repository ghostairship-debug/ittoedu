// @vitest-environment node
import path from 'node:path'
import { DOMParser } from '@xmldom/xmldom'
import { expect, it, vi } from 'vitest'
import { NS, OfficePackage, replaceTextRange } from '../../src/main/workbench/office/officePackage'
import { createXlsx, editXlsx, inspectXlsx } from '../../src/main/workbench/office/xlsxContent'
import { MediaFilesService } from '../../src/main/workbench/mediaFiles/MediaFilesService'
import { LessonWorkspaceService } from '../../src/main/lessonWorkspace'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { findOfficeDraft, openOfficeDraft } from '../../src/main/workbench/office/OfficeDrafts'

it('replaceTextRange rejects negative bounds and ranges past the paragraph end', () => {
  const xml = new DOMParser().parseFromString(
    `<w:p xmlns:w="${NS.word}"><w:r><w:t>hello</w:t></w:r></w:p>`,
    'application/xml',
  )
  const p = xml.documentElement
  expect(() => replaceTextRange(p, NS.word, -1, 2, 'x')).toThrow('文本位置不存在')
  expect(() => replaceTextRange(p, NS.word, 0, -1, 'x')).toThrow('文本位置不存在')
  expect(() => replaceTextRange(p, NS.word, 3, 5, 'x')).toThrow('文本位置不存在')
  expect(p.textContent).toBe('hello')
  replaceTextRange(p, NS.word, 1, 3, 'a')
  expect(p.textContent).toBe('hao')
})

it('editXlsx rejects negative sheetMove and checks empty row overflow before mutating formulas', async () => {
  const bytes = await createXlsx({
    format: 'xlsx',
    operation: 'create',
    sheets: [
      { name: 'S1', rows: [['seed', 'x']] },
      { name: 'S2', rows: [['y']] },
    ],
  })
  const movePkg = new OfficePackage(bytes)
  expect(() => editXlsx(movePkg, { format: 'xlsx', operation: 'edit', edits: [{ type: 'sheetMove', sheet: 'S2', index: -1 }] }))
    .toThrow('工作表排序位置超出范围')

  const overflowPkg = new OfficePackage(bytes)
  const sheetXml = overflowPkg.xml('xl/worksheets/sheet1.xml')
  const firstCell = sheetXml.getElementsByTagNameNS(NS.sheet, 'c')[0]!
  while (firstCell.firstChild) firstCell.removeChild(firstCell.firstChild)
  firstCell.removeAttribute('t')
  const formula = sheetXml.createElementNS(NS.sheet, 'f')
  formula.textContent = 'B1'
  firstCell.appendChild(formula)
  const sheetData = sheetXml.getElementsByTagNameNS(NS.sheet, 'sheetData')[0]!
  const emptyTailRow = sheetXml.createElementNS(NS.sheet, 'row')
  emptyTailRow.setAttribute('r', '1048576')
  sheetData.appendChild(emptyTailRow)
  overflowPkg.write('xl/worksheets/sheet1.xml')
  expect(() => editXlsx(overflowPkg, {
    format: 'xlsx',
    operation: 'edit',
    edits: [{ type: 'insertRows', sheet: 'S1', index: 1, count: 1 }],
  })).toThrow('移出工作表边界')
  const afterFormula = overflowPkg.xml('xl/worksheets/sheet1.xml').getElementsByTagNameNS(NS.sheet, 'f')[0]!.textContent
  expect(afterFormula).toBe('B1')
  expect(inspectXlsx(overflowPkg).sheets[0]!.name).toBe('S1')
})

it('MediaFilesService releases cached image editor across Windows path case variants', () => {
  const service = new MediaFilesService({
    read: async () => new Uint8Array([1, 2, 3]),
    replace: async binding => binding,
  })
  const map = (service as unknown as { images: Map<string, { dispose(): void }> }).images
  const dispose = vi.fn()
  const base = path.resolve('demo.png')
  const normalized = process.platform === 'win32' ? base.toLowerCase() : base
  map.set(JSON.stringify([normalized, 'v1', 1]), { dispose })
  service.release({ path: process.platform === 'win32' ? base.toUpperCase() : base, fileVersion: 'v1', bindingVersion: 1 })
  expect(dispose).toHaveBeenCalledTimes(1)
  expect(map.size).toBe(0)
})

it('LessonWorkspaceService releases queue entries after completion', async () => {
  const service = new LessonWorkspaceService('D:/tmp-lesson-queue-test')
  const queues = (LessonWorkspaceService as unknown as { queues: Map<string, Promise<unknown>> }).queues
  const value = await (service as unknown as { serialize<T>(fn: () => Promise<T>): Promise<T> }).serialize(async () => 42)
  expect(value).toBe(42)
  await Promise.resolve()
  const resolved = path.resolve('D:/tmp-lesson-queue-test')
  const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved
  expect(queues.has(key)).toBe(false)
})

it('OfficeFileService.saveWorkingAs keeps draft open when saving back to the same path', async () => {
  const originalPath = path.resolve('same-office.xlsx')
  const savedPath = process.platform === 'win32' ? originalPath.toUpperCase() : originalPath
  const base = { path: originalPath, fileVersion: 'v1', bindingVersion: 1 }
  const savedBinding = { path: savedPath, fileVersion: 'v2', bindingVersion: 2 }
  const artifacts = {
    read: vi.fn(async () => new Uint8Array([1, 2, 3])),
    bind: vi.fn(async () => base),
    saveCopy: vi.fn(async () => savedBinding),
  }
  const service = new OfficeFileService({ artifacts, files: {} } as unknown as ConstructorParameters<typeof OfficeFileService>[0])
  const draft = openOfficeDraft(artifacts, base)
  const result = await service.saveWorkingAs(draft.binding, savedPath, undefined, async saved => saved)
  expect(result).toEqual(savedBinding)
  expect(findOfficeDraft(artifacts, savedBinding.path)).toBeDefined()
  expect(findOfficeDraft(artifacts, savedBinding.path)?.base.fileVersion).toBe('v2')
})
