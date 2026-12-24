// @vitest-environment node
import { expect, it } from 'vitest'
import { extractHtmlResources, type JavaScriptAnalysisCache } from '../../src/core/htmlImport/extractHtmlResources'

const bytes = (text: string) => new TextEncoder().encode(text)
const json = bytes('[{"name":"原始数据","count":0}]')
const script = (source: string) => `<script>${source}</script>`

it('separates class records and scoped fetch definitions from real resource uses', () => {
  const code = [
    'class Reader { clear(){this.cur=null} next(){this.cur={data:""}} read(){this.cur.data="text"} }',
    'const api={fetch:(url,opts)=>window.fetch(url,{...opts,signal:opts?.signal??scope.signal})}',
  ].join(';')
  const inspect = (extra: string) => extractHtmlResources({ html: script(code + ';' + extra), portableData: true })
  const standalone = inspect('')
  expect(standalone.localReferences).toEqual([])
  expect(standalone.diagnostics).toEqual([])
  const used = inspect('api.fetch("data.json"); class Viewer { open(){this.cur=document.createElement("object");this.cur.data="chart.svg"} }')
  expect(used.localReferences).toEqual(['chart.svg'])
  expect(used.diagnostics.some(issue => issue.code === 'unsupported-network-sink')).toBe(true)
  const mixed = inspect('class Box { cur=document.querySelector("object"); clear(){this.cur={data:""}} use(){this.cur.data="other.svg"} }')
  expect(mixed.localReferences).toEqual(['other.svg'])
})

it('captures a literal data request for offline use without changing normal script analysis', () => {
  const html = script("const label = './items.json'; fetch('./items.json').then(r => r.json())")
  const javascriptAnalysisCache: JavaScriptAnalysisCache = new Map()
  const input = { html, javascriptAnalysisCache, siblingFiles: new Map([['items.json', json]]) }
  const result = extractHtmlResources({ ...input, portableData: true })
  expect(result.localReferences).toEqual(['items.json'])
  expect(result.resources).toMatchObject([{ mediaType: 'application/json', bytes: json }])
  expect(result.html).toContain(`const label = './items.json'; fetch("cw-resource:${result.resources[0]!.key}").then(r => r.json())`)
  expect(result.diagnostics).toEqual([])
  const normal = extractHtmlResources(input)
  expect(normal.html).toBe(html)
  expect(normal.localReferences).toEqual([])
  expect(normal.diagnostics.some(issue => issue.code === 'unsupported-network-sink')).toBe(true)
})

it('resolves external scripts and imported modules against the document and site root', () => {
  const model = new Uint8Array([103, 108, 84, 70, 0, 255, 128])
  const result = extractHtmlResources({ portableData: true,
    html: '<base href="viewer/"><script src="js/load.js"></script><script type="module">import "./js/read.js"</script>',
    siblingFiles: new Map([
      ['viewer/js/load.js', bytes("window.fetch('data/表%20格.csv?v=1').then(r => r.text())")],
      ['viewer/js/read.js', bytes("globalThis.fetch('/data/model.glb').then(r => r.arrayBuffer())")],
      ['viewer/data/表 格.csv', bytes('a,b\r\n1,2')],
      ['data/model.glb', model],
    ]),
  })
  expect(result.diagnostics).toEqual([])
  expect(result.resources).toMatchObject([{ mediaType: 'text/csv', bytes: bytes('a,b\r\n1,2') },
    { mediaType: 'model/gltf-binary', bytes: model }])
  expect(result.html).toContain(`window.fetch("cw-resource:${result.resources[0]!.key}")`)
  expect(result.modules?.['viewer/js/read.js']).toContain(`globalThis.fetch("cw-resource:${result.resources[1]!.key}").then(r => r.arrayBuffer())`)
})

it('keeps a nested frame relative to its own document and reports the missing parent data path', () => {
  const result = extractHtmlResources({ portableData: true,
    html: '<iframe src="nested/child.html"></iframe>' + script('fetch("./items.json")'),
    siblingFiles: new Map([['nested/child.html', bytes(script('fetch(`items.txt`)'))], ['nested/items.txt', bytes('child')]]) })
  expect(result.localReferences).toEqual(['nested/child.html', 'nested/items.txt', 'items.json'])
  expect(result.resources).toMatchObject([{ mediaType: 'text/plain', bytes: bytes('child') }])
  expect(result.diagnostics).toMatchObject([{ code: 'missing-relative-resource', reference: 'items.json' }])
  expect(result.html).toContain('fetch("./items.json")')
})

it('retains diagnostics on remote, dynamic, shadowed, non-read and unrelated fetch calls', () => {
  for (const html of [
    script("fetch('https://example.invalid/items.json')"), script("fetch('//example.invalid/items.json')"),
    script('fetch(`data/${id}.json`)'), script('fetch(path)'), script("fetch('./scene.gltf')"),
    script("fetch('../items.json')"), script("client.fetch('items.json')"),
    script("function read(fetch){return fetch('items.json')}"), script("fetch('items.json',{method:'POST'})"),
    '<base href="https://example.invalid/">' + script("fetch('items.json')"),
  ]) {
    const result = extractHtmlResources({ html, portableData: true, siblingFiles: new Map([['items.json', json]]) })
    expect(result.resources, html).toEqual([])
    expect(result.localReferences, html).toEqual([])
    expect(result.diagnostics.some(issue => issue.code === 'unsupported-network-sink'), html).toBe(true)
  }
  const mixed = extractHtmlResources({ html: script("fetch('items.json'); const read=fetch; read(path)"),
    portableData: true, siblingFiles: new Map([['items.json', json]]) })
  expect(mixed.resources).toHaveLength(1)
  expect(mixed.diagnostics.some(issue => issue.code === 'unsupported-network-sink')).toBe(true)
})

it('keeps Vite module-relative data URLs distinct from fetch paths relative to the document', () => {
  const code = [
    'fetch(new URL(``+new URL(`part-x.glb`,import.meta.url).href,``+import.meta.url).href)',
    'fetch(new URL("./items.json", import.meta.url))',
    'fetch("./items.json")',
  ].join(';')
  const model = new Uint8Array([0, 255, 1])
  const result = extractHtmlResources({ portableData: true, html: '<script type="module" src="assets/app.js"></script>',
    siblingFiles: new Map([['assets/app.js', bytes(code)], ['assets/part-x.glb', model], ['assets/items.json', json], ['items.json', bytes('[]')]]) })
  expect(result.localReferences).toEqual(['assets/app.js', 'assets/part-x.glb', 'assets/items.json', 'items.json'])
  expect(result.resources.map(item => item.bytes)).toEqual([model, json, bytes('[]')])
  expect(result.modules?.['assets/app.js']).toContain('new URL("cw-resource:')
  expect(result.diagnostics.filter(issue => issue.code === 'unsupported-network-sink')).toEqual([])
})

it('keeps a request unresolved when the module URL has a different base or a modified constructor', () => {
  for (const code of [
    'fetch(new URL("items.json", "https://example.invalid/"))',
    'const URL = custom; fetch(new URL("items.json", import.meta.url))',
    'fetch(new URL(prefix + "items.json", import.meta.url))',
    'import.meta.url = "https://example.invalid/"; fetch(new URL("items.json", import.meta.url))',
  ]) {
    const result = extractHtmlResources({ portableData: true, html: '<script type="module">' + code + '</script>',
      siblingFiles: new Map([['items.json', json]]) })
    expect(result.localReferences, code).toEqual([])
    expect(result.diagnostics.some(issue => issue.code === 'unsupported-network-sink'), code).toBe(true)
  }
})

it('preserves an already embedded data request on another offline export', () => {
  const html = script(`fetch("data:application/json;base64,${Buffer.from(json).toString('base64')}")`)
  expect(extractHtmlResources({ html, portableData: true })).toMatchObject({ html, localReferences: [], resources: [], diagnostics: [] })
})
