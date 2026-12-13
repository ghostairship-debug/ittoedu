// From repository root with node --require tsx/cjs and NODE_PATH pointing to dependencies.
const { existsSync, readFileSync } = require('node:fs')
const { appendFile, mkdir, readFile, writeFile } = require('node:fs/promises')
const { createRequire, registerHooks } = require('node:module')
const { dirname, join, resolve } = require('node:path')
const { pathToFileURL } = require('node:url')
const { build } = require('esbuild')
const { JSDOM } = require('jsdom')
const { chromium } = require('playwright')

const root = resolve('output/amp-r6/base')
const source = createRequire(join(root, 'package.json'))
const modules = dirname(dirname(require.resolve('esbuild/package.json')))
const delta = resolve('output/amp-r6/delta')
const viewport = { width: 1280, height: 720 }
const task = '先关掉手电，再看白布上停了几只蛾。'

// Resolve lazy .js imports of the generated TypeScript sources as in node --import tsx.
require('tsx/esm/api').register()
// The component compiler uses import('esbuild'), which ignores NODE_PATH.
const esbuildUrl = pathToFileURL(require.resolve('esbuild')).href
registerHooks({ resolve(specifier, context, next) {
  return next(specifier === 'esbuild' ? esbuildUrl : specifier, context)
} })

async function exporter() {
  const { target } = source('./src/shared/browser/compatibilityTarget.json')
  const { outputFiles } = await build({
    absWorkingDir: root, nodePaths: [modules], entryPoints: ['src/player/componentPlatform/compiledEntry.ts'],
    bundle: true, write: false, format: 'iife', globalName: 'CoursewareCompiledPlayer', platform: 'browser', target, minify: true,
    plugins: [{ name: 'raw', setup(plugin) {
      plugin.onResolve({ filter: /\?raw$/ }, a => ({ path: resolve(a.resolveDir, a.path.slice(0, -4)), namespace: 'raw' }))
      plugin.onLoad({ filter: /.*/, namespace: 'raw' }, async a => ({ contents: await readFile(a.path, 'utf8'), loader: 'text' }))
    } }],
  })
  // Provide the build-time virtual bundle and the font assets outside the isolated source tree.
  const loader = source.resolve('./src/renderer/export/loadCompiledPlayerBundle.ts')
  source.cache[loader] = { id: loader, filename: loader, loaded: true, exports: { loadCompiledPlayerBundle: () => outputFiles[0].text } }
  const { resolveBundledFontDescriptors } = source('./src/shared/fonts/bundledFontSources.ts')
  source('./src/renderer/export/bundledFontEmbedding.ts').registerBundledFontEmbedSource(families =>
    resolveBundledFontDescriptors(modules).filter(font => families.includes(font.family)).map(font => ({
      ...font, licenseText: readFileSync(font.license.noticePath, 'utf8'),
      faces: font.faces.map(face => ({ ...face, bytes: readFileSync(join(modules, face.specifier)) })),
    })))
  const { buildComponentHtml } = source('./src/renderer/export/componentPlatform/buildHtml.ts')
  const { InMemoryComponentCompilation } = source('./src/core/components/compilation/InMemoryComponentCompilation.ts')
  const { createEsbuildComponentCompiler } = source('./src/main/workbench/contentApply/compilation/esbuildComponentCompiler.ts')
  return model => {
    const compiler = new InMemoryComponentCompilation(createEsbuildComponentCompiler())
    return buildComponentHtml({ model }, compiler.compile.bind(compiler))
  }
}

async function snapshot(page, path, instances) {
  const state = await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    await Promise.allSettled(document.getAnimations().filter(a => a.effect?.getComputedTiming().endTime < 1500).map(a => a.finished))
    const objects = Array.from(document.querySelectorAll('[data-compiled-node]'))
      .filter(n => n.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
      .map(n => {
        const { x, y, width, height } = n.getBoundingClientRect()
        return { id: n.dataset.compiledNode, text: n.innerText, x, y, width, height }
      }).filter(n => n.x + n.width > 0 && n.y + n.height > 0 && n.x < innerWidth && n.y < innerHeight)
    return { location: window.coursePlayer.navigation.read().locationId, text: document.body.innerText, objects }
  })
  for (const item of state.objects) item.name = instances[item.id]?.name
  await page.screenshot({ path })
  return state
}

async function play(page, report, out, project) {
  page.setDefaultTimeout(7000)
  page.on('pageerror', error => report.errors.push(error.message))
  page.on('console', msg => {
    if (msg.type() === 'error') report.errors.push(msg.text())
    if (msg.type() === 'warning') report.warnings.push(msg.text())
  })
  page.on('request', req => { if (/^https?:/i.test(req.url())) report.external.push(req.url()) })
  await page.goto(pathToFileURL(join(out, 'play.html')).href)
  await page.waitForFunction(() => window.coursePlayer || window.__coursePlaybackFailed)
  await page.evaluate(async () => { await window.coursePlayerReady })
  const before = report.before = await snapshot(page, join(out, 'before.png'), project.instances)
  const title = before.objects.find(n => n.id === 'title')
  if (!title) throw Error('首屏未找到原生标题 title')
  const point = { x: title.x + title.width / 2, y: title.y + title.height / 2 }
  const hit = await page.evaluate(({ x, y }) => {
    window.addEventListener('click', e => {
      window.__titleClick = { trusted: e.isTrusted, x: e.clientX, y: e.clientY,
        path: e.composedPath().map(n => n.dataset?.compiledNode).filter(Boolean) }
    }, { capture: true, once: true })
    return document.elementFromPoint(x, y)?.closest('[data-compiled-node]')?.dataset.compiledNode
  }, point)
  const click = report.click = { point, hit }
  await page.mouse.click(point.x, point.y)
  click.event = await page.evaluate(() => window.__titleClick)
  await page.waitForTimeout(240)
  const after = report.after = await snapshot(page, join(out, 'after.png'), project.instances)
  const hint = before.objects.find(n => n.name?.endsWith('提示') && n.text)
  const hintAfter = after.objects.find(n => n.id === hint?.id)
  const hasTask = state => state.objects.some(n => n.text === task)
  report.observations = {
    hitTitle: Boolean(click.event?.trusted && click.event.path.includes('title')),
    taskAppeared: !hasTask(before) && hasTask(after),
    promptBefore: hint?.text ?? null, promptAfter: hintAfter?.text ?? null,
    promptDisappeared: Boolean(hint && !hintAfter),
    promptRetained: Boolean(hint && hintAfter?.text === hint.text),
  }
  const r = report.observations
  report.ok = r.hitTitle && r.taskAppeared && (report.case === 'bay' ? r.promptDisappeared : r.promptRetained) && !report.errors.length
}

async function run(id, publish, browser) {
  const file = id + '-linked.glx', out = join(delta, 'play', id)
  await mkdir(out, { recursive: true })
  const report = { case: id, file, viewport, browser: browser.version(), softwareRendering: true, offline: true,
    ok: false, errors: [], warnings: [], external: [] }
  try {
    const driver = source('./src/core/drivers/CourseV10Driver.ts').createCourseV10Driver()
    const model = driver.load(await readFile(join(delta, file)))
    report.revision = model.project.revision
    const { html, diagnostics, offlinePrepared } = await publish(model)
    report.export = { diagnostics, offlinePrepared }
    await writeFile(join(out, 'play.html'), html)
    const page = await browser.newPage({ viewport, offline: true })
    try { await play(page, report, out, model.project) } finally { await page.close() }
  } catch (error) {
    report.errors.push(error.stack || String(error))
  }
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2))
  if (!report.ok) {
    process.exitCode = 1
    await appendFile(join(out, 'failed.jsonl'), JSON.stringify(report) + '\n')
  }
  console.log(JSON.stringify({ id, ok: report.ok, ...report.observations, errors: report.errors }))
}

async function main() {
  const { window } = new JSDOM('<!doctype html>')
  const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  let browser
  try {
    for (const key of ['window','document','DOMParser','Element','Text','Node','HTMLElement','HTMLDivElement','HTMLStyleElement','HTMLTemplateElement',
      'HTMLCanvasElement','SVGElement','XMLSerializer','NodeFilter','getComputedStyle','CSSStyleSheet','CSSRule','CSSStyleRule','CSSMediaRule','CSS',
      'HTMLInputElement','HTMLAnchorElement','HTMLButtonElement','HTMLImageElement','HTMLLabelElement','HTMLTableElement','HTMLTextAreaElement','HTMLSelectElement'])
      globalThis[key] = window[key]
    const publish = await exporter()
    browser = await chromium.launch({ executablePath: existsSync(chrome) ? chrome : chromium.executablePath(), args: ['--disable-gpu'] })
    for (const id of ['flint', 'bay']) if (process.argv.length === 2 || process.argv.slice(2).includes(id)) await run(id, publish, browser)
  } finally {
    await browser?.close()
    window.close()
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
