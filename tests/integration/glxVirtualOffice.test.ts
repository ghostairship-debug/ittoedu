// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { extractOfficeFile } from '../../src/main/fileDialogs'
import { embeddedOffice } from '../../src/main/workbench/office/embeddedOffice'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { embeddedOfficeRequestSchema } from '../../src/shared/workbench/embeddedOffice'

const selected = vi.hoisted(() => ({ path: '' }))
vi.mock('electron', () => ({ dialog: { showSaveDialog: async () => ({ canceled: !selected.path, filePath: selected.path }) } }))

it('edits a virtual Word document and extracts an independently editable DOCX', async () => {
  const initial = await projectEmbeddedOffice({ id: 'notice', format: 'docx', name: '材料/通知.docx' })
  expect(initial.binding.path).toBe('glx:notice/通知.docx')
  const edit = embeddedOfficeRequestSchema.parse({ id: 'notice', format: 'docx', bytes: initial.bytes,
    expectedVersion: initial.binding.fileVersion,
    content: { format: 'docx', edits: [{ type: 'paragraph', index: 0, text: '周五出发' }] } })
  const adopted = await embeddedOffice(edit)
  expect(adopted.inspection).toMatchObject({ paragraphs: [{ text: '周五出发' }] })
  expect(adopted.history.undoDepth).toBe(0)
  await expect(projectEmbeddedOffice({ ...edit, bytes: adopted.bytes })).rejects.toThrow('已改变')
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'virtual-office-'))
  try {
    selected.path = path.join(directory, '通知')
    expect(await extractOfficeFile({} as never, 'docx', '通知.docx', adopted.bytes)).toBe(true)
    const restored = await fs.readFile(selected.path + '.docx')
    const changed = await applyOfficeContent(restored, { format: 'docx', operation: 'edit',
      edits: [{ type: 'paragraph', index: 0, text: '周六出发' }] })
    expect(inspectOfficeContent(changed.bytes, 'docx')).toMatchObject({ paragraphs: [{ text: '周六出发' }] })
    expect(inspectOfficeContent(adopted.bytes, 'docx')).toMatchObject({ paragraphs: [{ text: '周五出发' }] })
  } finally { await fs.rm(directory, { recursive: true, force: true }) }
}, 30000)

it('accepts both a PowerPoint object edit and the editor’s whole-file revision without losing a second slide', async () => {
  const source = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create',
    slides: [{ title: '第一站' }, { title: '第二站' }] })
  const input = { id: 'slides', format: 'pptx' as const, bytes: source.bytes }
  const original = await projectEmbeddedOffice(input)
  if (original.inspection.format !== 'pptx') throw new Error('需要 PPTX')
  const slide = original.inspection.slides[0]
  const target = { slide: 0, part: slide.part, partVersion: slide.partVersion, shapeId: slide.shapes.find(s => s.text === '第一站')!.shapeId }
  const moved = await projectEmbeddedOffice({ ...input, expectedVersion: original.binding.fileVersion,
    content: { format: 'pptx', edits: [{ ...target, type: 'transform', x: 112 }] } })
  const committed = await embeddedOffice({ ...input, expectedVersion: original.binding.fileVersion, replacement: moved.bytes })
  expect(committed.inspection).toMatchObject({ slides: [
    { shapes: expect.arrayContaining([expect.objectContaining({ text: '第一站', frame: expect.objectContaining({ x: 112 }) })]) },
    { shapes: expect.arrayContaining([expect.objectContaining({ text: '第二站' })]) },
  ] })
  expect(committed.binding.fileVersion).toBe(moved.binding.fileVersion)
  const blank = await projectEmbeddedOffice({ id: 'blank', format: 'pptx' })
  expect(blank.inspection).toMatchObject({ slides: [expect.objectContaining({ index: 0 })] })
}, 30000)
