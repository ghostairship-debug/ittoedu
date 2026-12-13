import * as office from '../../../src/main/workbench/office/OfficeContentService.ts'
import {OfficePackage, NS, textOf} from '../../../src/main/workbench/office/officePackage.ts'
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
process.chdir(import.meta.dirname)
if(process.argv.includes('--convert')){
  mkdirSync('recovery')
  const started=new Date().toISOString(),time=performance.now()
  execFileSync('soffice.com',['-env:UserInstallation='+pathToFileURL(resolve('lo-recovery')).href,
      '--nolockcheck','--nologo','--headless','--norestore','--nofirststartwizard','--infilter=impress_pdf_import','--convert-to',
      'pptx:Impress Office Open XML:UTF8','--outdir','recovery','B.pdf'],{windowsHide:true,timeout:75000})
  const conversionMs=Math.round(performance.now()-time)
  writeFileSync('recovery/time.json',JSON.stringify({started,conversionMs},null,2))
}
const t=performance.now()
const source=JSON.parse(readFileSync('B.json','utf8'))
const bytes=readFileSync('recovery/B.pptx')
const shapeReport=(bytes:Uint8Array)=>{
  const pkg=new OfficePackage(bytes), notePart='ppt/notesSlides/notesSlide1.xml'
  const slides=office.inspectOfficeContent(bytes,'pptx').slides
  const notes=pkg.parts[notePart]?textOf(pkg.xml(notePart),NS.drawing):null
  return {pages:slides.length,notes,notesKept:!!notes?.includes('留出十秒，等听众报出需要的证据。'),
    titleObjectKept:slides[0].shapes.some(s=>s.text===source.shapes[1].text&&s.editable.includes('text')),
    bodyObjectKept:slides[0].shapes.some(s=>s.text===source.shapes[2].text&&s.editable.includes('text')),
    shapes:slides[0].shapes.map(({shapeId,name,kind,text,editable,frame})=>({shapeId,name,kind,text,editable,frame}))}
}
const report=shapeReport(bytes)
writeFileSync('recovery/inspection.json',JSON.stringify(report,null,2))
const slide=office.inspectOfficeContent(bytes,'pptx').slides[0]
const title=slide.shapes.find(s=>s.text?.includes('四月')&&s.editable.includes('text'))
if(title){
  const edit=await office.applyOfficeContent(bytes,{format:'pptx',operation:'edit',edits:[{slide:0,shapeId:title.shapeId,
    part:slide.part,partVersion:slide.partVersion,type:'text',text:title.text.replace('四月','上月')}]})
  writeFileSync('recovery/edited.pptx',edit.bytes,{flag:'wx'})
  const after=shapeReport(readFileSync('recovery/edited.pptx'))
  writeFileSync('recovery/edited.json',JSON.stringify({...after,changedParts:edit.changedParts,probeMs:Math.round(performance.now()-t)},null,2))
}
console.log(report.pages,report.notesKept,report.titleObjectKept,report.bodyObjectKept,report.shapes.map(s=>[s.shapeId,s.text]),title?.shapeId)
