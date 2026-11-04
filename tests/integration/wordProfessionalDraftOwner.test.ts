// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'

it('keeps professional Word edits in one shared draft/history and writes original bytes only on explicit save', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'word-professional-draft-'))
  try {
    const filename = path.join(directory, 'professional.docx'), owner = path.join(directory, 'owner')
    const original = (await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: 'Link text' }, { type: 'paragraph', text: 'AI target' }] })).bytes
    await fs.writeFile(filename, original)
    const host = new DocumentHostService(owner), office = new OfficeFileService(host), binding = await office.bindWorking(filename, true)
    const human = await office.edit(binding, { format: 'docx', operation: 'edit', edits: [
      { type: 'textStyle', index: 0, from: 0, to: 4, style: { fontFamily: '宋体', fontSize: 16, color: '336699', strike: true } },
      { type: 'paragraphStyle', index: 0, style: { lineSpacing: 1.5, indentLeft: 24, list: 'bullet' } },
      { type: 'hyperlink', index: 0, from: 0, to: 4, url: 'https://example.com' },
      { type: 'insertTable', after: 1, rows: 2, columns: 2 },
      { type: 'tableColumnWidths', table: 0, widths: [62, 96] },
      { type: 'tableStructure', table: 0, action: 'mergeCells', row: 0, column: 0, columnCount: 2 },
      { type: 'pageSetup', section: 0, orientation: 'landscape', margins: { left: 18, right: 18 } },
      { type: 'sectionStory', section: 0, kind: 'header', variant: 'default', text: '年度执行计划' },
      { type: 'sectionStory', section: 0, kind: 'footer', variant: 'default', text: '工作台 ', pageNumber: true },
      { type: 'sectionColumns', section: 0, count: 2, space: 10, separator: true },
      { type: 'insertBreak', index: 1, offset: 3, kind: 'continuous' },
    ] }, { actor: 'human' })
    expect(await fs.readFile(filename)).toEqual(Buffer.from(original)); expect(office.isDraftDirty(filename)).toBe(true)
    expect((await office.history(human.binding)).undoDepth).toBe(1)
    const ai = await office.edit(human.binding, { format: 'docx', operation: 'edit', edits: [{ type: 'paragraph', index: 1, text: 'AI continuation' }] }, { actor: 'ai' })
    expect((await office.history(ai.binding)).undoDepth).toBe(2)
    expect((await office.history(ai.binding)).entries.map(entry => entry.actor)).toEqual(['human', 'ai'])
    const undoAi = await office.moveHistory(ai.binding, 'undo'), undoHuman = await office.moveHistory(undoAi.binding, 'undo')
    expect(await office.readWorking(undoHuman.binding)).toEqual(original)
    const redoHuman = await office.moveHistory(undoHuman.binding, 'redo'), redoAi = await office.moveHistory(redoHuman.binding, 'redo')
    expect(await fs.readFile(filename)).toEqual(Buffer.from(original))
    const saved = await office.saveWorking(redoAi.binding), cold = new OfficeFileService(new DocumentHostService(owner)), reopened = await cold.bindWorking(saved.path, true)
    const inspection = inspectOfficeContent(await cold.readWorking(reopened), 'docx')
    if (inspection.format !== 'docx') throw new Error('Expected Word')
    expect(inspection.paragraphs[0].style).toMatchObject({ list: 'bullet', indentLeft: 24, lineSpacing: 1.5 })
    expect(inspection.paragraphs[0].runs!.find(run => run.text === 'Link')).toMatchObject({ hyperlink: 'https://example.com', style: { fontFamily: '宋体', fontSize: 16, color: '336699', strike: true } })
    expect(inspection.paragraphs[1].text).toBe('AI continuation'); expect(inspection.sections![0].orientation).toBe('landscape')
    expect(inspection.sections![0].columns).toMatchObject({ count: 2, separator: true })
    expect(inspection.sections).toHaveLength(2); expect(inspection.sections![1].startType).toBe('continuous'); expect(inspection.paragraphs[2].text).toBe('target')
    const table = inspection.body!.find(block => block.type === 'table')!
    expect(table.type === 'table' && table.columnSizing?.widths).toEqual([62, 96.01])
    expect(inspection.sections![0].stories).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'header', variant: 'default', text: '年度执行计划' }), expect.objectContaining({ kind: 'footer', variant: 'default', text: '工作台 ', pageNumber: true })]))
    expect((await cold.history(reopened)).undoDepth).toBe(2)
  } finally { await fs.rm(directory, { recursive: true, force: true }) }
}, 30000)
