import { expect, it } from 'vitest'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { inspectPptx } from '../../src/main/workbench/office/pptxContent'

it('moves the native table independently of the accent rule when a slide has speaker notes', async () => {
  const { bytes } = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [{
    title: '今日投放', notes: '按每场余位决定', body: ['仅投放纸灯'],
    table: { rows: [['场次', '余位'], ['蓝染', '5'], ['纸灯', '7']] },
  }] })
  const [page] = inspectPptx(new OfficePackage(bytes)).slides
  const table = page.shapes.find(shape => shape.kind === 'table')!
  const accent = page.shapes.find(shape => shape.name === 'accent')!
  expect(new Set(page.shapes.map(shape => shape.shapeId)).size).toBe(page.shapes.length)
  const x = table.frame!.x + 3
  const { bytes: edited } = await applyOfficeContent(bytes, { format: 'pptx', operation: 'edit', edits: [
    { type: 'transform', slide: 0, part: page.part, partVersion: page.partVersion, shapeId: table.shapeId, x },
  ] })
  const [reopened] = inspectPptx(new OfficePackage(edited)).slides
  expect(reopened.shapes.find(shape => shape.kind === 'table')?.frame?.x).toBeCloseTo(x)
  expect(reopened.shapes.find(shape => shape.name === 'accent')?.frame).toEqual(accent.frame)
})

it('preserves a positioned native table, multiline cell styling and sibling data through a cell edit', async () => {
  const rows = [
    ['完成 / 到场', '自由场', '跟滑场'],
    ['初穿', '6 / 20\n30%', '50 / 100\n50%'],
    ['穿过', '90 / 100\n90%', '19 / 20\n95%'],
  ]
  const { bytes } = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create',
    design: { background: 'FFF9EF', ink: '081E41', accent: '1649CC' },
    slides: [{ title: '', table: { box: { x: 494, y: 163, w: 421, h: 236 }, rows, emphasis: [1, 2], columnWeights: [3, 4, 4] } }],
  })
  const file = new OfficePackage(bytes)
  const [page] = inspectPptx(file).slides
  const [table] = page.shapes
  expect(page.shapes).toHaveLength(1)
  expect(table).toMatchObject({ name: 'evidence-table', kind: 'table', cells: rows,
    frame: { x: 494, y: 163, width: 421, height: 236 }, editable: expect.arrayContaining(['transform', 'tableCell']) })
  const drawing = file.xml(page.part)
  const grid = descendants(drawing, NS.drawing, 'gridCol')
  expect(Number(grid[0].getAttribute('w')) / Number(grid[1].getAttribute('w'))).toBeCloseTo(.75)
  function colors(pkg: OfficePackage) {
    const row = descendants(pkg.xml(page.part), NS.drawing, 'tr')[1]
    const cell = children(row, NS.drawing, 'tc')[1]
    return descendants(cell, NS.drawing, 'rPr').map(run => descendants(run, NS.drawing, 'srgbClr')[0].getAttribute('val'))
  }
  expect(colors(file)).toEqual(['081E41', '1649CC'])
  const { bytes: edited } = await applyOfficeContent(bytes, { format: 'pptx', operation: 'edit', edits: [
    { type: 'tableCell', slide: 0, part: page.part, partVersion: page.partVersion, shapeId: table.shapeId,
      row: 1, column: 1, text: '7 / 20\n35%' },
  ] })
  const revised = new OfficePackage(edited)
  expect(inspectPptx(revised).slides[0].shapes[0]).toMatchObject({ frame: table.frame, shapeId: table.shapeId,
    cells: [rows[0], ['初穿', '7 / 20\n35%', rows[1][2]], rows[2]] })
  expect(colors(revised)).toEqual(colors(file))
})

it('flows the table with a title and a native plot, resolving the display values before measuring cells', async () => {
  const { bytes } = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create', chartText: true, slides: [{
    title: '下周预计多少人独立滑完一圈？',
    chart: { type: 'column', categories: ['自由场', '跟滑场'], series: [{ name: '预计完成', values: [60, 78] }] },
    table: { rows: [
      ['预报名', '自由场', '跟滑场'],
      ['初穿 80 人', '80×30%＝24', '80×50%＝40'],
      ['穿过 40 人', '40×90%＝36', '40×95%＝38'],
      ['预计完成', '{{预计完成[自由场]}} 人', '{{预计完成[跟滑场]}} 人'],
    ], emphasis: [3] },
  }] })
  const [page] = inspectPptx(new OfficePackage(bytes)).slides
  const title = page.shapes.find(s => s.name === 'title')!.frame!
  const chart = page.shapes.find(s => s.chart)!.frame!
  const table = page.shapes.find(s => s.kind === 'table')!
  expect(table.cells?.at(-1)).toEqual(['预计完成', '60 人', '78 人'])
  const frame = table.frame!
  expect(frame.y).toBeGreaterThan(title.y + title.height)
  expect(frame.x >= chart.x + chart.width || frame.y >= chart.y + chart.height
    || frame.x + frame.width <= chart.x || frame.y + frame.height <= chart.y).toBe(true)
  expect(frame.y + frame.height).toBeLessThanOrEqual(540)
})
