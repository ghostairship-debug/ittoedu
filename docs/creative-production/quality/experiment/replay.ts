// Offline reproduction from the delivered sample inputs. No model or account needed.
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { applyOfficeContent, inspectOfficeContent } from '../../../../src/main/workbench/office/OfficeContentService'
import { OfficePackage } from '../../../../src/main/workbench/office/officePackage'
import { rememberOfficeTargets, resolveOfficeEdit, type OfficeTargets } from '../../../../src/main/workbench/office/resolveOfficeEdit'
import { officeContentSchemas } from '../../../../src/core/tools/OfficeContentTools'

const quality = resolve('docs/creative-production/quality')
const root = resolve('output/q13')
mkdirSync(root, { recursive: true })
const out = mkdtempSync(join(root, 'reproduced-'))
const samples = join(quality, 'experiment/runs')

async function replay(id: 'U3' | 'U4' | 'U5' | 'PS') {
  const calls = JSON.parse(readFileSync(join(samples, id + '-calls.json'), 'utf8'))
  const { content } = officeContentSchemas['office.create'].parse(calls.find((call: {name:string}) => call.name === 'office.create').input)
  const { bytes } = await applyOfficeContent(undefined, { ...content, operation: 'create' })
  const view = inspectOfficeContent(bytes, content.format)
  if (view.format === 'docx' && content.format === 'docx') {
    const table = content.blocks[0]
    if (table.type !== 'table') throw new Error(id)
    assert.deepEqual(view.tables[0], table.rows)
    if (id === 'U3') {
      const fitted = await applyOfficeContent(bytes, { operation:'edit', format:'docx',
        edits:[{type:'pageSetup',section:0,margins:{top:15,bottom:15,left:16,right:16}}] })
      writeFileSync(join(out, 'U3F.docx'), fitted.bytes)
    }
  } else if (view.format === 'pptx') {
    assert.equal(view.slides.filter(slide => slide.notes).length, 4)
    assert.deepEqual(view.slides[2].shapes.find(shape => shape.chart)?.chart?.series[1].values.map(point => point.value), [1, 6, 11])
  }
  writeFileSync(join(out, id + '.' + content.format), bytes)
}

async function changePoint() {
  const bytes = readFileSync(join(quality, 'evidence/ppt/E.pptx'))
  const view = inspectOfficeContent(bytes, 'pptx'), observed: OfficeTargets = {}
  if (view.format !== 'pptx') throw new Error('pptx')
  rememberOfficeTargets(observed, view)
  const slide = view.slides.find(item => item.shapes.some(shape => shape.chart))!
  const shape = slide.shapes.find(item => item.chart)!
  const request = await resolveOfficeEdit({format:'pptx', edits:[{
    type:'chartValue', slide:slide.index, shapeId:shape.shapeId, series:1, point:2, axis:'x', value:8,
  }]}, observed.slides)
  const result = await applyOfficeContent(bytes, {...request,operation:'edit'})
  const after = inspectOfficeContent(result.bytes,'pptx')
  if (after.format !== 'pptx') throw new Error('pptx')
  const chart = after.slides[slide.index].shapes.find(item => item.chart)!.chart!
  assert.deepEqual(chart.series[1].xValues?.map(value => value.value), [1,6,8])
  assert.deepEqual(chart.series[1].yValues, shape.chart!.series[1].yValues)
  const sheet = inspectOfficeContent(new OfficePackage(result.bytes).parts[chart.embeddedWorkbook!],'xlsx')
  if (sheet.format !== 'xlsx') throw new Error('xlsx')
  assert.deepEqual(['C4','B10','C10','D10'].map(name => sheet.sheets[0].cells.find(cell => cell.cell === name)?.value), [8,15,5,7])
  writeFileSync(join(out, 'point-change.pptx'),result.bytes)
}
async function main() {
  for (const tag of ['U3','U4','U5','PS'] as const) await replay(tag)
  await changePoint()
  console.log(out)
}
main().catch(error => { console.error(error); process.exitCode = 1 })

