import { expect, it } from 'vitest'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { inspectPptx } from '../../src/main/workbench/office/pptxContent'
import { inspectXlsx } from '../../src/main/workbench/office/xlsxContent'
import { officeCreateContentSchema } from '../../src/shared/workbench/officeFiles'

const chartNs = 'http://schemas.openxmlformats.org/drawingml/2006/chart'

it.each(['月', undefined])('keeps blank chart categories aligned with the original rows with categoryHeader=%s', async categoryHeader => {
  const categories = ['', '二月']
  const { bytes } = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [
    { title: '报名', chart: { type: 'line', categoryHeader, categories, series: [{ name: '人数', values: [5, 7] }] } },
  ] })
  const file = new OfficePackage(bytes)
  const chart = inspectPptx(file).slides[0].shapes.find(shape => shape.chart)!.chart!
  expect(chart.series[0].categories).toEqual(categories)
  const book = new OfficePackage(file.parts[chart.embeddedWorkbook!])
  const cells = inspectXlsx(book).sheets[0].cells
  expect(Object.fromEntries(cells.map(c => [c.cell, c.value]))).toEqual({
    A1: categoryHeader ?? '', B1: '人数', A2: '', B2: 5, A3: '二月', B3: 7,
  })
})

it('preserves original category and series headers in each embedded chart workbook without adding a category', async () => {
  const categoryHeader = '站点 <名称> & "编号" 🌿'
  const categories = ['桥西 & 东', '北苑 <南>']
  const series = [{ name: 'X-Axis <接单>', values: [2, 3] }, { name: '到场 & 完成', values: [4, 7] }]
  const content = officeCreateContentSchema.parse({ format: 'pptx', slides: [
    { title: '沿用空表头', chart: { type: 'column', categories, series: [{ name: '人数', values: [0, 4] }] } },
    { title: '对照' },
    { title: '站点统计', chart: { type: 'line', categoryHeader, categories, series } },
    { title: '另一张表', chart: { type: 'bar', categoryHeader: '分区', categories, series: [{ name: '回访', values: [0, 3] }] } },
  ] })
  const { bytes } = await applyOfficeContent(undefined, { ...content, operation: 'create' })
  const file = new OfficePackage(bytes)
  const pages = inspectPptx(file).slides
  function reopen(page: number) {
    const chart = pages[page].shapes.find(s => s.chart)!.chart!
    const book = new OfficePackage(file.parts[chart.embeddedWorkbook!])
    const cells = inspectXlsx(book).sheets[0].cells
    return { chart, book, values: Object.fromEntries(cells.map(c => [c.cell, c.value])) }
  }
  expect(reopen(0).values).toMatchObject({ A1: '', B1: '人数', B2: 0 })
  const { chart, book, values } = reopen(2)
  expect(values).toMatchObject({ A1: categoryHeader, B1: series[0].name, C1: series[1].name, A2: categories[0], A3: categories[1] })
  expect(descendants(book.xml('xl/tables/table1.xml'), NS.sheet, 'tableColumn').map(c => c.getAttribute('name')))
    .toEqual([categoryHeader, ...series.map(s => s.name)])
  expect(chart.series.map(s => ({ name: s.name, categories: s.categories, values: s.values.map(p => p.value) })))
    .toEqual(series.map(s => ({ ...s, categories })))
  expect(reopen(3).values).toMatchObject({ A1: '分区', B1: '回访', B2: 0 })
})

it('keeps a native full-bleed illustration visible and protects fixed text only where lines cross', async () => {
  const labels = [
    { text: '“我头一趟是抓着那块亮的，\n后来我拿它当终点。”', x: 52, y: 44, w: 690, h: 108, size: 27 },
    { text: '小满 · 现场手记原话', x: 54, y: 159, w: 430, h: 29, size: 16 },
    { text: '让银把手留在身后，\n把第一圈带回家。', x: 52, y: 380, w: 570, h: 88, size: 30 },
  ]
  const svg = `<svg viewBox="0 0 960 540">
    <rect width="960" height="540" fill="#101C2B"/>
    <rect y="342" width="960" height="198" fill="#17465A"/>
    <path d="M0 394 L960 394" stroke="#F4F1E8" stroke-width="4"/>
    <path d="M90 168 L90 260 Q90 300 130 300 L540 300 Q578 300 578 265 L578 190"
      fill="none" stroke="#B66B42" stroke-width="18"/>
    <circle cx="560" cy="207" r="34" fill="none" stroke="#F6A64A" stroke-width="3"/>
  </svg>`
  const { bytes } = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create',
    design: { background: '101C2B' }, slides: [{ title: '把那一圈留给第一次来的人', artPosition: 'bleed', svg, labels }],
  })
  const [page] = inspectPptx(new OfficePackage(bytes)).slides
  const byName = (name: string) => page.shapes.find(s => s.name === name)!
  const heading = byName('title'), ring = byName('sketch-5').frame!
  expect(heading.textStyle?.fontSize).toBeGreaterThanOrEqual(40)
  expect(heading.frame!.x > ring.x + ring.width || heading.frame!.y + heading.frame!.height < ring.y).toBe(true)
  expect(byName('backdrop')).toBeUndefined()
  const patches = page.shapes.filter(s => s.name.startsWith('backdrop-label-'))
  expect(patches.map(s => s.fill)).toEqual(['101C2B', '17465A'])
  const rule = byName('sketch-3').frame!, mask = patches[1].frame!
  expect(mask.y).toBeLessThanOrEqual(rule.y)
  expect(mask.y + mask.height).toBeGreaterThanOrEqual(rule.y + rule.height)
  expect(mask.width).toBeLessThan(labels[2].w)
  labels.forEach(({ x, y, w, h, text }, i) => {
    expect(byName(`annotation-${i+1}`)).toMatchObject({ text, frame: { x, y, width: w, height: h } })
  })
})

it('keeps a large illustration opposite the title and native data, with room below for longer explanations', async () => {
  const sketch = [{ points: [[6, 18], [17, 12], [28, 20], [95, 19], [90, 83], [30, 84]], fill: '49638A' }]
  const title = '两项组合，望远镜搭配覆盖最多'
  const body = ['推荐：月面 + 搭望远镜｜106 人', '月面 + 认星座｜94 人　　认星座 + 搭望远镜｜96 人',
    '比较票数最高的两项（月面 + 认星座）：推荐多照顾 12 人。', '算法：两项覆盖 = 两项票数相加 − 两项交集。']
  const { bytes } = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [
    { title, body: body.slice(0, 1), sketch, artPosition: 'left' },
    { title, body, sketch, artPosition: 'right',
      highlights: [{ label: '推荐覆盖', value: '106 人' }, { label: '比高票数组合多', value: '12 人' }],
      chart: { type: 'bar', categories: ['月面 + 认星座', '月面 + 搭望远镜', '认星座 + 搭望远镜'],
        series: [{ name: '覆盖孩子（人）', values: [94, 106, 96] }] } },
  ] })
  const [cover, data] = inspectPptx(new OfficePackage(bytes)).slides
  const left = cover.shapes.find(s => s.name === 'sketch-1')!.frame!
  const right = data.shapes.find(s => s.name === 'sketch-1')!.frame!
  expect(left.width).toBeGreaterThan(330)
  expect(right.width).toBeGreaterThan(260)
  for (const s of cover.shapes.filter(s => s.text)) expect(s.frame!.x).toBeGreaterThan(left.x + left.width)
  for (const s of data.shapes.filter(s => s.chart || (s.text && s.name !== 'body'))) {
    expect(s.frame!.x + s.frame!.width).toBeLessThan(right.x)
  }
  const graph = data.shapes.find(s => s.chart)!
  const copy = data.shapes.find(s => s.name === 'body')!
  expect(copy.paragraphs).toEqual(body)
  expect(copy.textStyle?.fontSize).toBeGreaterThanOrEqual(20)
  expect(copy.frame!.y).toBeGreaterThan(Math.max(graph.frame!.y + graph.frame!.height, right.y + right.height))
  expect(graph.chart?.embeddedWorkbook).toBeTruthy()
})

it('crops a full-bleed sketch proportionally behind the copy, retaining the source shapes for editing', async () => {
  const sketch = [{ points: [[0, 0], [100, 0], [100, 100], [0, 100]], fill: '49638A' }]
  const { bytes } = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [
    { title: '星空夜只留两项', sketch, artPosition: 'bleed', notes: '每个孩子只算一次。' },
    { title: '', sketch, artPosition: 'bleed' },
  ] })
  const [page, image] = inspectPptx(new OfficePackage(bytes)).slides
  expect(page.shapes.map(s => s.name)).toEqual(['sketch-1', 'backdrop', 'title'])
  expect(image.shapes.map(s => s.name)).toEqual(['sketch-1'])
  const art = page.shapes[0]
  expect(art.frame).toMatchObject({ x: 0, y: -210, width: 960, height: 960 })
  expect(art.frame).toEqual(image.shapes[0].frame)
  const { bytes: updated } = await applyOfficeContent(bytes, { format: 'pptx', operation: 'edit', edits: [
    { type: 'shapeStyle', slide: 0, shapeId: art.shapeId, part: page.part, partVersion: page.partVersion, fill: '77DFD4' },
  ] })
  const reopened = inspectPptx(new OfficePackage(updated)).slides[0]
  expect(reopened.shapes[0]).toMatchObject({ frame: art.frame, fill: '77DFD4' })
  expect(reopened.shapes[2].text).toBe(page.shapes[2].text)
  expect(reopened.notes).toBe(page.notes)
})

it('places editable freeform strokes beside the title without shrinking or covering the data chart', async () => {
  const sketch = [
    { points: [[6, 22], [32, 2], [55, 20], [94, 15]], dots: 1.2, width: .6 },
    { points: [[38, 2], [33, 8], [34, 15], [45, 18], [38, 10]], fill: '#F4C96B', smooth: true },
  ]
  const data = { title: '剩余名额，如何分配到每一组？', body: ['每人只算一次。'], notes: '指向表内记录。',
    chart: { type: 'column' as const, categories: ['甲', '乙'], series: [{ name: '人数', values: [7, 10] }] } }
  const { bytes } = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [
    { title: '一幅星图', body: ['谁先找到北方？'], sketch }, { ...data, sketch }, data,
  ] })
  const pkg = new OfficePackage(bytes)
  const [cover, page, original] = inspectPptx(pkg).slides
  const drawing = page.shapes.filter(s => s.name.startsWith('sketch-'))
  expect(drawing).toHaveLength(6)
  const graph = page.shapes.find(s => s.chart)!
  expect(graph.frame).toEqual(original.shapes.find(s => s.chart)?.frame)
  const heading = page.shapes.find(s => s.name === 'title')!
  for (const stroke of drawing) {
    expect(stroke.frame!.x).toBeGreaterThan(heading.frame!.x + heading.frame!.width)
    expect(stroke.frame!.y + stroke.frame!.height).toBeLessThan(graph.frame!.y)
    expect(stroke.editable).toEqual(expect.arrayContaining(['transform', 'shapeStyle']))
  }
  expect(cover.shapes.find(s => s.name === 'sketch-1')!.frame!.width).toBeGreaterThan(drawing[0].frame!.width)
  const moon = drawing.find(s => s.name === 'sketch-2')!
  const saved = await applyOfficeContent(bytes, { format: 'pptx', operation: 'edit', edits: [
    { type: 'shapeStyle', slide: 1, shapeId: moon.shapeId, part: page.part, partVersion: page.partVersion, fill: '77DFD4' },
  ] })
  const next = new OfficePackage(saved.bytes)
  const reopened = inspectPptx(next).slides[1]
  expect(descendants(next.xml(page.part), NS.drawing, 'cubicBezTo')).toHaveLength(5)
  expect(reopened.shapes.find(s => s.shapeId === moon.shapeId)?.fill).toBe('77DFD4')
  expect(reopened.shapes.find(s => s.chart)?.chart?.series).toEqual(graph.chart!.series)
  expect(reopened.notes).toBe(data.notes)
})

it('keeps the question, compared values, commentary and notes independently editable', async () => {
  const content = officeCreateContentSchema.parse({
    format: 'pptx', design: { background: '#102F3A', accent: 'F8BD43', fontFace: 'Microsoft YaHei' },
    slides: [
      { title: '两支温度计', body: ['猜一猜，午夜哪里更冷？'] },
      { title: '午夜温度', highlights: [{ label: '山脚', value: '7 ℃' }, { label: '山腰', value: '11 ℃' }],
        body: ['按地点读数。', '这只是一次观察。'], notes: '等两组都回答再翻页。', design: { accent: 'F7CB7B' } },
      { title: '' },
    ],
  })
  const created = await applyOfficeContent(undefined, { ...content, operation: 'create' })
  const file = new OfficePackage(created.bytes)
  const [first, page, blank] = inspectPptx(file).slides
  const [a, b] = page.shapes.filter(s => s.name.startsWith('highlight-'))
  expect(blank.shapes).toHaveLength(0)
  expect(first.shapes.find(s => s.name === 'accent')?.fill).toBe('F8BD43')
  const background = descendants(file.xml(page.part), NS.slide, 'bg')[0]
  expect(descendants(background, NS.drawing, 'srgbClr')[0].getAttribute('val')).toBe('102F3A')
  expect(a.textStyle).toMatchObject({ color: 'F7CB7B', fontFamily: 'Microsoft YaHei' })
  expect(a.textStyle?.fontSize).toBe(b.textStyle?.fontSize)
  expect(a.frame!.y).toBe(b.frame!.y)
  expect(a.frame!.x + a.frame!.width).toBeLessThan(b.frame!.x)
  const edited = await applyOfficeContent(created.bytes, { format: 'pptx', operation: 'edit', edits: [
    { slide: 1, shapeId: a.shapeId, text: '6 ℃' }, { slide: 1, shape: 'body', paragraph: 1, text: '次日复查。' },
  ] })
  const reopened = inspectPptx(new OfficePackage(edited.bytes)).slides[1]
  expect(reopened.notes).toBe(page.notes)
  expect(reopened.shapes.find(s => s.shapeId === a.shapeId)).toMatchObject({ text: '6 ℃', frame: a.frame, textStyle: a.textStyle })
  expect(reopened.shapes.find(s => s.shapeId === b.shapeId)?.text).toBe('11 ℃')
  expect(reopened.shapes.find(s => s.name === 'body')?.paragraphs).toEqual(['按地点读数。', '次日复查。'])
})

it('shares space between a tall sketch, key figures and a short plot, but gives many categories the full row', async () => {
  const body = ['推荐：月面 + 搭望远镜｜106 人', '月面 + 认星座｜94 人　　认星座 + 搭望远镜｜96 人',
    '比较票数最高的两项（月面 + 认星座）：推荐多照顾 12 人。', '算法：两项覆盖 = 两项票数相加 − 两项交集。']
  const { bytes } = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [
    { title: '两项组合，望远镜搭配覆盖最多', body,
      highlights: [{ label: '推荐覆盖', value: '106 人' }, { label: '比高票数组合多', value: '12 人' }],
      sketch: [{ points: [[6, 18], [17, 12], [28, 20], [95, 19]] }, { points: [[10, 82], [20, 75], [30, 84], [90, 83]] }],
      chart: { type: 'bar', categories: ['月面 + 认星座', '月面 + 搭望远镜', '认星座 + 搭望远镜'],
        series: [{ name: '覆盖孩子（人）', values: [94, 106, 96] }] } },
    { title: '七个任务，逐次对照', body: ['计时口径：点“确认” → 屏幕显示排号｜单位：秒', '每个任务两版各测一次；保留全部记录，包括新版任务4的 22 秒。'],
      chart: { type: 'column', dataLabels: true, categories: Array.from({ length: 7 }, (_, i) => '任务' + (i + 1)),
        series: [{ name: '旧版', values: [4, 5, 4, 6, 6, 5, 5] }, { name: '新版', values: [3, 3, 4, 22, 3, 4, 3] }] } },
  ] })
  const file = new OfficePackage(bytes)
  const [illustrated, wide] = inspectPptx(file).slides
  const graph = illustrated.shapes.find(s => s.chart)!, full = wide.shapes.find(s => s.chart)!
  const copy = illustrated.shapes.find(s => s.name === 'body')!
  expect(copy.textStyle?.fontSize).toBeGreaterThanOrEqual(20)
  expect(copy.paragraphs).toEqual(body)
  expect(copy.frame!.y).toBeGreaterThan(graph.frame!.y + graph.frame!.height)
  expect(full.frame!.width).toBeGreaterThan(graph.frame!.width * 1.5)
  const [first, last] = illustrated.shapes.filter(s => s.name.startsWith('sketch-')).map(s => s.frame!)
  expect(last.y + last.height - first.y).toBeGreaterThan(140)
  expect(first.x + first.width).toBeLessThan(graph.frame!.x)
  expect(last.y + last.height).toBeLessThan(copy.frame!.y)
  const chart = file.xml(graph.chart!.part)
  expect(descendants(chart, chartNs, 'legend')).toHaveLength(0)
  expect(descendants(chart, chartNs, 'title')[0].textContent).toContain('覆盖孩子（人）')
  expect(descendants(chart, chartNs, 'majorGridlines')).toHaveLength(0)
  expect(descendants(descendants(chart, chartNs, 'catAx')[0], chartNs, 'orientation')[0].getAttribute('val')).toBe('maxMin')
  expect(descendants(file.xml(full.chart!.part), chartNs, 'legend')).toHaveLength(1)
})

it('fits long Chinese copy around a native chart without rewriting paragraphs or rounding labels', async () => {
  const title = '把同一夜里不同位置的温度画成折线，比较日落后山脚和山腰的温度下降幅度是否相同'
  const body = ['观察范围仅限这一天，比较时要同时核对地点与时间。', '用最高温减最低温，能说明一天内的变化吗？']
  const chart = { type: 'line' as const, categories: ['日落', '午夜'], series: [{ name: '山脚（℃）', values: [18, 7.5] }], dataLabels: true }
  const { bytes } = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [
    { title, body, highlights: [{ value: '10.5 ℃' }], chart }, { title: '山脚气温', chart: { ...chart, dataLabels: false } },
  ] })
  const file = new OfficePackage(bytes)
  const [page, wide] = inspectPptx(file).slides
  const heading = page.shapes.find(s => s.name === 'title')!, copy = page.shapes.find(s => s.name === 'body')!
  const graph = page.shapes.find(s => s.chart)!, full = wide.shapes.find(s => s.chart)!
  expect(heading.text).toBe(title)
  expect(copy.paragraphs).toEqual(body)
  expect(heading.frame!.y + heading.frame!.height).toBeLessThan(graph.frame!.y)
  expect(copy.frame!.x + copy.frame!.width).toBeLessThan(graph.frame!.x)
  expect(full.frame!.width).toBeGreaterThan(graph.frame!.width)
  expect(descendants(file.xml(graph.chart!.part), chartNs, 'showVal').some(node => node.getAttribute('val') === '1')).toBe(true)
  expect(descendants(file.xml(full.chart!.part), chartNs, 'showVal').every(node => node.getAttribute('val') === '0')).toBe(true)
  const labels = descendants(file.xml(graph.chart!.part), chartNs, 'dLbls')[0]
  expect(descendants(labels, chartNs, 'numFmt')[0].getAttribute('formatCode')).toBe('General')
})

it('anchors single-sign bar charts at zero and releases only software-owned bounds after crossing zero', async () => {
  const { bytes } = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides:
    [[96, 97], [-51, -48], [0, 0], [96, 97], [96, 97]].map((values, i) => ({
      title: '两次观察', chart: { type: i === 1 ? 'bar' : 'column', categories: ['甲', '乙'], series: [{ name: '读数', values }] },
    })),
  })
  const file = new OfficePackage(bytes)
  function scales(pkg: OfficePackage) {
    return inspectPptx(pkg).slides.map(slide => {
      const chart = slide.shapes.find(s => s.chart)!.chart!
      return children(descendants(pkg.xml(chart.part), chartNs, 'valAx')[0], chartNs, 'scaling')[0]
    })
  }
  const axes = scales(file)
  const bounds = (scale: Element) => ['min', 'max'].map(key => children(scale, chartNs, key)[0]?.getAttribute('val'))
  expect(axes.slice(0, 3).map(bounds)).toEqual([['0', undefined], [undefined, '0'], ['0', undefined]])
  // One manually changed scale and one external chart with an explicit zero.
  children(axes[3], chartNs, 'min')[0].setAttribute('val', '-40')
  axes[4].removeChild(children(axes[4], chartNs, 'extLst')[0])
  for (const axis of axes.slice(3)) file.write(inspectPptx(file).slides[axes.indexOf(axis)].shapes.find(s => s.chart)!.chart!.part)
  const input = file.save()
  const slides = inspectPptx(new OfficePackage(input)).slides
  const edits = slides.map(({ part, partVersion, shapes }, slide) => {
    const { shapeId, chart } = shapes.find(s => s.chart)!
    return { type: 'chartValue' as const, slide, part, partVersion, shapeId, chartPart: chart!.part,
      chartVersion: chart!.partVersion, series: 0, point: 1, value: slide === 1 ? 21 : -9 }
  })
  const edited = await applyOfficeContent(input, { format: 'pptx', operation: 'edit', edits })
  expect(scales(new OfficePackage(edited.bytes)).map(bounds)).toEqual([
    [undefined, undefined], [undefined, undefined], [undefined, '0'], ['-40', undefined], ['0', undefined],
  ])
})
