const { chromium } = require('playwright')
const { resolve } = require('node:path')
const { pathToFileURL } = require('node:url')
const { mkdir,writeFile } = require('node:fs/promises')
const root='output/q13/art/'+(process.argv[2]||'replica')
const title='窗台上的两盘种子，在第四天清晨各有多少粒露出了白色的胚根？'
const viewport={width:1280,height:720}
const narrow={width:390,height:844}
const source='docs/creative-production/quality/evidence/art/sprouts.html'
const report=[]
async function capture(page,id){
 const sample=await page.evaluate(()=>{
  const h=document.querySelector('h1')
  const lines = {}
  for (let i=0;i<h.textContent.length;i++){
    const range=new Range()
    range.setStart(h.firstChild,i)
    range.setEnd(h.firstChild,i+1)
    const y=range.getBoundingClientRect().top.toFixed(1)
    lines[y]=(lines[y]||'')+h.textContent[i]
  }
  return {screen:innerWidth,width:document.documentElement.scrollWidth,height:document.documentElement.scrollHeight,
    lines:Object.values(lines),
    numbers:[...document.querySelectorAll('.value,.rate,.total,#summary,#comparison')].filter(e=>e.checkVisibility({visibilityProperty:true})).map(e=>e.innerText),
    filled:[...document.querySelectorAll('.tray')].map(r=>r.querySelectorAll('svg path:nth-child(3)').length),
    barWidths:[...document.querySelectorAll('.track i')].map(e=>e.style.width),
    leading:document.querySelector('.leading h2')?.textContent,
    wrapped:[...document.querySelectorAll('.unit,.value,.rate')].filter(e=>e.getClientRects().length>1).map(e=>e.textContent)}
 })
 report.push({id,...sample})
 await page.screenshot({path:root+'/'+id+'.png',fullPage:true})
}
;(async()=>{
 await mkdir(root,{recursive:true})
 let browser=await chromium.launch({channel:'chrome'})
 try{
  console.log('Chrome',browser.version())
  const p=await browser.newPage({viewport,offline:true})
  await p.goto(pathToFileURL(source).href)
  await p.evaluate(()=>document.fonts.ready)
  const press=name=>p.getByRole('button',{name}).click()
  await capture(p,'before')
  await press('核对粒数')
  await capture(p,'count')
  await press('看差距')
  await capture(p,'read')
  await p.locator('summary').click()
  await p.getByLabel('题目').fill(title)
  await p.getByLabel('乙盘露白数').fill('19')
  const [download]=await Promise.all([p.waitForEvent('download'),press('另存 HTML')])
  const target=resolve(root,'reopen.html')
  await download.saveAs(target)
  await browser.close()
  browser=await chromium.launch({channel:'chrome'})
  const q=await browser.newPage({viewport:narrow,offline:true})
  await q.goto(pathToFileURL(target).href)
  await q.evaluate(()=>document.fonts.ready)
  await capture(q,'mobile-read')
  await q.getByRole('button',{name:'数一数'}).click()
  await capture(q,'mobile-count')
  console.log(JSON.stringify(report,null,2))
  await writeFile(root+'/readings.json',JSON.stringify(report,null,2)+'\n')
 }finally{await browser.close()}
})()
