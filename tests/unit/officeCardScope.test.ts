import { describe, expect, it } from 'vitest'
import { bindOfficeCardEdit, expandOfficeCardMatrix, expandOfficeCardReplacement, officeCardAuxiliaryAllowed, officeCardProposal, validateOfficeCardPath } from '../../src/main/workbench/execution/officeCardScope'
import { officeCardMutationSchema, officeContentSchemas } from '../../src/core/tools/OfficeContentTools'
import type { OfficeCardTarget } from '../../src/shared/workbench/fileContext'

const bind = (selection: NonNullable<OfficeCardTarget['selection']>) => ({
  path: 'workspace/selection.' + selection.format,
  bindingVersion: 1,
  fileVersion: 'office-draft:original',
  selection,
})

describe('Office AI card write scope', () => {
  it('allows reference reads and selection-bound edits without admitting other writers or preview actions', () => {
    for (const name of ['file.read', 'file.grep', 'view.observe', 'office.inspect', 'office.edit', 'office.deepEdit',
      'office.acceptCandidate', 'web.open', 'delegate.readonly', 'ask_user'])
      expect(officeCardAuxiliaryAllowed(name), name).toBe(true)
    for (const name of ['file.write', 'file.patch', 'file.save', 'document.export', 'office.save', 'office.create',
      'text.replace', 'programmatic.execute', 'local.run', 'compute.run', 'view.check', 'unregistered'])
      expect(officeCardAuxiliaryAllowed(name), name).toBe(false)
  })

  it('offers rectangular data only for a single Excel selection and resolves native values in row order', () => {
    const target = bind({ format: 'xlsx', sheet: 'Data', range: '$Z$8:$AB$9' })
    const multi = bind({ format: 'xlsx', sheet: 'Data', ranges: ['Z8:AB8', 'Z9:AB9'] })
    const definition = (card?: OfficeCardTarget) => officeCardMutationSchema('office.edit', 'xlsx', card?.selection)
    const ordinary = definition()
    expect(definition(target)).toHaveProperty('properties.content.anyOf.1.properties.edits.items.type', 'array')
    expect(definition(multi)).toEqual(ordinary)
    expect(definition()).toEqual(ordinary)
    const data = [['0012', true, null], [7, { formula: 'Z9+1' }, { time: '12:20' }]]
    const call = { name: 'office.edit', input: { path: target.path, preview: true, content: { format: 'xlsx', edits: data } } }
    expect(officeContentSchemas['office.edit'].safeParse(call.input).success).toBe(false)
    expect(() => expandOfficeCardMatrix(multi, call)).toThrow('矩形')
    const input = expandOfficeCardMatrix(target, call)!
    expect(input.preview).toBe(true)
    expect(input.content.edits).toEqual(['Z8', 'AA8', 'AB8', 'Z9', 'AA9', 'AB9'].map((cell, index) =>
      ({ sheet: 'Data', cell, value: data.flat()[index] })))
    const explicit = { ...call, input }
    expect(expandOfficeCardMatrix(target, explicit)).toBeUndefined()
    expect(bindOfficeCardEdit(target, explicit)).toBe(explicit)
    expect(officeCardProposal(target, explicit)).toContain('Data!AA9 → Z9+1')
  })
  it('never pads, truncates or redirects a matrix to a second location', () => {
    const target = bind({ format: 'xlsx', sheet: 'Current', ranges: ['B2:C3'] })
    const expand = (edits: unknown, more = {}) => expandOfficeCardMatrix(target, { name: 'office.edit',
      input: { path: target.path, content: { format: 'xlsx', edits, ...more } } })
    expect(() => expand([[1, 2]])).toThrow('2 行 2 列')
    expect(() => expand([[1, 2], [3]])).toThrow('2 行 2 列')
    expect(() => expand([[1, 2], [3, 4, 5]])).toThrow('2 行 2 列')
    expect(() => expand([[1, 2], [3, 4]], { sheet: 'Other' })).toThrow()
    expect(expand([[1, 2], [3, 4]])?.content.edits.at(-1)).toEqual({ sheet: 'Current', cell: 'C3', value: 4 })
  })
  it('checks every destination cell of a range copy and both written areas of a cut', () => {
    const target = bind({ format: 'xlsx', sheet: 'Data', range: 'C3:E6' })
    const edit = (mode: 'copy' | 'cut', sheet: string, range: string, targetCell: string, targetSheet = 'Data') => ({ name: 'office.edit', input: { path: target.path,
      content: { format: 'xlsx', edits: [{ type: 'rangeTransfer', mode, sheet, range, targetSheet, targetCell, sourceVersion: target.fileVersion }] } } })
    expect(() => bindOfficeCardEdit(target, edit('copy', 'Other', 'A1:B2', 'C3'))).not.toThrow()
    expect(() => bindOfficeCardEdit(target, edit('copy', 'Other', 'A1:C2', 'D3'))).toThrow('选区')
    expect(() => bindOfficeCardEdit(target, edit('copy', 'Data', 'C3', 'C3', 'Other'))).toThrow('选区')
    expect(() => bindOfficeCardEdit(target, edit('cut', 'Other', 'A1:B2', 'C3'))).toThrow('选区')
    expect(() => bindOfficeCardEdit(target, edit('cut', 'Data', 'C3:D3', 'C5'))).not.toThrow()
    expect(() => bindOfficeCardEdit(target, edit('cut', 'Data', 'B3:C3', 'C5'))).toThrow('选区')
  })
  it('keeps chart edits within the selected object when linked text may live on other slides', () => {
    const target = bind({ format: 'pptx', page: 0, part: 'ppt/slides/slide1.xml', shapeIds: ['5'] })
    const edit = (chartText?: boolean | 'linked') => ({ name: 'office.edit', input: { path: target.path,
      content: { format: 'pptx', chartText, edits: [{ type: 'chartValue', slide: 0, shapeId: '5', series: 0, point: 0, value: 8 }] } } })
    expect(() => bindOfficeCardEdit(target, edit('linked'))).toThrow('选区外的文字与备注')
    expect(() => bindOfficeCardEdit(target, edit(true))).not.toThrow()
    expect(() => bindOfficeCardEdit(target, edit())).not.toThrow()
  })
  it('allows native insertion inside the selected shape and rejects an insertion beside it', () => {
    const target = bind({ format: 'pptx', page: 0, part: 'ppt/slides/slide1.xml', shapeIds: ['1'] })
    const insert = (steps: { name: string; index: number }[]) => ({ name: 'office.deepEdit', input: { path: target.path, content: {
      format: 'pptx', target: { slide: 0, part: 'ppt/slides/slide1.xml', partVersion: 'a'.repeat(64), shapeId: '1' },
      edit: { path: steps, insert: 'after', xml: '<a:r><a:t>text</a:t></a:r>' },
    } } })
    expect(() => bindOfficeCardEdit(target, insert([{ name: 'p:txBody', index: 0 }]))).not.toThrow()
    expect(() => bindOfficeCardEdit(target, insert([]))).toThrow('选区外')
  })

  it('offers plain replacement text only for a bound Word text selection', () => {
    const selection = { format: 'docx' as const, start: { paragraph: 1, offset: 0 }, end: { paragraph: 1, offset: 5 } }
    const target = bind(selection)
    const call = { name: 'office.edit', input: { content: ' 句一\r\n句二。', preview: true } }
    const definition = (card?: OfficeCardTarget) => officeCardMutationSchema(call.name, 'docx', card?.selection)
    const original = definition()
    expect(definition(target)).toHaveProperty('properties.content.anyOf.2.type', 'string')
    expect(definition(target)?.required).toEqual(['content'])
    for (const other of [bind({ ...selection, wholeParagraphs: [1] }), bind({ ...selection, end: selection.start }),
      bind({ ...selection, end: { paragraph: 2, offset: 4 } })]) {
      expect(definition(other)).toEqual(original)
      expect(() => expandOfficeCardReplacement(other, call)).toThrow('段内选区')
    }
    expect(officeContentSchemas['office.edit'].safeParse(call.input).success).toBe(false)
    expect(expandOfficeCardReplacement(target, { ...call, name: 'office.inspect' })).toBeUndefined()
    const input = expandOfficeCardReplacement(target, call)!
    expect(input).toEqual({ path: target.path, preview: true, content: { format: 'docx', edits: [{
      type: 'replaceRange', start: selection.start, end: selection.end,
      paragraphs: [{ runs: [{ text: ' 句一' }] }, { runs: [{ text: '句二。' }] }],
    }] } })
    const explicit = { ...call, input }
    expect(expandOfficeCardReplacement(target, explicit)).toBeUndefined()
    expect(bindOfficeCardEdit(target, explicit)).toBe(explicit)
    expect(officeCardProposal(target, explicit)).toContain(' 句一\n句二。')
    const other = expandOfficeCardReplacement(target, { ...call, input: { ...call.input,
      path: 'workspace/another.docx', expectedVersion: 'other' } })!
    expect(other.expectedVersion).toBe('other')
    expect(() => validateOfficeCardPath(target, other.path)).toThrow('文件')
    expect(() => expandOfficeCardReplacement(target, { ...call, input: { ...call.input, start: selection.start } })).toThrow()
  })

  it('accepts a confined Word edit and rejects neighboring text', () => {
    const target = bind({ format: 'docx', start: { paragraph: 2, offset: 3 }, end: { paragraph: 2, offset: 8 } })
    const edit = (offset: number) => ({ name: 'office.edit', input: { path: target.path, content: { format: 'docx', edits: [{
      type: 'replaceRange', start: { paragraph: 2, offset }, end: { paragraph: 2, offset: 8 },
      paragraphs: [{ runs: [{ text: 'replacement' }] }],
    }] } } })
    expect(() => bindOfficeCardEdit(target, edit(3))).not.toThrow()
    expect(() => bindOfficeCardEdit(target, edit(2))).toThrow('选区')
    expect(() => validateOfficeCardPath(target, 'workspace/another.docx')).toThrow('文件')
  })

  it('confines Excel edits to selected cells on the selected sheet', () => {
    const target = bind({ format: 'xlsx', sheet: 'Data', range: 'AA2:AB3' })
    const edit = (sheet: string, cell: string) => ({ name: 'office.edit', input: {
      path: target.path, content: { format: 'xlsx', edits: [{ sheet, cell, value: 7 }] },
    } })
    expect(() => bindOfficeCardEdit(target, edit('Data', 'AB3'))).not.toThrow()
    expect(() => bindOfficeCardEdit(target, edit('Data', 'AC3'))).toThrow('选区')
    expect(() => bindOfficeCardEdit(target, edit('Other', 'AB3'))).toThrow('选区')
  })

  it('preserves the holes between disjoint Excel selections for values, ranges and native edits', () => {
    const target = bind({ format: 'xlsx', sheet: 'Data', ranges: ['A1:A3', '$C$1:$C$3'] })
    const edit = (edits: unknown[]) => ({ name: 'office.edit', input: { path: target.path, content: { format: 'xlsx', edits } } })
    expect(() => bindOfficeCardEdit(target, edit([{ sheet: 'Data', cell: 'A2', value: 3 }, { sheet: 'Data', cell: 'C2', value: 5 }]))).not.toThrow()
    expect(() => bindOfficeCardEdit(target, edit([{ sheet: 'Data', cell: 'B2', value: 4 }]))).toThrow('选区')
    expect(() => bindOfficeCardEdit(target, edit([{ type: 'rangeStyle', sheet: 'Data', range: 'A1:C3', style: { bold: true } }]))).toThrow('选区')
    expect(() => bindOfficeCardEdit(target, edit([{ type: 'rangeTransfer', mode: 'copy', sheet: 'Other', range: 'A1:C3', targetSheet: 'Data', targetCell: 'A1', sourceVersion: target.fileVersion }]))).toThrow('选区')
    const deep = (cell: string) => ({ name: 'office.deepEdit', input: { path: target.path, content: { format: 'xlsx', target: { sheet: 'Data', cell }, style: { numberFormat: '0.0' } } } })
    expect(() => bindOfficeCardEdit(target, deep('C2'))).not.toThrow()
    expect(() => bindOfficeCardEdit(target, deep('B2'))).toThrow('所选范围')
  })

  it('accepts a rectangle only when its entire area is covered by the selected union', () => {
    const edit = { name: 'office.edit', input: { path: 'workspace/selection.xlsx', content: { format: 'xlsx', edits: [
      { type: 'rangeStyle', sheet: 'Data', range: 'A1:C3', style: { bold: true } },
    ] } } }
    expect(() => bindOfficeCardEdit(bind({ format: 'xlsx', sheet: 'Data', ranges: ['A1:B3', 'C1:C3'] }), edit)).not.toThrow()
    expect(() => bindOfficeCardEdit(bind({ format: 'xlsx', sheet: 'Data', ranges: ['A1:C1', 'A3:C3', 'A2', 'C2'] }), edit)).toThrow('选区')
  })

  it('keeps PowerPoint table edits on the selected cells, including gaps and the owning table', () => {
    const part = 'ppt/slides/slide1.xml', partVersion = 'a'.repeat(64)
    const target = bind({ format: 'pptx', page: 0, part, shapeIds: ['7'], tableCells: [{ row: 0, column: 1 }, { row: 1, column: 0 }] })
    const table = { slide: 0, part, partVersion, shapeId: '7' }
    const cell = (row: number, column: number) => ({ ...table, type: 'tableCell', row, column, text: '新文字' })
    const edit = (...edits: unknown[]) => ({ name: 'office.edit', input: { path: target.path, content: { format: 'pptx', edits } } })
    expect(() => bindOfficeCardEdit(target, edit(cell(0, 1), cell(1, 0)))).not.toThrow()
    const short = { type: 'tableCell', slide: 0, shapeId: '7', row: 0, column: 1, text: 'short' }
    expect(() => bindOfficeCardEdit(target, edit(short))).not.toThrow()
    expect(() => bindOfficeCardEdit(target, edit(short), true)).toThrow('选区')
    expect(() => bindOfficeCardEdit(target, edit({ ...short, part, partVersion }), true)).not.toThrow()
    expect(() => bindOfficeCardEdit(target, edit({ ...short, slide: 1 }))).toThrow('选区')
    expect(() => bindOfficeCardEdit(target, edit({ ...short, part: 'ppt/slides/slide2.xml' }))).toThrow('选区')
    expect(officeCardProposal(target, edit(cell(1, 0)))).toContain('第 2 行第 1 列改为\n新文字')
    for (const invalid of [cell(0, 0), { ...cell(1, 0), shapeId: '8' }, { ...cell(0, 1), slide: 1 },
      { ...table, type: 'transform', width: 300 }]) {
      expect(() => bindOfficeCardEdit(target, edit(cell(0, 1), invalid))).toThrow('选区')
    }
    expect(() => bindOfficeCardEdit(target, { name: 'office.deepEdit', input: { path: target.path,
      content: { format: 'pptx', target: table, edit: { path: [], xml: null } } } })).toThrow('所选范围')
  })

  it('preserves PowerPoint text outside the captured substring', () => {
    const target = bind({ format: 'pptx', page: 1, part: 'ppt/slides/slide2.xml', shapeIds: ['5'],
      text: [{ paragraph: 0, run: 1, from: 7, to: 10, prefix: 'before ', suffix: ' after' }] })
    const edit = (text: string, shapeId = '5') => ({ name: 'office.edit', input: { path: target.path,
      content: { format: 'pptx', edits: [{ type: 'runText', slide: 1, part: 'ppt/slides/slide2.xml', partVersion: 'a'.repeat(64),
        shapeId, paragraph: 0, run: 1, text }] } } })
    expect(() => bindOfficeCardEdit(target, edit('before new after'))).not.toThrow()
    expect(() => bindOfficeCardEdit(target, edit('before new'))).toThrow('选区')
    expect(() => bindOfficeCardEdit(target, edit('before new after', '6'))).toThrow('选区')
  })

  it('allows range formatting within a cell selection and whole-paragraph layout without opening another write boundary', () => {
    const sheet = bind({ format: 'xlsx', sheet: 'Data', range: 'B2:D5' })
    const cellFormat = (range: string) => ({ name: 'office.edit', input: { path: sheet.path,
      content: { format: 'xlsx', edits: [{ type: 'rangeStyle', sheet: 'Data', range, style: { bold: true, numberFormat: '0.00%' } }] } } })
    expect(() => bindOfficeCardEdit(sheet, cellFormat('B2:C4'))).not.toThrow()
    expect(() => bindOfficeCardEdit(sheet, cellFormat('A2:C4'))).toThrow('选区')
    expect(() => bindOfficeCardEdit(sheet, { name: 'office.edit', input: { path: sheet.path,
      content: { format: 'xlsx', edits: [{ type: 'rowHidden', sheet: 'Data', row: 3, hidden: true }] } } })).toThrow('选区')
    const paragraph = bind({ format: 'docx', start: { paragraph: 1, offset: 0 }, end: { paragraph: 1, offset: 8 }, wholeParagraphs: [1] })
    const style = { name: 'office.edit', input: { path: paragraph.path,
      content: { format: 'docx', edits: [{ type: 'paragraphStyle', index: 1, style: { alignment: 'center', spaceAfter: 12 } }] } } }
    expect(() => bindOfficeCardEdit(paragraph, style)).not.toThrow()
    expect(() => bindOfficeCardEdit({ ...paragraph, selection: { format: 'docx', start: { paragraph: 1, offset: 0 }, end: { paragraph: 1, offset: 8 }, wholeParagraphs: [] } }, style)).toThrow('选区')
  })

  it('can replace text spanning multiple PowerPoint runs without writing a neighboring run', () => {
    const target = bind({ format: 'pptx', page: 0, part: 'ppt/slides/slide1.xml', shapeIds: ['1'], text: [
      { paragraph: 0, run: 0, from: 2, to: 5, prefix: 'A ', suffix: '' },
      { paragraph: 0, run: 1, from: 0, to: 3, prefix: '', suffix: ' Z' },
    ] })
    const edit = (secondRun: number) => ({ name: 'office.edit', input: { path: target.path, content: { format: 'pptx', edits: [
      { type: 'runText', slide: 0, part: 'ppt/slides/slide1.xml', partVersion: 'a'.repeat(64), shapeId: '1', paragraph: 0, run: 0, text: 'A new' },
      { type: 'runText', slide: 0, part: 'ppt/slides/slide1.xml', partVersion: 'a'.repeat(64), shapeId: '1', paragraph: 0, run: secondRun, text: ' Z' },
    ] } } })
    expect(() => bindOfficeCardEdit(target, edit(1))).not.toThrow()
    expect(() => bindOfficeCardEdit(target, edit(2))).toThrow('选区')
  })
})
