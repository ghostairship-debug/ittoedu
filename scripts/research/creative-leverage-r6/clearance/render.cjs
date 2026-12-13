/** The archived GLX driver, edit operation and HTML exporter. No workbench session. */
require('tsx/esm/api').register()
require('tsx/cjs')
const { resolve } = require('node:path')
const { readFileSync, writeFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const { JSDOM } = require('jsdom')
const lab = resolve(__dirname, '../../../../output/amp-r6')
const source = createRequire(resolve(lab, 'base/package.json'))
const { CourseV10Driver } = source('./src/core/drivers/CourseV10Driver.ts')
const { captureComponentOperation } = source('./src/core/drivers/courseV10Operations.ts')
const driver = new CourseV10Driver()

function editCopy(model, edit, path) {
  const next = driver.apply(model, captureComponentOperation(model.project, [edit], []))
  if (!path) return next
  writeFileSync(path, driver.serialize(next))
  return driver.load(readFileSync(path))
}

// Reuse each sample's actual archived player. Only the payload is rebuilt.
// JSDOM is the DOM adapter used in round5/methods/render/run.ts. Measurements
// and clicks run in Chrome, never in JSDOM.
const { window } = new JSDOM('<!doctype html>')
for (const key of ['window','document','DOMParser','Element','Text','Node','HTMLElement','HTMLDivElement',
  'HTMLStyleElement','HTMLTemplateElement','HTMLCanvasElement','SVGElement','XMLSerializer','NodeFilter',
  'getComputedStyle','CSSStyleSheet','CSSRule','CSSStyleRule','CSSMediaRule','CSS','HTMLInputElement',
  'HTMLAnchorElement','HTMLButtonElement','HTMLImageElement','HTMLLabelElement','HTMLTableElement',
  'HTMLTextAreaElement','HTMLSelectElement']) globalThis[key] = window[key]

let bundle
const loader = source.resolve('./src/renderer/export/loadCompiledPlayerBundle.ts')
require.cache[loader] = { filename: loader, id: loader, loaded: true, exports: { loadCompiledPlayerBundle: () => bundle } }
source('./src/renderer/export/bundledFontEmbedSourceNode.ts')
const { buildComponentHtml } = source('./src/renderer/export/componentPlatform/buildHtml.ts')
const { InMemoryComponentCompilation } = source('./src/core/components/compilation/InMemoryComponentCompilation.ts')
const { createEsbuildComponentCompiler } = source('./src/main/workbench/contentApply/compilation/esbuildComponentCompiler.ts')
const compiler = new InMemoryComponentCompilation(createEsbuildComponentCompiler())

function sample(name) {
  const dir = resolve(lab,'fixtures/round5',name)
  const html = readFileSync(resolve(dir,'play.html'),'utf8')
  const scripts = new JSDOM(html).window.document.scripts
  bundle = Array.from(scripts, el => el.textContent).find(text => text.includes('var CoursewareCompiledPlayer='))
  if (!bundle) throw Error('missing frozen player for ' + name)
  return driver.load(readFileSync(resolve(dir,'original.glx')))
}

async function publish(model) {
  const result = await buildComponentHtml({model}, compiler.compile.bind(compiler))
  if (!result.offlinePrepared || result.diagnostics.length) throw Error(JSON.stringify(result.diagnostics))
  return result.html
}

module.exports = { sample, publish, editCopy, lab }
