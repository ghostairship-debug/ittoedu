const {chromium}=require('playwright'),{pathToFileURL}=require('node:url')
const fs=require('node:fs'),path=require('node:path')
;(async()=>{
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true})
try{
const p=await browser.newPage({viewport:{width:1280,height:720},offline:true})
for(const file of ['1a','1b','2a','2b']){
 const dir=path.join(__dirname,'pairs')
 await p.goto(pathToFileURL(path.join(dir,file+'.png')).href)
 await p.screenshot({path:path.join(dir,'local-'+file+'.png'),clip:{x:245,y:210,width:790,height:360}})
}
}finally{await browser.close()}
})()