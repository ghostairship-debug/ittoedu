// From the repo root, node --import tsx output/q13/layout/probe.mts A B
import * as office from '../../../src/main/workbench/office/OfficeContentService.ts'
import {OfficePackage, NS, descendants, textOf} from '../../../src/main/workbench/office/officePackage.ts'
import {readFileSync,writeFileSync,existsSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs'
process.chdir(import.meta.dirname)
const shortTitle='全港少了十七班准点船'
const longTitle='四月、五月全港都开了二百八十班船，准点船却从二百二十班变成二百零三班。只看这份合计，就能断言近湾、外岛两条航线都变慢了吗？'
const body=['两个月的开行班次相同。','签发之前，你还需要哪一份记录？']
const notes='留出十秒，等听众报出需要的证据。'
const inspect=(id:string)=>office.inspectOfficeContent(readFileSync(id+'.pptx'),'pptx').slides[0]
const ms=(start:number)=>Math.round(performance.now()-start)
for (const id of process.argv.slice(2)) {
  if(!['A','B','C'].includes(id) || existsSync(id+'.pptx'))throw Error('Use a fresh directory or a missing step')
  const started=new Date().toISOString(), t=performance.now()
  const prev=id==='B'?'A':'B'
  const before=id==='A'?null:inspect(prev)
  const target=(name:string)=>({slide:0,part:before.part,partVersion:before.partVersion,shapeId:before.shapes.find(s=>s.name===name).shapeId})
  const result=before===null
    ?await office.applyOfficeContent(undefined,{format:'pptx',operation:'create',slides:[{title:shortTitle,body,notes}]})
    :await office.applyOfficeContent(readFileSync(prev+'.pptx'),{format:'pptx',operation:'edit',edits:id==='B'?
      [{...target('title'),type:'text',text:longTitle}]:
      [{...target('title'),type:'transform',height:126},{...target('body'),type:'transform',y:190.8,height:295.2}]})
  writeFileSync(id+'.pptx',result.bytes)
  const saveMs=ms(t),r=performance.now(),slide=inspect(id)
  const pkg=new OfficePackage(readFileSync(id+'.pptx'))
  const noteContent=textOf(pkg.xml('ppt/notesSlides/notesSlide1.xml'),NS.drawing)
  const tags=descendants(pkg.xml(slide.part),NS.drawing,'normAutofit').map(el=>el.toString())
  const reopenMs=ms(r),u=performance.now()
  const stats={started,saveMs,reopenMs,changedParts:result.changedParts,diagnostics:result.diagnostics,tags,noteContent,
    titleKept:slide.shapes.find(s=>s.name==='title').text===(id==='A'?shortTitle:longTitle),
    bodyKept:body.every(line=>slide.shapes.find(s=>s.name==='body').text.includes(line)),notesKept:noteContent.includes(notes),
    shapes:slide.shapes.map(({name,shapeId,text,frame,textStyle,editable})=>({name,shapeId,text,frame,textStyle,editable}))}
  writeFileSync(id+'.json',JSON.stringify(stats,null,2))
  const log=execFileSync('soffice.com',['-env:UserInstallation='+pathToFileURL(resolve('lo-'+id)).href,'--headless','--convert-to','pdf:impress_pdf_Export','--outdir','.',id+'.pptx'],{encoding:'utf8',timeout:50000,windowsHide:true})
  const renderMs=ms(u)
  execFileSync('pdftoppm',['-png','-r','72','-singlefile',id+'.pdf',id],{timeout:15000,windowsHide:true})
  const pdf=await getDocument({data:new Uint8Array(readFileSync(id+'.pdf'))}).promise
  const page=await pdf.getPage(1)
  const text=await page.getTextContent()
  const lines=text.items.filter(i=>i.str?.trim()).map(i=>({str:i.str,font:text.styles[i.fontName]?.fontFamily,size:i.height,x:i.transform[4],baseline:page.view[3]-i.transform[5]}))
  const report={...stats,renderMs,totalMs:ms(t),pages:pdf.numPages,lines,log}
  writeFileSync(id+'.json',JSON.stringify(report,null,2))
  console.log(id,report.titleKept,report.bodyKept,report.notesKept,report.totalMs,lines)
  await pdf.destroy?.()
}
