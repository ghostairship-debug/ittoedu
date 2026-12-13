const {chromium}=require('playwright'),path=require('node:path'),{pathToFileURL}=require('node:url')
;(async()=>{
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,args:process.argv.slice(2)})
const page=await browser.newPage({viewport:{width:1280,height:720},offline:true})
try{
await page.goto(pathToFileURL(path.join(__dirname,'observed.html')).href)
await page.evaluate(async()=>{await window.coursePlayerReady;await document.fonts.ready})
await page.waitForTimeout(650)
console.log(await page.evaluate(()=>[document.querySelectorAll('*').length,document.body.innerText.slice(0,70),Array.from(document.querySelectorAll('iframe')).map(f=>f.getBoundingClientRect().toJSON())]))
const c=await page.context().newCDPSession(page)
for(const fromSurface of [true,false]){
try{
const data=await c.send('Page.captureScreenshot',{format:'png',fromSurface})
console.log(fromSurface,data.data.length);require('fs').writeFileSync(path.join(__dirname,'page-'+fromSurface+'-'+process.argv.length+'.png'),Buffer.from(data.data,'base64'))
}catch(e){console.log(e.message)}
}
}finally{await browser.close()}
})()