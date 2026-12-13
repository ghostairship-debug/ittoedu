// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { officeCreateContentSchema } from '../../src/shared/workbench/officeFiles'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'

function inspect(bytes: Uint8Array) {
  const result = inspectOfficeContent(bytes, 'docx')
  if (result.format !== 'docx') throw new Error('Expected Word')
  return result
}

async function create(blocks: unknown[]) {
  const request = officeCreateContentSchema.parse({ format: 'docx', page: { fitOnePage: true }, blocks })
  return (await applyOfficeContent(undefined, { ...request, operation: 'create' })).bytes
}

describe('Editable Word flows', () => {
  it('closes a loop at the original stop, places the spur beside its junction and allows local edits to repeated distances', async () => {
    const bytes = await create([{
      type: 'flow', loop: true, bidirectional: true,
      steps: ['入口', '石屏', { text: '松亭', branch: { text: '小瀑布', label: '200 米' } }, '鹿坡'],
      labels: ['400 米', '450 米', '300 米', '450 米'],
    }, { type: 'paragraph', text: '沿路情况', writingLines: 2 }])
    const result = inspect(bytes)
    expect(result.tables[0]).toEqual([
      ['入口', '←─ 400 米 ─→', '石屏', '', ''],
      ['↑\n450 米\n↓', '', '↑\n450 米\n↓', '', ''],
      ['鹿坡', '←─ 300 米 ─→', '松亭', '←─ 200 米 ─→', '小瀑布'],
    ])
    const map = result.body![0]
    if (map.type !== 'table') throw new Error('Expected an editable table')
    expect(map.columnSizing?.editable).toBe(true)
    expect(map.minRowHeightsMm).toEqual([0, 0, 0])
    expect(map.cellProperties![2][4]).toMatchObject({ fill: '000000', verticalAlign: 'center' })
    const edit = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [
      { type: 'paragraph', index: map.rows[1][0][1], text: '0.45 公里' },
      { type: 'tableCell', table: map.index, row: 2, column: 4, text: '小瀑布（尽头）' },
    ] })
    const after = inspect(edit.bytes)
    expect(after.tables[0][1][0]).toBe('↑\n0.45 公里\n↓')
    expect(after.tables[0][1][2]).toBe('↑\n450 米\n↓')
    expect(after.tables[0][2][4]).toBe('小瀑布（尽头）')
    expect(after.paragraphs[map.rows[2][4][0]].style).toMatchObject({ alignment: 'center', bold: true, color: 'FFFFFF' })
    expect(after.tables[1]).toEqual([[''], ['']])
  })

  it('aligns a one-way branch under its step and separates adjacent Word tables', async () => {
    const result = inspect(await create([
      { type: 'table', rows: [['日期']] },
      { type: 'flow', steps: ['取样', { text: '复核', branch: { label: '有误', text: '重取' } }, '入库'], labels: ['', '通过'] },
      { type: 'table', rows: [['结果', '']] },
    ]))
    expect(result.body!.map(block => block.type)).toEqual(['table', 'paragraph', 'table', 'paragraph', 'table'])
    expect(result.tables[1]).toEqual([
      ['取样', '→', '复核', '通过 →', '入库'],
      ['', '', '有误\n↓', '', ''],
      ['', '', '重取', '', ''],
    ])
    const record = result.body![4]
    if (record.type !== 'table') throw new Error('Expected a separate record sheet')
    expect(record.minRowHeightsMm![0]).toBeGreaterThan(14)
  })
})
