const path=require('node:path'), fs=require('node:fs'), {pathToFileURL}=require('node:url'),{chromium}=require('playwright')
async function main(){
 const out=path.resolve('output/amp-r6/structure'),to=f=>path.join(out,f)
 fs.mkdirSync(out,{recursive:true})
 const browser=await chromium.launch({channel:'chrome',args:['--disable-gpu']})
 try{
  const page=await browser.newPage({offline:true,viewport:{width:1460,height:1200}})
  page.on('pageerror',e=>console.error(e))
  await page.goto(pathToFileURL(path.resolve(__dirname,'index.html')).href+'#shape-study')
  await page.evaluate(()=>document.fonts.ready)
  const results=[]
  async function experiment(code) {
    await page.locator('#picks button').first().waitFor({timeout:4000})
    const result=await page.locator('#choices').evaluate(e=>JSON.parse(e.dataset.evidence))
    console.log(code,result)
    results.push({code,...result})
    await page.locator('#choices').screenshot({path:to(code+'-picks.png')})
    for(const [i,o] of result.variants.entries()){
      await page.locator('[data-move="'+o.at+'"]').click()
      if(+await page.locator('#at').inputValue()!==o.at) throw Error('did not apply')
      await page.locator('#art').screenshot({path:to(code+'-'+i+'.png')})
    }
  }
  await experiment('print')
  await page.locator('#words').fill('潮汐线')
  await page.locator('aside details').evaluate(d=>{d.open=true})
  await page.locator('#d').fill('M0 110 Q135 40 240 70 T500 10 L620 555 L-120 555 Z')
  await page.evaluate(()=>{
    const changes={zoom:117,angle:6,offset:14,level:58,ink:'#174839',paper:'#ffd08a',red:'#eb493b'}
    for(const [name,value] of Object.entries(changes))document.getElementById(name).value=value
    document.getElementById('angle').dispatchEvent(new Event('input',{bubbles:true}))
  })
  await page.locator('#simple').check()
  await experiment('tide')
  
  await page.locator('#wrap').evaluate(e=>{e.value='12';e.dispatchEvent(new Event('input',{bubbles:true}))})
  await page.locator('#words').fill('这行文字无处可放')
  console.log(await page.locator('#result').innerText())
  results.push({code:'overflow',words:await page.locator('#words').inputValue(),result:await page.locator('#result').innerText(),offers:await page.locator('#picks button').count()})
  fs.writeFileSync(to('study.json'),JSON.stringify(results,null,2)+'\n')
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
