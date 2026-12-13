// Run at the worktree root. Only Playwright and the local Chrome browser are needed.
const fs=require('node:fs'), path=require('node:path'),{pathToFileURL}=require('node:url')
const { chromium }=require('playwright')
const out=path.resolve('output/amp-r6/structure')
async function main(){
  fs.mkdirSync(out,{recursive:true})
  const dest=path.join(out,'index.html')
  fs.copyFileSync(path.join(__dirname,'index.html'),dest)
  fs.copyFileSync(path.join(__dirname,'ink.js'),path.join(out,'ink.js'))
  fs.copyFileSync(path.join(__dirname,'boundary.js'),path.join(out,'boundary.js'))
  const browser=await chromium.launch({channel:'chrome',headless:true})
  try{
    const page=await browser.newPage({viewport:{width:1515,height:945}})
    page.on('pageerror',console.error)
    page.on('console',m=>{if(m.type()==='error')console.error(m.text())})
    await page.goto(pathToFileURL(dest).href)
    const record=[]
    async function capture(name){
      const state=await page.evaluate(()=>({
        words:document.querySelector('#words').value,
        size:document.querySelector('#size').value,
        relation:document.querySelector('#intent').textContent,
        observed:document.querySelector('#info').textContent,
        textVisible:document.querySelector('#bodyText').getAttribute('opacity')==='1'
      }))
      await page.locator('#art').screenshot({path:path.join(out,name+'.png')})
      record.push({name,...state})
      console.log(name,state.observed)
    }
    await capture('inside')
    await page.locator('[data-n="1"]').click()
    await capture('cross')
    await page.locator('[data-n="2"]').click()
    await capture('negative')
    await page.locator('#reveal').click()
    await capture('revealed')
    await page.locator('[data-n="3"]').click()
    await page.locator('#debug').check()
    await capture('too-wide')
    await page.locator('#debug').uncheck()
    await page.locator('[data-n="0"]').click()
    await page.locator('#words').fill('风起时')
    await page.locator('aside summary').click()
    await page.locator('#d').fill('M30 10 L82 27 L98 61 L36 63 L5 34Z')
    await capture('changed')
    await page.locator('#simple').check()
    await capture('simple')
    fs.writeFileSync(path.join(out,'observations.json'),JSON.stringify(record,null,2))
  }finally{await browser.close()}
}
main().catch(error=>{console.error(error);process.exitCode=1})