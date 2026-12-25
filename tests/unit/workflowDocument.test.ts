import { expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { prepareWorkflowDocument } from '../../src/main/workbench/office/workflowDocument'

function reopen(bytes: Uint8Array) {
  const view = inspectOfficeContent(bytes, 'docx')
  if (view.format !== 'docx') throw new Error('Expected a Word document')
  return view
}

it('accepts numeric cells from the author without rounding identifiers or changing the layout', async () => {
  const request = prepareWorkflowDocument().create('{"blocks":[{"type":"table","columnWeights":[2,1,1],'
    + '"rows":[["编号","金额","差额"],[12345678901234567890,19.00,-2],["007",0,41]]}]}')
  expect(request.blocks[0]).toMatchObject({ columnWeights: [2, 1, 1] })
  const view = reopen((await applyOfficeContent(undefined, request)).bytes)
  expect(view.tables[0].slice(1)).toEqual([['12345678901234567890', '19.00', '-2'], ['007', '0', '41']])
})

it('preserves table order, original number spellings, editable paragraphs and independently editable cells', async () => {
  const document = prepareWorkflowDocument('{"转运":[["编号","重量"],["001",12.300],["002",0]],'
    + '"档案":[{"标识":12345678901234567890,"公开":false},{"标识":"0001","备注":"=A1"}],"辅助":[["分类"],["东区"]]}')
  expect(document.instruction).toContain('{"source":"转运"}')
  expect(document.schema).toContain('001\t12.300')
  expect(document.schema).toContain('12345678901234567890\tfalse')
  const blocks = [{ type: 'paragraph', text: '点收记录', heading: 'title' }, { source: '档案' },
    { type: 'paragraph', text: '第二批', heading: 'heading1', pageBreakBefore: true }, { source: '转运' }]
  const request = document.create(JSON.stringify({ blocks }))
  const created = await applyOfficeContent(undefined, request)
  const before = reopen(created.bytes)
  expect(before.tables).toEqual([
    [['标识', '公开', '备注'], ['12345678901234567890', 'false', ''], ['0001', '', '=A1']],
    [['编号', '重量'], ['001', '12.300'], ['002', '0']],
  ])
  expect(before.paragraphs[0]).toMatchObject({ text: '点收记录', editable: true, style: { heading: 'Title' } })
  expect(before.paragraphs.find(p => p.text === '第二批')?.style?.pageBreakBefore).toBe(true)
  const edited = await applyOfficeContent(created.bytes, { format: 'docx', operation: 'edit', edits: [
    { type: 'paragraph', index: 0, text: '核收清单' },
    { type: 'tableCell', table: 0, row: 1, column: 2, text: '已签收' },
  ] })
  const after = reopen(edited.bytes)
  expect(after.paragraphs[0].text).toBe('核收清单')
  expect(after.tables[0][1]).toEqual(['12345678901234567890', 'false', '已签收'])
  expect(after.tables[1]).toEqual(before.tables[1])
  expect(document.create(JSON.stringify({ blocks }))).toEqual(request)
})

it('supports text-only requests, author tables and summaries with no automatic appendix', async () => {
  const document = prepareWorkflowDocument()
  expect(document.schema).toBe('')
  const text = [{ type: 'paragraph', text: '收件事宜' }]
  const plan = { blocks: [...text, { type: 'table', rows: [['时段', '负责人'], ['周日', '张三']] }] }
  const request = document.create('```json\n' + JSON.stringify(plan) + '\n```')
  const result = reopen((await applyOfficeContent(undefined, request)).bytes)
  expect(result.tables).toEqual([[['时段', '负责人'], ['周日', '张三']]])
  const records = prepareWorkflowDocument('[{"货号":"001","备注":null}]')
  expect(records.create('[{"type":"heading","level":"title","text":"交接单","alignment":"center"}]').blocks[0])
    .toMatchObject({ type: 'paragraph', heading: 'title', text: '交接单', alignment: 'center' })
  expect(records.create(JSON.stringify(text)).blocks).toHaveLength(1)
  expect(records.create('[{"source":"数据"}]').blocks[0]).toMatchObject({ rows: [expect.any(Array), ['001', '']] })
})

it('keeps material diagnostics separate from author errors and never interprets model code', () => {
  expect(() => prepareWorkflowDocument('  ')).toThrow(/文稿附件.*JSON/)
  expect(() => prepareWorkflowDocument('[{"a":{"nested":1}}]')).toThrow(/嵌套/)
  expect(() => prepareWorkflowDocument('[["列名"],["多","列"]]')).toThrow(/列数/)
  expect(() => prepareWorkflowDocument('[{"文字":"\\u0001"}]')).toThrow(/无损/)
  expect(() => prepareWorkflowDocument('[{"编号\\u0001":1}]')).toThrow(/无损/)
  const doc = prepareWorkflowDocument('[["编号"],["C1"]]')
  expect(() => doc.create('console.log("x")')).toThrow(/JSON/)
  expect(() => doc.create('{"blocks":[{"source":"未绑定"}]}')).toThrow(/原表/)
  expect(() => doc.create('{"blocks":[{"source":"数据","rows":[["覆盖"]]}]}')).toThrow(/同时指定/)
})
