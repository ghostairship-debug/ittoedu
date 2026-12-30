// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { webModuleCompilationInput } from '../../src/shared/html/modules/moduleGraph'
import { portablePrograms } from '../../src/shared/html/modules/portablePrograms'
import { compileHtmlModules } from '../../src/main/workbench/htmlImport/compileHtmlModules'
import { extractHtmlResources } from '../../src/core/htmlImport/extractHtmlResources'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { artifactGroupInput } from '../../src/core/tools/artifactGroup'

let browser: Awaited<ReturnType<typeof launchTestChromium>>
beforeAll(async () => { browser = await launchTestChromium() })
afterAll(async () => { await browser?.close() })
async function execute(html: string) {
  const page = await browser.newPage()
  try {
    await page.context().setOffline(true)
    await page.setContent(html)
    return await page.evaluate(() => ({ ...document.body.dataset }))
  } finally { await page.close() }
}

const bytes = (source: string) => new TextEncoder().encode(source)
it('opens typed local JSON imports offline in an uncompressed reader without changing the source', async () => {
  const text = '<body><script type="module" src="./main.js"></script>'
  const main = `import data from "./data.json" with { type: "json" };
    import { again } from "./more.js";
    const loaded = await import("./data.json", { with: { type: "json" } });
    document.body.textContent = [data.answer, data === again, data === loaded.default].join("/");`
  const closure = extractHtmlResources({ html: text, siblingFiles: new Map([
    ['main.js', bytes(main)], ['data.json', bytes('{"answer":42}')],
    ['more.js', bytes('export { default as again } from "./data.json" with { "type": "json" };')],
  ]) })
  const html = await preparePortableHtml({ filename: 'index.html', text, closure }, [], { readerProfile: 'uncompressed' })
  expect(closure.modules?.['main.js']).toBe(main)
  const dir = await mkdtemp(join(tmpdir(), 'json-reader-'))
  try {
    const file = join(dir, 'index.html')
    await writeFile(file, html)
    const page = await browser.newPage({ offline: true })
    try {
      const errors: string[] = []
      page.on('pageerror', error => errors.push(error.message))
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
      await page.goto(pathToFileURL(file).href)
      await page.getByText('42/true/true', { exact: true }).waitFor({ timeout: 3000 })
      expect(errors).toEqual([])
    } finally { await page.close() }
  } finally { await rm(dir, { recursive: true, force: true }) }
})

it('leaves native JSON imports and nonliteral import options intact', async () => {
  const result = await compileHtmlModules({ entry: 'main.js', files: {
    'main.js': `import data from 'data:application/json,42' with {type:'json'};
      export const value = import('./data.json', {with:{type:readType()}}); console.log(data)`,
    'data.json': '{}',
  } })
  if (result.status !== 'ready') throw new Error('Expected compiled modules')
  const code = result.artifact.modules!['main.js'].code
  expect(code).toMatch(/data:application\/json,42" with \{ type: "json" \}/)
  expect(code).toContain('readType()')
})

it('loads a local JSON module offline with shared dynamic options and reads its getters only once', async () => {
  const text = '<body><script type="module" src="./main.js"></script>'
  const main = `import original from "./data.json" with { type: "json" };
    let reads = 0;
    const options = { get with() { ++reads; return { get type() { ++reads; return "json" } } } };
    try {
      const loaded = await import("./data.json", options);
      const rejection = await import("./data.json", { get with() { throw new Error("stopped") } }).catch(e => e.message);
      const invalid = await import("./data.json", { with: { type: "other" } }).catch(() => "rejected");
      document.body.dataset.result = [loaded.default.answer, original === loaded.default, reads, rejection, invalid].join("/");
    } catch (error) { document.body.dataset.result = error.message }`
  const closure = extractHtmlResources({ html: text, siblingFiles: new Map([
    ['main.js', bytes(main)], ['data.json', bytes('{"answer":42}')],
  ]) })
  const html = await preparePortableHtml({ filename: 'index.html', text, closure })
  const page = await browser.newPage({ offline: true })
  try {
    await page.setContent(new TextDecoder().decode(html))
    await page.waitForFunction(() => !!document.body.dataset.result, null, { timeout: 3000 })
    expect(await page.locator('body').getAttribute('data-result')).toBe('42/true/2/stopped/rejected')
  } finally { await page.close() }
})

describe('R39/R41/R42/R87 native source counterexamples', () => {
  it('recognizes a module type written with an HTML character reference', () => {
    const prepared = webModuleCompilationInput({ html: '<script type="m&#111;dule">export const answer = 42</script>' })
    expect(prepared?.input.files[prepared.input.entry]).toContain('export const answer = 42')
  })

  it('closes nested media URL objects through extraction, compilation and runtime resource binding', async () => {
    const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64'))
    const wav = new Uint8Array(46), header = new DataView(wav.buffer)
    wav.set(bytes('RIFF'), 0); header.setUint32(4, 38, true); wav.set(bytes('WAVEfmt '), 8)
    header.setUint32(16, 16, true); header.setUint16(20, 1, true); header.setUint16(22, 1, true)
    header.setUint32(24, 8000, true); header.setUint32(28, 16000, true); header.setUint16(32, 2, true); header.setUint16(34, 16, true)
    wav.set(bytes('data'), 36); header.setUint32(40, 2, true)
    const text = '<script type="module" src="./scenes/main.js"></script>'
    const extracted = extractHtmlResources({ html: text, siblingFiles: new Map([
      ['scenes/main.js', bytes('export const photo = new URL("../media/pixel.png", import.meta.url); export const sound = new URL("../media/tone.wav", import.meta["url"]).href; Object.assign(document.body.dataset, {photo, sound, url: photo instanceof URL, answer:(await import("../helper.js")).value});')],
      ['helper.js', bytes('export const value = 42;')], ['media/pixel.png', png], ['media/tone.wav', wav],
    ]) })
    expect(extracted.resources.map(resource => resource.mediaType).sort()).toEqual(['audio/wav', 'image/png'])
    expect(extracted.modules?.['helper.js']).toContain('42')
    const result = await execute(new TextDecoder().decode(await preparePortableHtml(
      { filename: 'index.html', text, closure: extracted }, [], { readerProfile: 'uncompressed' })))
    expect(result.url).toBe('true')
    expect(result.answer).toBe('42')
    expect(new Uint8Array(await (await fetch(result.photo!)).arrayBuffer())).toEqual(png)
    expect(new Uint8Array(await (await fetch(result.sound!)).arrayBuffer())).toEqual(wav)
  })
  it.each([
    'export function asset(URL) { return new URL("./photo.png", import.meta.url); }',
    'import.meta.url = "https://example.test/changed.js"; export const asset = new URL("./photo.png", import.meta.url);',
  ])('preserves non-native or mutable-base URL constructors without inventing local media (%s)', source => {
    const result = extractHtmlResources({ html: '<script type="module" src="./main.js"></script>', siblingFiles: new Map([
      ['main.js', bytes(source)], ['photo.png', new Uint8Array([1, 2, 3])],
    ]) })
    expect(result.resources).toEqual([])
    expect(result.modules?.['main.js']).toBe(source)
  })
  it('CA038 closes newly edited CSS imports through the current supplied modules', async () => {
    const result = await compileHtmlModules({ entry: 'main.js', files: { 'main.js': 'import "./theme.css";', 'theme.css': '@import "./nested.css";body{color:red}', 'nested.css': 'body{background:url(cw-resource:image)}' } })
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') throw new Error('ready')
    expect(result.artifact.modules!['theme.css'].code).toContain('cw-resource:image')
    expect(result.artifact.modules!['theme.css'].code).not.toContain('@import')
  })
  it('CA037 accepts a literal percent filename alongside healthy modules', () => {
    const prepared = webModuleCompilationInput({ html: '<script type="module" src="progress100%.js"></script><script type="module" src="healthy.js"></script>', modules: { 'progress100%.js': 'export default 1', 'healthy.js': 'export default 2' } })!
    expect(Object.values(prepared.entries)).toEqual(['progress100%.js', 'healthy.js'])
    expect(Object.keys(prepared.input.files)).toEqual(['progress100%.js', 'healthy.js'])
  })
  it('CA191 compiles a shared root and its self-import as one singleton, but distinguishes overrides', async () => {
    const html = '<script type="importmap">{"imports":{"Self":"./main.js"}}</script><script type="module" src="./main.js"></script>'
    const modules = { 'main.js': 'import { token as selfToken } from "Self"; export const token={}; document.body.dataset.same=selfToken===token;' }
    expect(await execute(await portablePrograms(html, modules, compileHtmlModules))).toEqual({ same: 'true' })
    const override = html.replace('./main.js', './other.js')
    expect(await execute(await portablePrograms(override, { ...modules, 'other.js': 'export const token={}' }, compileHtmlModules))).toEqual({ same: 'false' })
  })
  it('CA192 avoids inline entry collisions only within its own basename', async () => {
    const prepared = webModuleCompilationInput({ html: '<base href="child/"><script type="module">import "./helper.js";</script><script type="module" src="__html_module_root_0.js"></script>', modules: { 'child/__html_module_root_0.js': 'export default 1;', 'child/helper.js': 'export default 2;' } })!
    expect(prepared.entries['0']).toBe('child/___html_module_root_0.js')
    const result = await compileHtmlModules(prepared.input)
    if (result.status !== 'ready') throw new Error('ready')
    expect(result.artifact.diagnostics).toEqual([])
    expect(result.artifact.modules!['child/___html_module_root_0.js'].imports[0].path).toBe('child/helper.js')
  })
  it('CA193 projects import metadata onto the original logical source coordinates', async () => {
    const result = await compileHtmlModules({ entry: 'child/main.js', files: { 'child/main.js': 'export const url=new URL("./helper.js",import.meta.url);', 'child/helper.js': 'export const value=42;' } })
    if (result.status !== 'ready') throw new Error('ready')
    const code = result.artifact.modules!['child/main.js'].code
    expect(code).not.toContain('import.meta.url')
    expect(result.artifact.modules!['child/helper.js']).toBeDefined()
    expect(result.artifact.modules!['child/main.js'].moduleUrls).toEqual(['child/helper.js'])
    const modules = { 'child/main.js': 'document.body.dataset.url = new URL("./helper.js",import.meta.url);', 'child/helper.js': 'export const value=42;' }
    const { url } = await execute(await portablePrograms('<script type="module" src="child/main.js"></script>', modules, compileHtmlModules))
    expect(await (await fetch(url!)).text()).toContain('42')
  })
  it('CA284 normalizes local base and accepted relative source keys in data input', async () => {
    const prepared = webModuleCompilationInput({ html: '<base href="child/"><script type="module" src="./main.js"></script>', modules: { './child/main.js': 'export const value=42;' } })!
    expect(prepared.input.files).toEqual({ 'child/main.js': 'export const value=42;' }); expect(prepared.entries['0']).toBe('child/main.js')
    const result = await compileHtmlModules(prepared.input)
    if (result.status !== 'ready') throw new Error('ready')
    expect(result.artifact.diagnostics).toEqual([])
  })
  it('CA373 captures an author local import map and rewrites its bare alias to the same graph', async () => {
    const source = '<script type="importmap">{"imports":{"lesson-math":"./math.js"}}</script><script type="module">import {answer} from "lesson-math";export {answer};</script>'
    const extracted = extractHtmlResources({ html: source, siblingFiles: new Map([['math.js', bytes('export const answer=42;')]]) })
    expect(extracted.modules?.['math.js']).toContain('answer')
    const prepared = webModuleCompilationInput({ html: extracted.html, modules: extracted.modules })!
    const result = await compileHtmlModules(prepared.input)
    if (result.status !== 'ready') throw new Error('ready')
    expect(result.artifact.diagnostics).toEqual([])
    const entry = prepared.entries['1']
    expect(result.artifact.modules![entry].imports[0].path).toBe('math.js'); expect(result.artifact.modules!['math.js']).toBeDefined()
  })
  it('CA382 admits legitimate UTF8 program NUL characters without misclassifying binary encodings', async () => {
    const source = 'export default {mount(){return "\0"}};'
    const group = (bytes: Uint8Array) => artifactGroupInput('main.js', [{ name: 'main.js', bytes }])
    const input = group(bytes(source))
    expect(input.text).toBe(source)
    expect(group(new Uint8Array([255, 254, 0])).text).toBeUndefined()
    expect(await compileHtmlModules({ entry: 'main.js', files: { 'main.js': input.text! } })).toMatchObject({
      status: 'ready', artifact: { diagnostics: [] },
    })
  })
  it('preserves a local image imported from JavaScript without decoding the image as source text', async () => {
    const text = '<script type="module" src="./scenes/main.js"></script>'
    const bytesOfImage = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0, 255)
    const closure = extractHtmlResources({ html: text, siblingFiles: new Map([
      ['scenes/main.js', bytes('import photo from "../pixel.png";document.body.dataset.photo=photo;')],
      ['pixel.png', bytesOfImage],
    ]) })
    expect(closure.resources).toHaveLength(1)
    const result = await execute(new TextDecoder().decode(await preparePortableHtml({ filename: 'index.html', text, closure })))
    expect(result.photo).toMatch(/^data:image\/png;base64,/)
    expect(new Uint8Array(await (await fetch(result.photo!)).arrayBuffer())).toEqual(bytesOfImage)
  })
  it('CA280 keeps distinct escaped color and font variables through the standard stylesheet compiler', async () => {
    const text = '<link rel="stylesheet" href="theme.css"><p id="red">one</p><p id="blue">two</p><p id="green">three</p>'
    const stylesheet = String.raw`:root{
      --accent\.primary:#ff0000; --accent-primary:#0000ff; --accent_2e_primary:#00ff00;
      --body\.main:serif; --body-main:sans-serif;
    }
    #red{color:var(--accent\.primary);font-family:var(--body\.main)}
    #blue{color:var(--accent-primary);font-family:var(--body-main)}
    #green{color:var(--accent_2e_primary)}`
    const closure = extractHtmlResources({ html: text, siblingFiles: new Map([['theme.css', bytes(stylesheet)]]) })
    const html = await preparePortableHtml({ filename: 'index.html', text, closure })
    const page = await browser.newPage()
    try {
      await page.context().setOffline(true)
      await page.setContent(new TextDecoder().decode(html))
      const styles = await page.locator('p').evaluateAll(items => items.map(item => {
        const style = getComputedStyle(item)
        return { color: style.color, family: style.fontFamily }
      }))
      expect(styles.map(style => style.color)).toEqual(['rgb(255, 0, 0)', 'rgb(0, 0, 255)', 'rgb(0, 255, 0)'])
      expect(styles.slice(0, 2).map(style => style.family)).toEqual(['serif', 'sans-serif'])
    } finally { await page.close() }
  })
})
