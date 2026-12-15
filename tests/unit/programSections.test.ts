// @vitest-environment node
import { expect, it } from 'vitest'
import { programSections } from '../../src/renderer/course/programSections'
import { editGlxTrialFigure } from '../../src/renderer/documentFiles/html/glxTrialFigure'
import { HtmlSourceAnalysis } from '../../src/renderer/documentFiles/html/htmlSourceAnalysis'
import { insertTableFigure } from '../../src/renderer/documentFiles/html/htmlTableFigureSource'

it('indexes the main chapters in source order, retaining document-wide ordinals and inline text', () => {
  const items = programSections(`
    <header><h1>出行说明</h1></header><nav><h2>目录</h2></nav>
    <main>
      <h2 hidden>旧稿</h2><template><h2>模板</h2></template>
      <section id="try"><h2>试算一下</h2><p>拖动滑块</p></section>
      <section aria-labelledby="why"><h2 id="why">为什么不能平均？</h2><p>人数不同。</p></section>
      <h2>成行   <em>判断</em></h2><p>达到 <strong>70%</strong> 即可。</p>
      <script>document.write('<h2>脚本内容</h2>')</script>
      <h2>成行 判断</h2><div>第二个例子</div>
    </main>`)
  expect(items.map(i => i.title)).toEqual(['试算一下', '为什么不能平均？', '成行 判断', '成行 判断'])
  expect(items.map(i => i.location)).toEqual([
    { elementId: 'try', tag: 'section', index: 0 },
    { elementId: 'why', tag: 'h2', index: 3, text: '为什么不能平均？' },
    { tag: 'h2', index: 4, text: '成行 判断' },
    { tag: 'h2', index: 5, text: '成行 判断' },
  ])
  expect(items[2].texts).toEqual(['成行 判断', '达到 70% 即可。'])
  expect(new Set(items.map(i => i.id)).size).toBe(items.length)
  expect(items.slice(2).map(i => i.stable)).toEqual([false, false])
  expect(programSections('<section id="try"><h2>标题改过</h2></section>')[0].id).toBe(items[0].id)
  expect(programSections('<h2>前言</h2><h2>判断</h2>')[1].id).toBe(programSections('<h2>判断</h2>')[0].id)
})

it('keeps named regions without promoting individual controls, live messages, or script literals', () => {
  const items = programSections(`<main>
    <section aria-label="雨中的社区阅览室"><button id="note">便签</button></section>
    <section><h1>《雨天的十分钟》</h1><div id="story"></div><button id="back">回到上一步</button>
      <div id="status" role="status"></div></section>
    <script>const endings = ["结局一", "结局二"]</script></main>`)
  expect(items.map(i => i.title)).toEqual(['雨中的社区阅览室', '《雨天的十分钟》'])
  expect(items[0].location).toEqual({ tag: 'section', index: 0 })
  expect(items[0].texts).toEqual(['便签'])
  expect(items[1].texts).toEqual(['《雨天的十分钟》', '回到上一步'])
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
  const items = programSections('<iframe title="其他试算"></iframe><main><h2>动手试算</h2>' + frame + '<h2>结论</h2></main>')
  expect(items.map(i => i.kind)).toEqual(['section', 'trial', 'section'])
  expect(items[1]).toMatchObject({
    title: 'Excel 试算 · 乙班人数', detail: 'Excel 选区 H1:I4 · 输入 C3 · 原值 23 · 开场 24',
    location: { tag: 'iframe', index: 1 },
  })
  expect(items[1].texts).toContain('原表 · 合计 68.3%')
  expect(items[1].texts.join(' ')).not.toContain('合计 70.0%')
  expect(programSections(frame)[0].id).toBe(items[1].id)
  expect(programSections(frame + frame).map(i => i.stable)).toEqual([false, false])
  expect(programSections(trial)[0]).toMatchObject({ kind: 'trial', location: { tag: 'figure', index: 0 } })
})
