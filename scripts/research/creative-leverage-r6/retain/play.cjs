const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')
const { chromium } = require('playwright')
const { lab, publish, sample } = require('../clearance/render.cjs')
const { CourseV10Driver } = require(join(lab,'base/src/core/drivers/CourseV10Driver.ts'))
const { roles } = require('./roles.cjs')
const out = join(lab,'retain')
async function capture(page, prefix) {
  await page.evaluate(async () => {
    await window.coursePlayerReady
    await document.fonts.ready
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
  })
  const state = await page.evaluate(() => Object.fromEntries(Array.from(document.querySelectorAll('[data-compiled-node]'))
    .filter(n => n.checkVisibility({ opacityProperty:true, visibilityProperty:true })).map(n => {
      const { x,y,width,height } = n.getBoundingClientRect()
      return [n.dataset.compiledNode, { x,y,width,height,text:n.innerText }]
    })))
  await page.screenshot({ path:join(out,prefix+'.png') })
  return state
}
async function test(browser,name) {
  const source = name === 'original' ? join(lab,'fixtures/round5/edits/loam/original.glx') : join(out,name+'.glx')
  const model = new CourseV10Driver().load(readFileSync(source))
  const { project:p } = model
  const { anchor,target,cue,shape } = roles(p)
  const path = join(out,name+'.html')
  writeFileSync(path,await publish(model))
  const viewport = p.instances[p.rootIds[0]].container.designSize
  const page = await browser.newPage({ viewport, offline:true })
  const errors = []
  page.on('pageerror',e=>errors.push(e.message))
  page.on('request',r=>{ if (/^https?:/i.test(r.url())) errors.push(r.url()) })
  try {
    await page.goto(pathToFileURL(path).href)
    await page.waitForFunction(() => window.coursePlayer)
    const before = await capture(page,name+'-before')
    const a = before[anchor.id]
    await page.evaluate(() => window.addEventListener('click',e=>{
      window.seen = { trusted:e.isTrusted, id:e.target.closest('[data-compiled-node]')?.dataset.compiledNode }
    }, {once:true,capture:true}))
    await page.mouse.click(a.x+a.width/2, a.y+a.height/2)
    const click = await page.evaluate(() => window.seen)
    const after = await capture(page,name+'-after')
    const t=after[target.id], s=after[shape.id], c=after[cue.id]
    const summary = { name, hit:click?.trusted && click.id===anchor.id, appeared:!before[target.id] && !!t, task:t?.text,
      gap:t.y-a.y-a.height, offset:t.x+t.width/2-a.x-a.width/2, cueToShape:s.y-c.y-c.height, shapeToTask:t.y-s.y-s.height, errors }
    const evidence = { revision:p.revision, browser:browser.version(), offline:true, viewport, summary, click, before, after }
    writeFileSync(join(out,name+'-play.json'),JSON.stringify(evidence,null,2)+'\n')
    console.log(JSON.stringify(summary))
  } finally { await page.close() }
}
async function main() {
  sample('edits/loam') // Provide only the archived compiled player. Rebuild every payload from its GLX.
  const browser=await chromium.launch({ executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--disable-gpu'] })
  const list=process.argv.slice(2)
  try { for (const id of list.length ? list : ['original','linked','linked-resized']) await test(browser,id) }
  finally { await browser.close() }
}
main().catch(error=>{console.error(error);process.exitCode=1})
