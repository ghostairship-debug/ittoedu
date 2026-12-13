// Run from the repository root with node --import tsx.
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { PNG } from 'pngjs'
import { JSDOM } from 'jsdom'
import { chromium, type Page } from 'playwright'

const key = process.argv[2]
if (!['strata', 'echo'].includes(key)) throw Error('run.ts strata | echo')
const out = join(__dirname, key), file = join(__dirname,key+'.glx')
const repo = resolve(__dirname, '../../..'), root = repo
const source = createRequire(join(root, 'package.json'))
let viewport: {width:number, height:number}
const report: any = { file, root, key, pages: [], errors: [], warnings: [], external: [] }
let stage = '初始化'

// Same compilation settings as scripts/build-compiled-player.mjs, with a separate output path.
async function playerBundle() {
  const { target } = source('./src/shared/browser/compatibilityTarget.json')
  const result = await build({
    absWorkingDir: root, entryPoints: ['src/player/componentPlatform/compiledEntry.ts'],
    bundle: true, write: false, format: 'iife', globalName: 'CoursewareCompiledPlayer', platform: 'browser', target, minify: true,
    plugins: [{ name: 'raw', setup(plugin) {
      plugin.onResolve({ filter: /\?raw$/ }, args => ({ path: resolve(args.resolveDir, args.path.slice(0, -4)), namespace: 'raw' }))
      plugin.onLoad({ filter: /.*/, namespace: 'raw' }, async args => ({ contents: await readFile(args.path, 'utf8'), loader: 'text', resolveDir: dirname(args.path) }))
    } }],
  })
  return result.outputFiles[0].text
}

async function publish(model: any, bundle: string) {
  if (!bundle.trim()) throw Error('编译播放器为空')
  // Provide the existing virtual:compiled-player-bundle dependency in Node.
  const loader = source.resolve('./src/renderer/export/loadCompiledPlayerBundle.ts')
  source.cache[loader] = { filename: loader, id: loader, loaded: true, exports: { loadCompiledPlayerBundle: () => bundle } } as NodeModule
  const { resolveEmbeddableBundledFonts } = require('../../../src/renderer/export/bundledFontEmbedSourceNode.ts')
  source('./src/renderer/export/bundledFontEmbedding.ts').registerBundledFontEmbedSource(resolveEmbeddableBundledFonts)
  const { buildComponentHtml } = source('./src/renderer/export/componentPlatform/buildHtml.ts')
  const { InMemoryComponentCompilation } = source('./src/core/components/compilation/InMemoryComponentCompilation.ts')
  const { createEsbuildComponentCompiler } = source('./src/main/workbench/contentApply/compilation/esbuildComponentCompiler.ts')
  const compiler = new InMemoryComponentCompilation(createEsbuildComponentCompiler())
  return buildComponentHtml({ model }, compiler.compile.bind(compiler))
}

async function settle(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
    await Promise.allSettled(document.getAnimations().filter(a => Number(a.effect?.getComputedTiming().endTime) < 1500).map(a => a.finished))
  })
}
async function show(page: Page, id: string) {
  await page.evaluate(async target => {
    const player = (window as any).coursePlayer
    if (player.navigation.read().locationId !== target) await player.go(target)
  }, id)
  await page.waitForFunction(target => (window as any).coursePlayer.navigation.read().locationId === target, id)
  await settle(page)
}
async function snapshot(page: Page, name: string) {
  const objects = await page.locator('[data-compiled-node]:visible').evaluateAll(nodes => nodes.map(node => {
    const { x, y, width, height } = node.getBoundingClientRect()
    const style = getComputedStyle(node)
    return { id: node.getAttribute('data-compiled-node'), x, y, width, height, text: (node as HTMLElement).innerText,
      color: style.color, hasInlineSvg:style.backgroundImage.includes('data:image/svg+xml'), gradient:style.backgroundImage.includes('linear-gradient'), clip:style.backgroundClip, fill:style.webkitTextFillColor, overflow:node.querySelector('[data-text-overflow]')?.getAttribute('data-text-overflow') }
  }))
  const location = await page.evaluate(() => (window as any).coursePlayer.navigation.read().locationId)
  await page.screenshot({ path: join(out, name) })
  let collisions
  if (root.toLowerCase() === repo.toLowerCase()) {
    const {visualCompositionProbe} = source('./src/shared/visualCompositionProbe.ts')
    const review: any = await page.evaluate(visualCompositionProbe)
    collisions = review.collisions
    for (const item of collisions) {
      const pair = [item.a,item.b].map(id => review.objects.find((o:any)=>o.id===id)?.text.slice(0,32))
      ;(report.review ??= []).push({name, 可见文字相交:pair, 位置:item.rect})
    }
  }
  return { name, location, objects, collisions }
}

async function inspect(model: any) {
  const { project } = model
  const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  const browser = await chromium.launch({ executablePath: existsSync(chrome) ? chrome : chromium.executablePath(), headless: true })
  try {
    report.browser = browser.version()
    const page = await browser.newPage({ viewport, offline: true })
    page.setDefaultTimeout(5500)
    page.on('pageerror', error => report.errors.push(error.message))
    page.on('console', msg => {
      if (msg.type() === 'error') report.errors.push(msg.text().slice(0, 550))
      if (msg.type() === 'warning') report.warnings.push(msg.text().slice(0, 550))
    })
    page.on('request', req => { if (/^https?:/i.test(req.url())) report.external.push(req.url()) })
    await page.goto(pathToFileURL(join(out, 'standAlone.html')).href)
    await page.waitForFunction(() => Boolean((window as any).coursePlayer || (window as any).__coursePlaybackFailed))
    await page.evaluate(async () => { await (window as any).coursePlayerReady })
    for (const [index, id] of project.rootIds.entries()) {
      stage = '截图第 ' + (index + 1) + ' 页'
      await show(page, id)
      report.pages.push(await snapshot(page, index === 0 ? 'page.png' : 'page-' + (index + 1) + '.png'))
    }
    if (report.errors.length) throw Error('播放报错 ' + report.errors.join(' / '))
  } finally { await browser.close() }
}

// A browser Range measures font boxes. To investigate a reported intersection,
// measure which visible pixels actually depend on each object at this viewport.
async function checkRanges(){
  const previous=JSON.parse(await readFile(join(out,'report.json'),'utf8'))
  const ranges=previous.pages[0].collisions
  const ids=[...new Set<string>(ranges.flatMap((pair:any)=>[pair.a,pair.b]))]
  const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  const browser = await chromium.launch({executablePath:existsSync(chrome)?chrome:chromium.executablePath(), headless:true})
  try {
    const page=await browser.newPage({viewport:previous.viewport,offline:true})
    await page.goto(pathToFileURL(join(out,'standAlone.html')).href)
    await page.evaluate(async()=>{await (window as any).coursePlayerReady})
    await settle(page)
    const all=PNG.sync.read(await page.screenshot())
    const glyphs: Record<string,number[]> = {}
    for(const id of ids) {
      const selector='[data-compiled-node='+JSON.stringify(id)+']'
      const hidden=PNG.sync.read(await page.screenshot({style:selector+'{opacity:0!important}'}))
      let left=all.width, right=-1, top=all.height, bottom=-1
      for(let i=0;i<all.data.length;i+=4){
        if(all.data.readUInt32LE(i)===hidden.data.readUInt32LE(i))continue
        const x=(i/4)%all.width, y=Math.floor((i/4)/all.width)
        left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y)
      }
      if(right<0)throw Error('未测出可见像素 '+id)
      glyphs[id]=[left,top,right,bottom]
    }
    const checks=ranges.map(({a,b,rect}:any)=>({a,b,rangeIntersectionXYWH:rect,
      blankYRowsBetweenInk:Math.max(glyphs[a][1]-glyphs[b][3]-1,glyphs[b][1]-glyphs[a][3]-1,0)}))
    const proof={key,viewport:previous.viewport,measurement:'Actual changed pixel bounds with each text object hidden in the browser, endpoints inclusive.',inkLeftTopRightBottom:glyphs,checks}
    await writeFile(join(out,'range-check.json'),JSON.stringify(proof,null,2))
    console.log(JSON.stringify(proof))
  }finally {await browser.close()}
}
async function main() {
  if(process.argv.includes('--check-ranges'))return checkRanges()
  await mkdir(out, { recursive: true })
  const start = performance.now()
  const { window } = new JSDOM('<!doctype html>')
  try {
    stage = 'GLX 冷读'
    const driver = source('./src/core/drivers/CourseV10Driver.ts').createCourseV10Driver()
    const model = driver.load(await readFile(file))
    const { project } = model
    viewport = project.instances[project.rootIds[0]].container.designSize
    report.viewport = viewport
    report.title = project.title
    report.revision = project.revision
    report.instances = Object.values(project.instances).map((item: any) => ({ id: item.id, name: item.name, frame: item.frame,
      frameLink: item.frameLink, definitionId: item.definitionId, kind: (item.implementationOverride ?? project.definitions[item.definitionId].implementation).kind }))
    stage = '读取或构建编译播放器'
    const bundle = await playerBundle()
    stage = '发布 HTML'
    for (const key of ['window','document','DOMParser','Element','Text','Node','HTMLElement','HTMLDivElement','HTMLStyleElement','HTMLTemplateElement',
      'HTMLCanvasElement','SVGElement','XMLSerializer','NodeFilter','getComputedStyle','CSSStyleSheet','CSSRule','CSSStyleRule','CSSMediaRule','CSS',
      'HTMLInputElement','HTMLAnchorElement','HTMLButtonElement','HTMLImageElement','HTMLLabelElement','HTMLTableElement','HTMLTextAreaElement','HTMLSelectElement']) {
      ;(globalThis as any)[key] = (window as any)[key]
    }
    const result = await publish(model, bundle)
    report.html = { bytes: Buffer.byteLength(result.html), diagnostics: result.diagnostics, offlinePrepared: result.offlinePrepared }
    await writeFile(join(out, 'standAlone.html'), result.html)
    stage = '断网打开 HTML'
    await inspect(model)
    report.ok = true
  } catch (error) {
    report.ok = false
    report.failure = { stage, message: error instanceof Error ? error.stack : String(error) }
    process.exitCode = 1
    console.error(stage, report.failure.message)
  } finally {
    report.ms = Math.round(performance.now() - start)
    window.close()
    await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2))
    console.log(JSON.stringify({ out, ok: report.ok, ms: report.ms, pages: report.pages.length, errors: report.errors, warnings:report.warnings, external:report.external }))
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })




