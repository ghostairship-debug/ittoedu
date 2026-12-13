const {chromium} = require('playwright')
const {resolve,join}=require('node:path'),{pathToFileURL}=require('node:url')
const {existsSync}=require('node:fs')
;(async()=>{
const root=resolve('docs/creative-production/quality/round5')
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--disable-gpu'],headless:true})
try{
const p=await browser.newPage({viewport:{width:1440,height:950},offline:true})
const errors=[]
p.on('pageerror',e=>errors.push(e.message))
await p.goto(pathToFileURL(join(root,'对照.html')).href)
const ready=async()=>p.evaluate(async()=>{await Promise.all([...document.images].filter(img=>img.src).map(i=>i.decode()))})
await ready()
console.log('scores',await p.locator('article .score b').allTextContents())
await p.screenshot({path:join(__dirname,'gallery.png')})
for(const state of ['after','resized','page']){
 await p.locator('#stages button[data-state='+state+']').click()
 await ready()
 const images=await p.locator('article .preview img').evaluateAll(imgs=>imgs.map(i=>[i.naturalWidth,i.src.split('/').pop()]))
 if(images.length!==4||images.some(([w,n])=>w!==1280||n!==state+'.png'))throw Error(JSON.stringify(images))
}
await p.locator('article .preview').first().click()
await p.locator('dialog[open]').waitFor()
await p.locator('#phases button').last().click()
await p.locator('#view-stages button').last().click()
await ready()
console.log('dialog',await p.locator('#enlarged').getAttribute('src'))
await p.locator('#close').click()
await p.locator('#variants button').last().click()
await ready()
for(const f of await p.locator('a[href]').evaluateAll(aa=>aa.map(a=>a.getAttribute('href')))){
 if(!f.startsWith('#')&&f!=='README.md'&&!existsSync(f.startsWith('file:')?new URL(f):join(root,f)))throw Error(f)
}
await p.setViewportSize({width:390,height:844})
if(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth))throw Error('narrow width exceeded')
console.log('errors',errors)
if(errors.length)throw Error('page errors')
}finally{await browser.close()}
})()