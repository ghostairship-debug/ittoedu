// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { patchHtmlAuthoringRecords, readHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { reconcileHtmlRewrite } from '../../src/shared/html/htmlRewrite'
import { HtmlSourceAnalysis } from '../../src/renderer/documentFiles/html/htmlSourceAnalysis'
import { chartTableField } from '../../src/renderer/glx/GlxBindingsHtml'
import type { EditorHit } from '../../src/renderer/glx/glxSourceEditing'
import { insertTableFigure, prepareTableFigure, refreshTableCells, sourceTables } from '../../src/renderer/documentFiles/html/htmlTableFigureSource'

const options = { category: 0, value: 1, headers: 1, reading: 2 }

it('locates the newly inserted figure beside the chosen table after adding cell ids', () => {
  const table = '<table><thead><tr><th>站点</th><th>数量</th></tr></thead>' +
    '<tbody><tr><td>甲</td><td>11</td></tr><tr><td>乙</td><td>37</td></tr></tbody></table>'
  const analysis = new HtmlSourceAnalysis('<body><figure>前图</figure>' + table + table + '<figure>后图</figure></body>')
  const { source, figureStart } = prepareTableFigure(analysis, sourceTables(analysis)[1], options)
  const figures = new HtmlSourceAnalysis(source).nodes.filter(node => node.name === 'figure')
  expect(figures).toHaveLength(3)
  expect(figures[1].address?.from).toBe(figureStart)
  expect(source.slice(0, figureStart).trimEnd()).toMatch(/<\/table>$/)
})

it('keeps the physical Excel column when a different column is hidden in a headerless selection', () => {
  const origin = { label: '原表', id: 'sheet', options: { ...options, headers: 0, reading: 1 },
    coordinates: { rows: [1, 2], columns: [1, 3] }, rows: [['甲', '88'], ['乙', '90']] }
  const source = insertTableFigure(new HtmlSourceAnalysis(''), { ...origin, headers: 0 }, origin.options, 'chosen')
  const analysis = new HtmlSourceAnalysis(source), table = sourceTables(analysis)[0]
  const hidden = refreshTableCells(analysis, table, origin, [['甲', '18'], ['乙', '20']], { rows: [1, 2], columns: [1, 2] })
  expect(hidden.conflicts).toEqual([expect.stringContaining('C 列已隐藏')])
  expect(hidden.source).toBe(source)
  const restored = refreshTableCells(analysis, table, origin, [['乙', '20', '91'], ['甲', '18', '89']], { rows: [1, 2], columns: [1, 2, 3] })
  expect(restored.rows).toEqual([['甲', '89'], ['乙', '91']])
})

it('preserves a cleared value even when another cell has identical source text and only a style or position override', () => {
  const origin = { label: '原表', id: 'sheet', options, rows: [['班级', '成绩'], ['甲', '60'], ['乙', '60']] }
  const source = '<table><thead><tr><th>班级</th><th>成绩</th></tr></thead><tbody>' +
    '<tr><td>甲</td><td data-cw-author-key="empty">60</td></tr>' +
    '<tr><td>乙</td><td data-cw-author-key="styled">60</td></tr></tbody></table>'
  const binding = (key: string) => ({ kind: 'dom' as const, path: [{ tag: 'td', index: 1, attributes: { 'data-cw-author-key': key } }], baseline: '60' })
  const styled = { style: { color: 'teal' }, geometry: { translateX: 8 } }
  const analysis = new HtmlSourceAnalysis(patchHtmlAuthoringRecords(source, {
    empty: { kind: 'text', binding: binding('empty'), overrides: { text: '' } },
    styled: { kind: 'text', binding: binding('styled'), overrides: styled },
  }))
  const update = refreshTableCells(analysis, sourceTables(analysis)[0], origin, [['班级', '成绩'], ['甲', '65'], ['乙', '71']])
  expect(update.conflicts).toEqual(['第 2 行第 2 列'])
  expect(update.rows).toEqual([['班级', '成绩'], ['甲', '60'], ['乙', '71']])
  const saved = reconcileHtmlRewrite(analysis.source, update.source).source
  expect(readHtmlAuthoringRecords(saved)).toEqual({})
  const page = new JSDOM(saved)
  try {
    const cells = page.window.document.querySelectorAll('tbody td:nth-child(2)')
    expect([...cells].map(cell => cell.textContent)).toEqual(['', '71'])
    expect((cells[1] as HTMLElement).style).toMatchObject({ color: 'teal', translate: '8px 0px' })
  } finally { page.window.close() }
})

it('refreshes the original visible Excel range without replacing a human edit, a heading or the script', () => {
  const origin = { label: '工作簿', id: 'sheet', options, rows: [['班级', '报名率'], ['甲', '60.0%'], ['乙', '68.3%']] }
  const source = insertTableFigure(new HtmlSourceAnalysis('<body><h1>说明</h1></body>'), { ...origin, headers: 1 }, options, 'sheet-data')
  const analysis = new HtmlSourceAnalysis(source.replace('说明', '新标题').replace('60.0%', '65.0%'))
  const table = sourceTables(analysis)[0]
  const result = refreshTableCells(analysis, table, origin, [['班级', '报名率'], ['甲', '62.0%'], ['乙', '70.0%']])
  expect(result.conflicts).toEqual(['第 2 行第 2 列'])
  expect(result.source).toBe(analysis.source.replace('68.3%', '70.0%'))
  expect(refreshTableCells(analysis, table, origin, [['班级', '报名率'], ['乙', '70.0%'], ['甲', '62.0%']])).toEqual(result)
})

it('matches repeated Excel sorts and column moves to the same web rows and highlighted reading', () => {
  const origin = { label: '报名', id: 'sheet', options, rows: [
    ['班级', '报名率', '备注'], ['甲', '60%', '西'], ['乙', '68.3%', '北'], ['丙', '55%', '南'],
  ] }
  const neighbour = '<table><tr><th>班级</th><th>报名率</th></tr><tr><td>乙</td><td>68.3%</td></tr></table>'
  const source = insertTableFigure(new HtmlSourceAnalysis(neighbour), { ...origin, headers: 1 }, options, 'chosen')
    .replace(/<tbody>([\s\S]*?)<\/tbody>/, (_, body: string) => {
      const [a, b, c] = body.split('\n')
      return '<tbody>' + [b, c, a].join('\n') + '</tbody>'
    })
    .replace('>60%</td>', '>65%</td>')
  const analysis = new HtmlSourceAnalysis(source)
  const first = refreshTableCells(analysis, sourceTables(analysis)[1], origin,
    [['备注', '班级', '报名率'], ['北 & 中', '乙', '70%'], ['西', '甲', '62%'], ['南', '丙', '56.5%']])
  expect(first.conflicts).toEqual(['第 4 行第 2 列'])
  expect(first.rows).toEqual([['班级', '报名率', '备注'], ['甲', '60%', '西'], ['乙', '70%', '北 & 中'], ['丙', '56.5%', '南']])
  const changed = new HtmlSourceAnalysis(first.source)
  const second = refreshTableCells(changed, sourceTables(changed)[1], { ...origin, rows: first.rows },
    [['报名率', '备注', '班级'], ['63%', '西区', '甲'], ['56.5%', '南', '丙'], ['72.25%', '北 & 中', '乙']])
  expect(second.conflicts).toEqual(['第 4 行第 2 列'])
  expect(second.source.startsWith(neighbour)).toBe(true)
  expect(sourceTables(new HtmlSourceAnalysis(second.source))[1].rows).toEqual([
    ['班级', '报名率', '备注'], ['乙', '72.25%', '北 & 中'], ['丙', '56.5%', '南'], ['甲', '65%', '西区'],
  ])
  const page = new JSDOM(second.source, { runScripts: 'dangerously' })
  try {
    expect(page.window.document.querySelector('output')?.textContent).toBe('乙  72.25%')
    expect(page.window.document.querySelector('[role=meter][aria-label="甲"]')?.getAttribute('aria-valuenow')).toBe('65')
  } finally { page.window.close() }
})

it('keeps ambiguous or renamed items and conflicting units local while refreshing independent values', () => {
  const origin = { label: '原表', id: 'sheet', options, rows: [
    ['班级', '报名率', '备注'], ['甲', '60%', '西'], ['甲', '50%', '东'], ['乙', '68%', '北'], ['丙', '55%', '南'], ['丁', '10%', '边'],
  ] }
  const analysis = new HtmlSourceAnalysis(insertTableFigure(new HtmlSourceAnalysis(''), { ...origin, headers: 1 }, options, 'chosen'))
  const table = sourceTables(analysis)[0]
  const result = refreshTableCells(analysis, table, origin, [
    ['班级', '报名率', '备注'], ['乙', '70%', '北'], ['甲', '52%', '东'], ['甲', '61%', '西'], ['新班', '59%', '南'], ['丁', '12', '边区'],
  ])
  expect(result.conflicts).toEqual(['分类“甲”重复', 'Excel中找不到分类“丙”', '第 6 行第 2 列数值或单位不一致'])
  expect(result.source).toBe(analysis.source.replace('>68%<', '>70%<').replace('>边<', '>边区<'))
  const repeatedHeader = refreshTableCells(analysis, table, origin, [
    ['班级', '报名率', '报名率'], ['甲', '52%', '53%'], ['甲', '61%', '62%'], ['乙', '70%', '80%'], ['丙', '55%', '56%'], ['丁', '10%', '11%'],
  ])
  expect(repeatedHeader.conflicts).toContain('表头“报名率”重复')
  expect(repeatedHeader.source).toBe(analysis.source)
})

it('does not write across a deleted cell even when the shifted cell has the same old value', () => {
  const origin = { label: '原表', id: 'sheet', options, rows: [['班级', '报名', '出席'], ['甲', '18', '18'], ['乙', '21', '20']] }
  const source = insertTableFigure(new HtmlSourceAnalysis(''), { ...origin, headers: 1 }, options, 'chosen')
    .replace(/<td[^>]*>18<\/td>/, '')
  const analysis = new HtmlSourceAnalysis(source)
  const result = refreshTableCells(analysis, sourceTables(analysis)[0], origin, [['班级', '报名', '出席'], ['乙', '22', '20'], ['甲', '19', '18']])
  expect(result.conflicts).toEqual(['第 2 行列数已变化'])
  expect(result.source).toBe(source.replace('>21<', '>22<'))
})

it('brings a visible range into the page as text and redraws it from the same editable cells', async () => {
  const source = insertTableFigure(new HtmlSourceAnalysis('<!doctype html><body><p>68.3%</p></body>'),
    { label: '选区', headers: 1, rows: [['班级', '报名率'], ['<i>甲</i>', '60.0%'], ['乙', '68.3%']] }, options)
  const page = new JSDOM(source, { runScripts: 'dangerously' })
  try {
    const document = page.window.document
    expect(document.querySelector('td')?.textContent).toBe('<i>甲</i>')
    expect(document.querySelector('i')).toBeNull()
    const target = document.querySelector('tbody tr:last-child')!
    target.querySelector('td:last-child')!.textContent = '70.0%'
    document.querySelector('tbody')!.prepend(target)
    await Promise.resolve()
    expect(document.querySelector('output')?.textContent).toContain('乙  70.0%')
    expect(document.querySelector('[role=meter]')?.getAttribute('aria-valuenow')).toBe('70')
    for (const meter of document.querySelectorAll('[role=meter]')) {
      const id = meter.getAttribute('aria-describedby')!
      const cell = document.getElementById(id)
      expect(cell?.textContent).toBe(meter.getAttribute('aria-valuetext'))
      const field = chartTableField('index.html', source, { readingIds: [id] } as EditorHit)
      expect(field?.replace('72%')).toContain('id="' + id + '"')
      expect(field?.replace('72%')).toContain('>72%</td>')
    }
    expect(document.querySelector('p')?.textContent).toBe('68.3%')
    target.querySelector('td:last-child')!.textContent = '待补'
    await Promise.resolve()
    expect(document.querySelectorAll('[role=meter]')).toHaveLength(0)
    expect(document.querySelector('figure')?.textContent).toContain('检查原表')
  } finally { page.window.close() }
})

it('links only the chosen ordinary table and leaves its neighbours and existing markup intact', () => {
  const first = '<table><tr><td>不变</td></tr></table>'
  const table = '<table class="data"><tr><th>场地</th><th>余量</th></tr><tr><td>西</td><td>-3</td></tr><tr><td>东</td><td><b>7</b></td></tr></table>'
  const analysis = new HtmlSourceAnalysis(first + table)
  const source = insertTableFigure(analysis, sourceTables(analysis)[1], options)
  expect(source.startsWith(first)).toBe(true)
  const page = new JSDOM(source, { runScripts: 'dangerously' })
  try {
    const document = page.window.document
    expect(document.querySelector('table.data b')?.textContent).toBe('7')
    expect(document.querySelector('table.data + figure output')?.textContent).toContain('东  7')
    expect([...document.querySelectorAll<HTMLElement>('[role=meter] > span')].map(s => s.style.width)).toEqual(['30%', '70%'])
  } finally { page.window.close() }
})

it('does not guess values for blank cells or convert a percentage and a plain number to the same unit', () => {
  for (const value of ['', '0.85']) {
    expect(() => insertTableFigure(new HtmlSourceAnalysis('<p>原须保留</p>'),
      { label: '选区', headers: 1, rows: [['班级', '报名率'], ['甲', '65%'], ['乙', value]] }, options)).toThrow('第 3 行第 2 列')
  }
})
