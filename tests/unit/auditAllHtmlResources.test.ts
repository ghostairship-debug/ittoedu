// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { parse as parseHtml, type DefaultTreeAdapterTypes } from 'parse5'
import { parse as parseJavaScript } from 'acorn'
import { extractHtmlResources, htmlResourceSources } from '../../src/core/htmlImport/extractHtmlResources'
import { readHtmlClosure } from '../../src/main/workbench/htmlImport/readHtmlClosure'
import { readSourceClosure } from '../../src/main/workbench/projectFiles/sourceClosure'
import { htmlPreviewContentSecurityPolicy } from '../../src/main/workbench/htmlPreview/htmlPreviewResponse'
import { portablePrograms } from '../../src/shared/html/modules/portablePrograms'
import { compileHtmlModules } from '../../src/main/workbench/htmlImport/compileHtmlModules'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { cssUrlReferences, resolveCssAssetReferences } from '../../src/shared/composition/projectReferences'
import { parseFlowHtml } from '../../src/shared/document/html'
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
const bytes = (text: string) => new TextEncoder().encode(text)
const svg = bytes('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>')
const extract = (html: string, files: Record<string, Uint8Array> = {}) => extractHtmlResources({ html, siblingFiles: new Map(Object.entries(files)) })
it('packs DOM dataset metadata while retaining actual URL assignments in the same script', async () => {
  const code = `function node(tag){const el=document.createElement(tag); el.type="button"; return el}
    const b=node("button"); b.dataset.action="sort";
    const label=b["dataset"]; label.action="update"; b.dataset.src="info"`
  const text = '<script>' + code + '</script>'
  const packed = await preparePortableHtml({ filename: 'index.html', text, bytes: bytes(text), siblingFiles: new Map() })
  expect(new TextDecoder().decode(packed)).toContain(code)
  const mixed = extract(`<img id="dataset"><script>${code};
    const form=document.createElement('form'); form.action="form-endpoint";
    window.dataset.src="named.png";
    const refs={dataset:new Image()};refs.dataset.src="photo.png";document.body.append(refs.dataset);
    function make(flag){if(flag)return refs;return node("button")} make(true).dataset.src="other.png";
    let target=b.dataset; target=new Image(); target.src="cover.png"</script>`)
  expect(mixed.diagnostics.filter(d => d.code === 'missing-relative-resource').map(d => d.reference))
    .toEqual(expect.arrayContaining(['form-endpoint', 'named.png', 'photo.png', 'other.png', 'cover.png']))
})

it('packs action labels on restored state while preserving genuine form destinations', async () => {
  const code = `function fresh(){return {current:null}}
    function valid(value){return value && value.ok}
    function restored(raw){const parsed=JSON.parse(raw);return valid(parsed)?parsed:null}
    let model=fresh(), selected=null
    function load(raw){
      const saved=restored(raw)
      if(saved)model=saved
      selected=model.current||{count:0}
      model.current=selected
      return JSON.stringify(model)
    }
    function update(){const row=selected;row.action=flag?'retry':'stop';row.action='confirm'}
    function reset(){model.current=null;selected=null}`
  const text = '<script src="state.js"></script>'
  const packed = await preparePortableHtml({ filename: 'index.html', text, bytes: bytes(text), siblingFiles: new Map([['state.js', bytes(code)]]) })
  expect(new TextDecoder().decode(packed)).toContain('confirm')
  for (const write of [
    'selected=document.createElement("form")',
    'selected ||= document.createElement("form")',
    '({selected}=document.forms)',
    'model.current=document.createElement("form")',
    'const alias=model;alias.current=document.createElement("form")',
    'function attach(target){target.current=document.createElement("form")}attach(model)',
    'model={current:document.createElement("form")}',
    'model=JSON.parse(raw,reviver)',
    'model=unknownFactory()',
  ]) {
    const mixed = extract(`<script>${code};${write};selected.action="submit"</script>`)
    expect(mixed.diagnostics, write).toContainEqual(expect.objectContaining({ code: 'missing-relative-resource', reference: 'submit' }))
  }
})

it('closes local site links while preserving navigation, script literals and a remote base origin', () => {
  const links = '<script type="module" src="/build/main.js?v=2"></script><link rel="stylesheet" href="/public/main.css">'
  const navigation = '<a href="/docs.html">文档</a>'
  const literal = `const example = '<link rel="stylesheet" href="/example.css">'`
  const siblingFiles = { 'build/main.js': bytes('export default 42'), 'public/main.css': bytes('main { color: red }') }
  const local = extract(links + navigation + `<script>${literal}</script>`, siblingFiles)
  expect(local.localReferences).toEqual(['build/main.js', 'public/main.css'])
  expect(local.html).toContain(navigation)
  expect(local.html).toContain(literal)
  const remote = extract('<base href="https://static.example/app/"><link rel="stylesheet" href="/public/main.css">', siblingFiles)
  expect(remote.localReferences).toEqual([])
  expect(remote.remoteReferences).toContainEqual(expect.objectContaining({ url: 'https://static.example/public/main.css' }))
})

function elements(html: string, tag: string) {
  const result: DefaultTreeAdapterTypes.Element[] = []
  const visit = (node: DefaultTreeAdapterTypes.Node) => { if ('tagName' in node && node.tagName === tag) result.push(node); if ('childNodes' in node) node.childNodes.forEach(visit) }
  visit(parseHtml(html)); return result
}
describe('R37–R40 resource counterexamples', () => {
  it('CA277 substitutes only module/classic string literals in the offline file', async () => {
    const key = 'a'.repeat(64)
    const code = 'const pattern=/cw-resource:' + key + '/; const source="cw-resource:' + key + '";'
    const html = '<script>' + code + '</script><script type="module" src="./main.js"></script>'
    const closure = { ...extract(html, { 'main.js': bytes('export ' + code) }),
      resources: [{ key, mediaType: 'image/png', bytes: Uint8Array.of(0), origins: [] }] }
    const output = await preparePortableHtml({ filename: 'index.html', text: html, closure }, [], { readerProfile: 'uncompressed' })
    const scripts = elements(new TextDecoder().decode(output), 'script')
    const body = (index: number) => (scripts[index].childNodes[0] as DefaultTreeAdapterTypes.TextNode).value
    const imports = JSON.parse(body(1)).imports
    const module = await (await fetch(Object.values(imports)[0] as string)).text()
    for (const source of [body(0), module]) {
      expect(source).toContain('/cw-resource:' + key + '/')
      expect(source).toContain('"data:image/png;base64,AA=="')
      expect(() => parseJavaScript(source, { ecmaVersion: 'latest', sourceType: 'module' })).not.toThrow()
    }
  })
  it('CA193 binds module-relative URLs to the delivered module bytes without a runtime lease', async () => {
    const output = await portablePrograms('<script type="module" src="./main.js"></script>', {
      'main.js': 'export const url=new URL("./helper.js",import.meta.url);', 'helper.js': 'export default 42;',
    }, compileHtmlModules)
    const script = elements(output, 'script')[0]
    const imports = JSON.parse((script.childNodes[0] as DefaultTreeAdapterTypes.TextNode).value).imports
    const sources = await Promise.all(Object.values(imports).map(async url => (await fetch(url as string)).text()))
    const main = sources.find(text => text.includes('new URL('))!
    expect(main).not.toContain('guoling-module-url:')
    const url = /new URL\("([^"]+)"\)/.exec(main)![1]
    const helper = await (await fetch(url)).text()
    expect(helper).toContain('42')
    expect(helper).toBe(sources.find(text => text !== main))
  })
  it('CA306 diagnoses inline event code while preserving usable Flow text', () => {
    const result = parseFlowHtml('<p><span onclick="this.textContent=\'答案2\'">点击查看</span></p>', { assets: {} })
    expect(result.blocks).toHaveLength(1); expect(result.diagnostics.some(issue => issue.code === 'flow-program')).toBe(true)
  })
  it('CA325 transports external String.raw source unchanged into classic data URLs', async () => {
    const source = 'window.lessonText=String.raw`</script>`;'
    const result = extract('<script src="lesson.js"></script>', { 'lesson.js': bytes(source) })
    const script = elements(result.html, 'script')[0]
    expect(JSON.parse(script.attrs.find(attribute => attribute.name === 'data-guoling-classic-source')!.value)).toBe(source)
    const output = await portablePrograms(result.html, result.modules, compileHtmlModules)
    const src = elements(output, 'script')[0].attrs.find(attribute => attribute.name === 'src')!.value
    expect(await (await fetch(src)).text()).toBe(source)
  })
  it('CA018 consumes an already-authorized supplied parent resource key', () => {
    const result = extract('<img src="../assets/p.svg">', { '../assets/p.svg': svg })
    expect(result.resources).toHaveLength(1); expect(result.diagnostics).toEqual([])
  })
  it('CA019 decodes child HTML and stylesheet BOMs before inlining', () => {
    const utf16 = (text: string) => new Uint8Array(Buffer.concat([Buffer.from([255, 254]), Buffer.from(text, 'utf16le')]))
    const result = extract('<iframe src="child.html"></iframe><link rel="stylesheet" href="style.css">', { 'child.html': utf16('<h1>中文课件</h1>'), 'style.css': utf16('h1::before{content:"中文样式"}') })
    expect(elements(result.html, 'iframe')[0].attrs.find(attribute => attribute.name === 'srcdoc')?.value).toContain('中文课件')
    expect(result.html).toContain('中文样式'); expect(result.html).not.toContain('\uFFFD')
  })
  it('CA020 closes handler and SVG filter image resources', () => {
    const result = extract('<button onclick="new Image().src=\'p.svg\';return false">图</button><svg><filter><feImage href="p.svg"/></filter></svg>', { 'p.svg': svg })
    expect(result.resources).toHaveLength(1); expect(result.html.match(/cw-resource:/g)?.length).toBe(2)
    expect(result.diagnostics.some(issue => issue.code === 'script-parse')).toBe(false)
  })
  it('CA021 decodes quoted and unquoted CSS escaped URLs', () => {
    for (const reference of ['url("my\\20 image.svg")', 'url(my\\ image.svg)']) {
      const result = extract(`<style>body{background:${reference}}</style>`, { 'my image.svg': svg })
      expect(result.resources).toHaveLength(1); expect(result.diagnostics).toEqual([])
    }
  })
  it('CA106 resolves remote base references before removing the base', () => {
    const result = extract('<base href="https://assets.example/lesson/"><img src="p.svg">')
    expect(result.html).not.toContain('<base'); expect(result.html).toContain('https://assets.example/lesson/p.svg')
    expect(htmlResourceSources(result.remoteReferences)).toEqual([{ url: 'https://assets.example/lesson/p.svg', usage: 'image' }])
  })
  it('CA107 keeps a certain media sink alongside unrelated data reflection', () => {
    const result = extract('<script>new Image().src="p.svg";Object.getOwnPropertyDescriptor({score:1},"score");</script>', { 'p.svg': svg })
    expect(result.resources).toHaveLength(1); expect(result.html).toContain('cw-resource:')
  })
  it('CA108 leaves a bad directory reference local and imports a healthy sibling', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'audit-html-'))
    try {
      await writeFile(path.join(root, 'lesson.html'), '<h1>正文</h1><img src="directory"><img src="p.svg">'); await mkdir(path.join(root, 'directory')); await writeFile(path.join(root, 'p.svg'), svg)
      const result = await readHtmlClosure({ htmlPath: path.join(root, 'lesson.html'), rootDir: root })
      expect(result.html).toContain('正文'); expect(result.resources).toHaveLength(1)
      expect(result.diagnostics.some(issue => issue.reference === 'directory')).toBe(true)
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  it('CA109 recognizes existing IMG and input-image URL consumers', () => {
    const result = extract('<img id="picture"><input type="image" src="https://image.example/button.png"><script>document.getElementById("picture").src="https://image.example/p.png";</script>')
    expect(htmlResourceSources(result.remoteReferences).filter(source => source.usage === 'image')).toHaveLength(2)
  })
  it('CA110 grants passive dependencies only from the already-authorized stylesheet origin', () => {
    const policy = htmlPreviewContentSecurityPolicy([], [], [{ usage: 'stylesheet', url: 'https://style.example/site.css' }])
    expect(policy.split('; ').find(rule => rule.startsWith('img-src'))).toContain('https://style.example')
    expect(policy.split('; ').find(rule => rule.startsWith('font-src'))).toContain('https://style.example')
    expect(policy).not.toContain('https://foreign.example')
  })
  it('CA038 captures CSS parent imports and their downstream files in root coordinates', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'audit-css-'))
    try {
      await mkdir(path.join(root, 'styles')); await mkdir(path.join(root, 'common')); await mkdir(path.join(root, 'images'))
      await writeFile(path.join(root, 'main.js'), 'import "./styles/theme.css";'); await writeFile(path.join(root, 'styles/theme.css'), '@import "../common/base.css";')
      await writeFile(path.join(root, 'common/base.css'), 'body{background:url("../images/p.svg")}'); await writeFile(path.join(root, 'images/p.svg'), svg)
      const result = await readSourceClosure({ filename: path.join(root, 'main.js'), rootDir: root, bytes: bytes('import "./styles/theme.css";'), text: 'import "./styles/theme.css";' })
      expect([...result.files.keys()]).toContain('images/p.svg')
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  it('CA142 resolves uppercase URL functions', () => {
    expect(resolveCssAssetReferences('body{background:URL(../assets/p.svg)}', { 'assets/p.svg': { assetId: 'p' } }, () => 'data:image/svg+xml,SVG')).toContain('url("data:image/svg+xml,SVG")')
  })
  it('CA274 leaves URL-looking strings and comments untouched', () => {
    const css = 'body::before{content:"url(../assets/p.svg)"}/*url(../assets/p.svg)*/'
    expect(cssUrlReferences(css)).toEqual([]); expect(resolveCssAssetReferences(css, { 'assets/p.svg': { assetId: 'p' } }, () => 'data:image/svg+xml,SVG')).toBe(css)
  })
  it('CA349 includes dependencies for the classic MIME domain supported by the runtime', () => {
    const result = extract('<script type="text/jscript" src="lesson.js"></script>', { 'lesson.js': bytes('new Image().src="p.svg";'), 'p.svg': svg })
    expect(result.resources).toHaveLength(1); expect(result.html).toContain('cw-resource:')
  })
  it('CA354 does not parse ignored body text of an external module', () => {
    const result = extract('<script type="module" src="main.js">fallback ??? invalid JS</script>', { 'main.js': bytes('export const answer=42;') })
    expect(result.modules?.['main.js']).toContain('answer'); expect(result.diagnostics.some(issue => issue.code === 'script-parse')).toBe(false)
  })
  it('CA371 retains the native disabled stylesheet and a portable URL for later enabling', () => {
    const result = extract('<link rel="stylesheet" id="theme" disabled href="theme.css">', { 'theme.css': bytes('body{color:red}') })
    const link = elements(result.html, 'link')[0]
    expect(link.attrs.some(attribute => attribute.name === 'disabled')).toBe(true)
    const href = link.attrs.find(attribute => attribute.name === 'href')!.value
    expect(href).toMatch(/^data:text\/css/); expect(decodeURIComponent(href)).toContain('body{color:red}')
    expect(elements(result.html, 'style')).toHaveLength(0)
  })
})
