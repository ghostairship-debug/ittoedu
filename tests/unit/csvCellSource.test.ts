// @vitest-environment node
import { expect, it } from 'vitest'
import { csvCellEdit, csvCells, encodeTable, keepCsvFields } from '../../src/shared/html/csvCellSource'
import { inspectHtmlSource } from '../../src/shared/html/htmlSourceStructure'
import { applyHtmlSourceEdit } from '../../src/shared/html/htmlSourceEdits'

function edit(raw: string, escaped: boolean, path: number[], value: string) {
  const { from, to, text } = csvCellEdit(raw, escaped, path, value)
  return raw.slice(0, from) + text + raw.slice(to)
}

it('lets an explicitly chosen plain block receive one source field without treating scripts as data', () => {
  const src = '<script>run()</script><h1>手改标题</h1><script type="text/plain" id="表">id,状态\nX4,本机批注\nY1,未改</script>'
  const rows = inspectHtmlSource(src).data
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ name: '表', plain: true })
  const replace = (value: string) => applyHtmlSourceEdit(src, { type: 'data', target: rows[0]!.address, path: [1, 0], value })
  expect(replace('X,1')).toMatchObject({ ok: true, source: src.replace('X4,', '"X,1",') })
  expect(replace('</script>')).toMatchObject({ ok: false })
})

it('edits one source cell without rewriting the BOM, quotes, original line endings or other fields', () => {
  const raw = '\uFEFF号,名,名,\r\n001,"甲, ""乙""\r\n丙",  原样  ,\r\n,02\r\n'
  expect(csvCells(raw, false)).toEqual([
    ['号', '名', '名', ''], ['001', '甲, "乙"\r\n丙', '  原样  ', ''], ['', '02'],
  ])
  expect(csvCellEdit(raw, false, [0, 0], '编号')).toEqual({ from: 1, to: 2, text: '编号' })
  expect(edit(raw, false, [1, 1], '04')).toBe('\uFEFF号,名,名,\r\n001,"04",  原样  ,\r\n,02\r\n')
  expect(edit(raw, false, [1, 3], '甲,"乙"')).toBe(raw.replace(',\r\n,02', ',"甲,""乙"""\r\n,02'))
  expect(edit('号\n01', false, [1, 0], '')).toBe('号\n""')
})

it('replaces the table while retaining chosen fields, including an empty field and multiline notes', () => {
  const file = '\uFEFFid,备注\r\nA1,文件\r\nA2,"保留原格式"\r\nA3,新行'
  expect(keepCsvFields(file, new Map([['1,1', '老师,"甲"\n乙'], ['2,0', '']]))).toBe(
    '\uFEFFid,备注\r\nA1,"老师,""甲""\n乙"\r\n,"保留原格式"\r\nA3,新行')
})

it('addresses packed CR separators in source coordinates and reverses only the module escapes', () => {
  const raw = encodeTable('号,文\r\n01,"&lt; &#13; <\r\n乙"\r02,末')
  expect(csvCells(raw, true)).toEqual([['号', '文'], ['01', '&lt; &#13; <\r\n乙'], ['02', '末']])
  const value = '甲,"</script>"\r\n&'
  const changed = edit(raw, true, [2, 1], value)
  expect(changed).toBe(raw.slice(0, -1) + '"甲,""&lt;/script>""&#13;\n&amp;"')
  expect(csvCells(changed, true)[2]).toEqual(['02', value])
  expect(csvCells('&lt;,&#13;,&amp;', false)).toEqual([['&lt;', '&#13;', '&amp;']])
})

it('guards the real script boundary without rejecting ordinary markup in plain CSV', () => {
  const plain = (value: string) => edit('名,文\n01,原文', false, [1, 1], value)
  expect(plain('< & <!--注--> </scripture>')).toBe('名,文\n01,< & <!--注--> </scripture>')
  expect(() => plain('</ScRiPt >')).toThrow(/script/)
  expect(() => plain('<!--<script>')).toThrow(/script/)
})

it('reports ambiguous cells locally and never coerces the requested address or value', () => {
  expect(() => csvCells('号,文\n01,"未完', false)).toThrow(/第 2 行第 2 列.*未闭合/)
  expect(() => csvCellEdit('列\n"甲"乙', false, [1, 0], '新')).toThrow(/引号/)
  expect(() => csvCellEdit('01', false, ['0', 0], '新')).toThrow(/行号/)
  expect(() => csvCellEdit('01', false, [0, 0], 2)).toThrow(/文本/)
  expect(() => csvCellEdit('01', false, [0, 1], '新')).toThrow(/找不到/)
})
