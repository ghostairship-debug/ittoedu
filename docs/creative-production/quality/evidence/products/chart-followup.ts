import {readFileSync, writeFileSync} from 'node:fs'
import {OfficePackage} from '../../../src/main/workbench/office/officePackage'
import {editPptx, inspectPptx} from '../../../src/main/workbench/office/pptxContent'
import {inspectXlsx} from '../../../src/main/workbench/office/xlsxContent'

function read(pkg:OfficePackage) {
  const slides = inspectPptx(pkg).slides
  const slide = slides.find(s=>s.shapes.some(v=>v.chart))!
  const obj = slide.shapes.find(v=>v.chart)!
  const chart = obj.chart!
  const workbook = chart.embeddedWorkbook
  const cells = workbook ? inspectXlsx(new OfficePackage(pkg.parts[workbook])).sheets[0].cells : []
  const ids = slides[1].shapes.filter(v=>v.name.includes('edition-02-ink-16') || v.name.includes('edition-02-ink-23')).map(v=>({id:v.shapeId,name:v.name}))
  const summary = {ids,slide:slide.index+1, shapeId:obj.shapeId, workbook:workbook||null, cells, series:chart.series}
  return {slide, obj, chart, summary}
}
const start = performance.now()
async function main() {
const results = await Promise.all(['B.pptx','roundtrip/B.pptx'].map(async file=>{
  const pkg = new OfficePackage(readFileSync(file))
  const {slide,obj,chart,summary} = read(pkg)
  const series = chart.series.find(s=>s.name==='近湾')!
  const change = {type:'chartValue' as const, slide:slide.index, shapeId:obj.shapeId, part:slide.part,
    partVersion:slide.partVersion, chartPart:chart.part, chartVersion:chart.partVersion, series:series.index, point:1, value:94}
  try {
    await editPptx(pkg,{format:'pptx',operation:'edit',edits:[change]})
    const after = read(new OfficePackage(pkg.save())).summary
    return {file,before:summary,after}
  } catch (e) {
    return {file,before:summary,error:String(e)}
  }
}))
const output = JSON.stringify({elapsed_seconds:(performance.now()-start)/1000,results},null,2)
writeFileSync('chart-followup.json',output)
console.log(output)

}
void main()
