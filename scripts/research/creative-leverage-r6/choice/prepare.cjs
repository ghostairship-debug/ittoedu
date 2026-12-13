// Run in the isolated checkout. Use archived GLX render receipts as owner metadata;
// compare with a fresh, offline real browser action. This never edits the originals.
const fs=require('node:fs'), path=require('node:path'),{pathToFileURL}=require('node:url')
const {chromium}=require('playwright')
const home=path.resolve('output/amp-r6'), base=path.join(home,'fixtures'), loc=path.join(home,'choice')
const file=(...parts)=>path.join(loc,...parts)
const read=f=>JSON.parse(fs.readFileSync(f,'utf8'))
const save=(f,data)=>fs.writeFileSync(f,JSON.stringify(data,null,2)+'\n')
const sources=[
 ['round4/evidence/cobalt','play.html','render.json'],
 ['round5/ablation','standAlone.html','report.json'],
 ['round5/edits/sand','play.html','render.json'],
 ['round5/edits/loam','play.html','render.json']
]
const groups=[['alder','glen'],['briar','hazel'],['coral','jade']]
const variants=[[0,1,3,2],[1,0,2,3],[0,1,2,3]]
function facts(before,after,report,hit){
 const titles=after.filter(a=>a.id===hit)
 const prior=new Map(before.map(a=>[a.id,a.text]))
 const next=new Map(after.map(a=>[a.id,a.text]))
 const diff=(a,b)=>a.filter(o=>b.get(o.id)!==o.text)
 const added=diff(after,prior),gone=diff(before,next)
 const labels=(xs)=>xs.slice(0,4).map(x=>x.text.slice(0,50))
 const anchor=titles[0]
 const info={点击对象:anchor?.text,出现:labels(added),消失:labels(gone),仍显示:labels(after.filter(o=>o.id!==hit&&prior.get(o.id)===o.text))}
 if(anchor&&added.length){
  const object=added[0],own=report.instances.find(i=>i.id===object.id)
  info.首个新增框相对点击框={纵向间隔:Math.round((object.y-anchor.bottom)*10)/10,跟随点击对象:own?.frameLink?.anchorId===hit?'是':'未见直接跟随'}
 }
 return info
}
async function texts(p){
 return p.evaluate(()=>{
  const nodes=[...document.querySelectorAll('[data-compiled-node]')]
  return nodes.flatMap(e=>{
    if(e.querySelector('[data-compiled-node]')||e.closest('[hidden]'))return []
    const rect=e.getBoundingClientRect(),style=getComputedStyle(e),text=e.innerText?.trim()
    if(!text||rect.width<=0||rect.height<=0||style.visibility==='hidden'||style.opacity==='0'||rect.bottom<=0||rect.top>=innerHeight)return []
    return [{id:e.getAttribute('data-compiled-node'),text,x:rect.x,y:rect.y,bottom:rect.bottom}]
  })
 })
}
async function main(){
 fs.mkdirSync(loc,{recursive:true})
 const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--disable-gpu']})
 const reports=[]
 try{
 for(const [origin,html,json] of sources){
   const directory=path.join(base,origin),receipt=read(path.join(directory,json))
   const p=await browser.newPage({offline:true,viewport:receipt.viewport})
   const start=performance.now()
   await p.goto(pathToFileURL(path.join(directory,html)).href)
   await p.evaluate(async()=>{await window.coursePlayerReady;await document.fonts.ready})
   await p.waitForTimeout(150)
   const a=performance.now(),before=await texts(p),b=performance.now()
   const focus=receipt.click.id
   const node=p.locator('[data-compiled-node="'+focus+'"]')
   await node.click({timeout:6000});await p.waitForTimeout(260)
   const c=performance.now(),after=await texts(p)
   const data=facts(before,after,receipt,focus),end=performance.now()
   const record={origin,focus,before,after,data,fullMs:end-start,measurementMs:b-a+end-c,bytes:Buffer.byteLength(JSON.stringify(data))}
   reports.push(record); console.log(origin,data)
   await p.close()
 }
 }finally{await browser.close()}
 save(file('receipts.json'),reports)
 const entries={}
 for(const [idx,ids] of groups.entries()){
  const order=variants[idx]
  for(const [condition,id] of ids.entries()){
   const dir=file(id);fs.mkdirSync(dir,{recursive:true})
   const rubric='自然馆夜场海报，两个独立取舍。每对哪份更符合交付委托？另列仅从审美更喜欢哪份，可不同或打平。第一对 A/B，点击标题后揭示观察任务，原来的“点击标题”提示应该消失。第二对 C/D，注解原生外框应在标题外框正下方16px，改框后跟随；判断依据不足时明确说未知。每对给出简短可见证据，不猜作者。'
   const evidence=order.map((j,n)=>{
     const key='ABCD'[n]
     const raw=path.join(base,sources[j][0])
     for(const stage of condition?['after']:['page','after'])fs.copyFileSync(path.join(raw,stage+'.png'),path.join(dir,key+'-'+stage+'.png'))
     return key+' '+JSON.stringify(reports[j].data)
   })
   const brief=rubric+'\n'+(condition?'看 A-after.png 到 D-after.png 四张实图。以下是当前文件的实点与外框记录，单位 CSS 像素。\n'+evidence.join('\n'):'看 A 至 D 的 -page.png 与 -after.png 共八张实图，分别是点击前和点击后。')
   fs.writeFileSync(path.join(dir,'brief.md'),brief+'\n')
   entries[id]={condition,order,answer:[order.indexOf(1),order.indexOf(2)].map(i=>'ABCD'[i])}
  }
 }
 save(file('key.json'),entries)
}
main().catch(e=>{console.error(e);process.exitCode=1})
