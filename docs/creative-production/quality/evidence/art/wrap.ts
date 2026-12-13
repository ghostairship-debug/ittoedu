// 从仓库根目录运行 node --import tsx docs/creative-production/quality/evidence/art/wrap.ts
import { mkdir } from 'node:fs/promises'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { assembleMeasuredHtml, type HtmlAssemblyObject } from '../../../../../src/core/contentApply/assembly/htmlAssembly'
import { professionalHtmlDraft } from '../../../../../src/main/workbench/contentApply/application/professionalHtml'

const title='窗台上的两盘种子，在第四天清晨各有多少粒露出了白色的胚根？'
const html='<!doctype html><html lang="zh-CN"><meta charset=utf-8><body style="margin:0"><p id="source" style="position:absolute;left:25px;top:60px;width:351px;margin:0;font:700 29px/1.38 Microsoft YaHei,sans-serif;color:#122b54;text-wrap:balance;line-break:strict">'+title+'</p></body></html>'
const flatten=(o:HtmlAssemblyObject):HtmlAssemblyObject[]=>[o,...o.children.flatMap(flatten)]
async function run(){
 const [bundle]=await Promise.all([build({stdin:{contents:[
  "export {captureHtmlDesignViewport} from './src/main/workbench/contentApply/measurement/browserCapture'",
  "export {renderTextComponent,measureTextComponent,applyTextComponentLayout} from './src/components/text/render'",
 ].join('\n'),resolveDir:process.cwd(),loader:'ts'},bundle:true,write:false,format:'iife',globalName:'ArtText'}),mkdir('output/q13/art',{recursive:true})])
 const browser=await chromium.launch({channel:'chrome'})
 try {
  const p=await browser.newPage({viewport:{width:810,height:206}})
  await p.setContent(html)
  await p.addScriptTag({content:'var __name=fn=>fn;\n'+bundle.outputFiles[0].text})
  const capture=await p.evaluate(()=>(window as any).ArtText.captureHtmlDesignViewport(1000))
  const assembly=assembleMeasuredHtml(capture,{html})
  const object=flatten(assembly.root).find(o=>o.kind==='text')!
  const mapped=professionalHtmlDraft(object,{},()=>'',assembly.supportCss)
  if(mapped?.kind!=='native'){console.log(mapped?.kind,object?.kind);return}
  const result=await p.evaluate(({data,style,frame})=>{
   const api=(window as any).ArtText
   const box=document.body.appendChild(document.createElement('div'))
   for(const [k,v] of Object.entries(style||{}))box.style.setProperty(k,String(v))
   Object.assign(box.style,{position:'absolute',left:'433px',top:'60px',width:frame.width+'px',height:frame.height+'px'})
   const native=box.appendChild(api.renderTextComponent(document,data))
   const layout=api.measureTextComponent(native,frame,data.sizing)
   api.applyTextComponentLayout(native,layout)
   const describe=(el:HTMLElement,label:string)=>{
    const lines:Record<string,string>={}
    const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT)
    while(walker.nextNode()){
     const n=walker.currentNode
     for(let i=0;i<n.textContent!.length;i++){
      const r=new Range()
      r.setStart(n,i);r.setEnd(n,i+1)
      const y=r.getBoundingClientRect().top.toFixed(2)
      lines[y]=(lines[y]||'')+n.textContent![i]
     }
    }
    const caption=document.body.appendChild(document.createElement('div'))
    Object.assign(caption.style,{position:'absolute',top:'18px',left:el.getBoundingClientRect().left+'px',font:'16px Microsoft YaHei',color:'#526072'})
    caption.textContent=label
    const css=getComputedStyle(el)
    return {width:css.width,wrap:css.getPropertyValue('text-wrap-style'),lines:Object.values(lines)}
   }
   const source=describe(document.querySelector('#source')!,'浏览器原稿')
   const output=describe(native.querySelector('[data-text-component-content]'),'果铃原生文字')
   return {layout,source,output}
  },mapped.draft as any)
  console.log(browser.version(),JSON.stringify(result,null,2))
  await p.screenshot({path:'output/q13/art/wrap.png'})
 } finally {await browser.close()}
}
run().catch(error=>{console.error(error);process.exitCode=1})
