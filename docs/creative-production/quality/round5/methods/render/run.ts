// Run from the repository root with node --import tsx.
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { unzipSync, strFromU8 } from 'fflate'
import { JSDOM } from 'jsdom'
import { chromium, type Page } from 'playwright'
import { PNG } from 'pngjs'

const [file, out, sourceRoot, targetName = '标题'] = process.argv.slice(2)
if (!file || !out || !sourceRoot) throw Error('用法：node --import tsx output/q17/render/run.ts <工程.glx> <输出目录> <源码根目录> [点击对象名，默认标题]')
const repo = resolve(__dirname, '../../..'), root = resolve(sourceRoot)
const source = createRequire(join(root, 'package.json'))
const viewport = { width: 1280, height: 720 }
const report: any = { file, root, targetName, viewport, pages: [], errors: [], warnings: [], external: [] }
let stage = '初始化'

// Same compilation settings as scripts/build-compiled-player.mjs, with a separate output path.
async function playerBundle() {
  const name = 'compiled-player.iife.js'
  const { target } = source('./src/shared/browser/compatibilityTarget.json')
  const result = await build({
    absWorkingDir: root, entryPoints: ['src/player/componentPlatform/compiledEntry.ts'],
    bundle: true, write: false, format: 'iife', globalName: 'CoursewareCompiledPlayer', platform: 'browser', target, minify: true,
    plugins: [{ name: 'raw', setup(plugin) {
      plugin.onResolve({ filter: /\?raw$/ }, args => ({ path: resolve(args.resolveDir, args.path.slice(0, -4)), namespace: 'raw' }))
      plugin.onLoad({ filter: /.*/, namespace: 'raw' }, async args => ({ contents: await readFile(args.path, 'utf8'), loader: 'text', resolveDir: dirname(args.path) }))
    } }],
  })
  report.bundle = join(out, name)
  await mkdir(dirname(report.bundle), { recursive: true })
  const js = result.outputFiles[0].text
  await writeFile(report.bundle, js)
  return js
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

const nodeSelector = (id: string) => '[data-compiled-node=' + JSON.stringify(id) + ']'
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
      opacity: style.opacity, color: style.color, background: style.backgroundColor }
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

async function click(page: Page, target: any) {
  const locator = page.locator(nodeSelector(target.id))
  const box = await locator.boundingBox()
  if (!box) throw Error('目标未呈现 ' + target.id)
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  report.click = { id: target.id, name: target.name, box, point }
  report.click.hit = await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y)
    return { tag: el?.tagName, id: el?.closest('[data-compiled-node]')?.getAttribute('data-compiled-node') }
  }, point)
  await page.evaluate(() => {
    window.addEventListener('click', event => {
      ;(window as any).__q16Click = { trusted: event.isTrusted, x: event.clientX, y: event.clientY,
        path: event.composedPath().filter(el => el instanceof Element && el.hasAttribute('data-compiled-node'))
          .map(el => (el as Element).getAttribute('data-compiled-node')) }
    }, { capture: true, once: true })
  })
  // Hit whatever is actually at the center. An occluder should also produce an after image.
  await page.mouse.click(point.x, point.y)
  report.click.event = await page.evaluate(() => (window as any).__q16Click)
  await page.waitForTimeout(240)
  await settle(page)
  report.after = await snapshot(page, 'after.png')
  const oldIds = new Set(report.pages[0].objects.map((obj: any) => obj.id))
  const newIds = new Set(report.after.objects.map((obj: any) => obj.id))
  report.click.appeared = [...newIds].filter(id => !oldIds.has(id))
  report.click.disappeared = [...oldIds].filter(id => !newIds.has(id))
  const [before, after] = await Promise.all(['page.png', 'after.png'].map(async name => PNG.sync.read(await readFile(join(out, name)))))
  let changedPixels = 0
  for (let i = 0; i < before.data.length; i += 4) {
    if (before.data.readUInt32LE(i) !== after.data.readUInt32LE(i)) changedPixels++
  }
  report.click.changedPixels = changedPixels
  if (!report.click.event?.trusted || !report.click.event.path.includes(target.id)) {
    throw Error('点击未命中指定原生对象 ' + target.id + '，实际中心命中 ' + JSON.stringify(report.click.hit))
  }
}

async function pptx(page: Page, model: any) {
  const { buildComponentPptx } = source('./src/renderer/export/componentPlatform/pptx/index.ts')
  const result = await buildComponentPptx(model.project, {
    resolveAsset: (id: string) => 'data:' + model.project.assets[id].mimeType + ';base64,' + Buffer.from(model.resources.assets[id]).toString('base64'),
    captureInstance: async ({ surface, instance }: any) => {
      await show(page, surface.id)
      const selector = nodeSelector(instance.id)
      const bytes = await page.locator(selector).screenshot({ omitBackground: true,
        style: 'html,body{background:transparent!important}body *{visibility:hidden!important}' + selector + ',' + selector + ' *{visibility:visible!important}' +
          selector + ' [data-compiled-children],' + selector + ' [data-compiled-children] *{visibility:hidden!important}' })
      return 'data:image/png;base64,' + bytes.toString('base64')
    },
    captureBackground: async ({ surface, layer }: any) => {
      await show(page, surface.id)
      const target = layer === 'project' ? '[data-compiled-course]' : '[data-compiled-root=' + JSON.stringify(surface.id) + ']'
      const paint = target + ' > [data-component-background-paint]'
      const bytes = await page.locator(paint).screenshot({ omitBackground: true,
        style: 'html,body{background:transparent!important}body *{visibility:hidden!important}' + paint + ',' + paint + ' *{visibility:visible!important}' })
      return 'data:image/png;base64,' + bytes.toString('base64')
    },
  })
  const { bytes, status, diagnostics, slideCount } = result
  report.pptx = { status, slideCount, diagnostics, slides: [] }
  if (!bytes.length) return
  await writeFile(join(out, 'slides.pptx'), bytes)
  const parts = unzipSync(bytes)
  for (let i = 1; i <= slideCount; i++) {
    const xml = new DOMParser().parseFromString(strFromU8(parts['ppt/slides/slide' + i + '.xml']), 'application/xml')
    if (xml.querySelector('parsererror')) throw Error('PPTX 第 ' + i + ' 页 XML 解析失败')
    const shapes = Array.from(xml.getElementsByTagName('p:sp'))
    const text = shapes.map(shape => Array.from(shape.getElementsByTagName('a:t')).map(t => t.textContent).join('')).filter(Boolean)
    report.pptx.slides.push({ page: i, nativeText: text, nativeShapesWithoutText: shapes.length - text.length,
      pictures: xml.getElementsByTagName('p:pic').length, links: xml.getElementsByTagName('a:hlinkClick').length })
  }
}

async function inspect(model: any) {
  const { project } = model
  const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  report.softwareRendering = process.env.Q17_SOFTWARE_RENDERING === '1'
  const browser = await chromium.launch({ executablePath: existsSync(chrome) ? chrome : chromium.executablePath(), headless: true,
    args:report.softwareRendering ? ['--disable-gpu'] : [] })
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
    stage = 'PPTX'
    try { await pptx(page, model) }
    catch (error) { report.pptx = { ...report.pptx, error: String(error) } }
    stage = '实点 ' + targetName
    await show(page, project.rootIds[0])
    const candidates = report.pages[0].objects.filter((obj: any) => project.instances[obj.id].name === targetName)
    if (candidates.length !== 1) throw Error('第一页可见对象中名称匹配 ' + candidates.length + ' 个，详见 report.json')
    await click(page, project.instances[candidates[0].id])
    if (report.errors.length) throw Error('播放报错 ' + report.errors.join(' / '))
  } finally { await browser.close() }
}

async function main() {
  await mkdir(out, { recursive: true })
  const start = performance.now()
  const { window } = new JSDOM('<!doctype html>')
  try {
    stage = 'GLX 冷读'
    const driver = source('./src/core/drivers/CourseV10Driver.ts').createCourseV10Driver()
    const model = driver.load(await readFile(file))
    const { project } = model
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
    console.log(JSON.stringify({ out, ok: report.ok, ms: report.ms, pages: report.pages.length, click: report.click, pptx: report.pptx?.status, pptxError: report.pptx?.error }))
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
