// @vitest-environment node
import { expect, it } from 'vitest'
import { indexHtmlElements } from '../../src/shared/html/htmlSourceScanner'
import { renamedProgramHeading } from '../../src/shared/html/programHeadings'
import { editGlxTrialFigure, readGlxTrialFigure } from '../../src/renderer/documentFiles/html/glxTrialFigure'
import { HtmlSourceAnalysis } from '../../src/renderer/documentFiles/html/htmlSourceAnalysis'
import { insertTableFigure } from '../../src/renderer/documentFiles/html/htmlTableFigureSource'

it('indexes actual main sections in source order and keeps heading renames unambiguous through inline markup', () => {
  const html = `<!doctype html><html><body>
    <header><h1>出行说明</h1></header><nav><h2>目录</h2></nav>
    <main>
      <h2 hidden>旧稿</h2><template><h2>模板</h2></template>
      <section id="try"><h2>试算一下</h2><p>拖动滑块</p></section>
      <section aria-labelledby="why"><h2 id="why">为什么不能平均？</h2><p>人数不同。</p></section>
      <section><h2>成行   <em>判断</em></h2><p>达到 <strong>70%</strong> 即可。</p></section>
      <script>document.write('<section id="fake"><h2>脚本内容</h2></section>')</script>
      <section><h2>成行 判断</h2><div>第二个例子</div></section>
    </main></body></html>`
  const { sections, sectionsAmbiguous } = indexHtmlElements(html)
  expect(sectionsAmbiguous).toBe(false)
  expect(sections.map(section => [section.order, section.id])).toEqual([[0, 'try'], [1, null], [2, null], [3, null]])
  const parts = sections.map(({ full }) => html.slice(full.start, full.end))
  expect(parts[0]).toContain('<h2>试算一下</h2>')
  expect(parts[1]).toContain('aria-labelledby="why"')
  expect(parts[2]).toContain('达到 <strong>70%</strong> 即可。')
  expect(parts[3]).toContain('第二个例子')
  const rename = (before: string, after: string) => {
    const start = html.indexOf(before)
    return renamedProgramHeading(html, html.replace(before, after), { start, end: start + before.length })
  }
  expect(rename('试算一下', '动手试算')).toEqual({ from: '试算一下', to: '动手试算' })
  expect(rename('试算一下', '成行 判断')).toEqual({ from: '试算一下', to: null })
  expect(rename('判断', '要求')).toEqual({ from: '成行 判断', to: null })
  expect(rename('脚本内容', '误改')).toBeUndefined()
  expect(rename('人数不同。', '条件不同。')).toBeUndefined()
})

it('keeps named regions without promoting individual controls, live messages, or script literals', () => {
  const html = `<body><main>
    <section aria-label="雨中的社区阅览室"><button id="note">便签</button></section>
    <section><h1>《雨天的十分钟》</h1><div id="story"></div><button id="back">回到上一步</button>
      <div id="status" role="status"></div></section>
    <script>const endings = ["结局一", "结局二"]</script></main></body>`
  const analysis = new HtmlSourceAnalysis(html)
  const items = analysis.nodes.filter(node => node.name === 'section')
  expect(items).toHaveLength(2)
  expect(items[0].attributes['aria-label']).toBe('雨中的社区阅览室')
  expect(items[1].children.map(child => child.name)).toEqual(['h1', 'div', 'button', 'div'])
  expect(analysis.nodes.filter(node => node.kind === 'text').map(node => node.value))
    .toEqual(['便签', '《雨天的十分钟》', '回到上一步'])
  const index = indexHtmlElements(html, analysis.scan.tokens)
  expect(index.sections.map(({ full }) => full.start)).toEqual(items.map(item => item.address!.from))
  expect(indexHtmlElements(html.replace('<main>', '<section>导语</section><main>')).sectionsAmbiguous).toBe(true)
})

it('indexes the actual Excel source rows and distinguishes the saved opening value from the original input', () => {
  const trial = insertTableFigure(new HtmlSourceAnalysis('<body></body>'), {
    label: '报名.xlsx', headers: 1, coordinates: { rows: [1, 2, 3, 4], columns: [8, 9] },
    rows: [['班级', '暂缓'], ['甲班', '90.0%'], ['乙班', '57.5%'], ['合计', '68.3%']],
  }, { category: 0, value: 1, reading: 3, headers: 1, readerInputLabel: '乙班人数' }, 'rates', {
    input: 'C3', minimum: 23, maximum: 24, original: 23,
    cells: [
      { cell: 'I1', values: ['暂缓', '成行'] },
      { cell: 'I3', values: ['57.5%', '60.0%'] },
      { cell: 'I4', values: ['68.3%', '70.0%'] },
    ],
  })
  const saved = editGlxTrialFigure(trial, '', 'rates', { value: 24 })
  const frame = '<iframe srcdoc="' + saved.replaceAll('&', '&amp;').replaceAll('"', '&quot;') + '"></iframe>'
  const html = '<iframe title="其他试算"></iframe><main><h2>动手试算</h2>' + frame + '<h2>结论</h2></main>'
  const original = readGlxTrialFigure(trial, '')!
  expect(original).toMatchObject({ id: 'rates', label: '乙班人数', source: 'Excel 选区 H1:I4', input: 'C3', original: 23, value: 23 })
  expect(readGlxTrialFigure(html, '')).toEqual({ ...original, value: 24 })
  expect(readGlxTrialFigure(html, 'pending:1:trial')).toEqual({ ...original, value: 24 })
  const duplicate = frame + frame
  expect(readGlxTrialFigure(duplicate, '')).toBeUndefined()
  expect(() => editGlxTrialFigure(duplicate, '', 'rates', { value: 23 })).toThrow()
  const changed = editGlxTrialFigure(duplicate, 'pending:1:second', 'rates', { value: 23 })
  expect(readGlxTrialFigure(changed, 'pending:0:first')?.value).toBe(24)
  expect(readGlxTrialFigure(changed, 'key:second')).toEqual(original)
  expect(saved).toContain('68.3%')
})
