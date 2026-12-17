// @vitest-environment jsdom
import { mkdtemp, mkdir, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { extractHtmlResources } from '../../src/main/workbench/htmlImport/extractHtmlResources'
import { captureHtmlClosure, readHtmlClosure } from '../../src/main/workbench/htmlImport/readHtmlClosure'
import { validateHtmlImport } from '../../src/main/workbench/htmlImport/validateHtmlImport'
import { createHtmlDocumentRuntimeSource } from '../../src/shared/runtime/htmlDocumentSource'

const png = Uint8Array.of(137, 80, 78, 71, 1, 2, 3, 4)
const uri = `data:image/png;base64,${Buffer.from(png).toString('base64')}`

describe('HTML import closure', () => {
  it('completes a named dynamic directory even when an older snapshot already holds one of its images', async () => {
    const files = new Map([['pictures/one.png', png], ['pictures/two.png', Uint8Array.of(...png, 9)]])
    let reads = 0
    const result = await captureHtmlClosure({ html: '<script>const P="pictures/";target.innerHTML=`<img src="${P+file}">`;</script>',
      siblingFiles: new Map([['pictures/one.png', png]]), readRelativeDirectory: async () => { reads++; return files } })
    expect(reads).toBe(1)
    expect([...result.siblingFiles.keys()].sort()).toEqual([...files.keys()])
  })

  it('keeps the delayed dynamic image callbacks of different ordinary scripts independent', () => {
    const files = new Map([['a/one.png', png], ['b/two.png', Uint8Array.of(...png, 9)]])
    const result = extractHtmlResources({ html: '<script>{const P="a/";window.first=()=>`<img src="${P+name}">`;}</script>'
      + '<script>{const P="b/";window.second=()=>`<img src="${P+name}">`;}</script>', siblingFiles: files })
    const state = { first: () => '', second: () => '' }, doc = new DOMParser().parseFromString(result.html, 'text/html')
    // Each parser script shares the same global realm, including declarations.
    const source = [...doc.querySelectorAll('script')].map(script => script.textContent).join('\n')
    const functions = new Function('window', 'name', `${source};return [window.first,window.second]`)(state, 'one.png')
    expect(functions[0]()).toContain('cw-resource:')
    const second = new Function('window', 'name', `${source};return window.second`)(state, 'two.png')
    expect(second()).toContain('cw-resource:')
  })

  it('closes the baseline P + filename and P + dataset.file image templates from their real local directory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'html-template-media-'))
    await mkdir(join(root, 'unit1', 'pictures'), { recursive: true })
    await writeFile(join(root, 'unit1', 'pictures', 'Peter Brown.png'), png)
    await writeFile(join(root, 'unit1', 'pictures', '2a.png'), Uint8Array.of(...png, 7))
    await writeFile(join(root, 'unit1', 'pictures', 'unrelated.js'), 'throw new Error("must not run")')
    const code = '(function(){const P="unit1/pictures/";function person(file){return `<img src="${P+file}.png">`;}function zoom(b){return `<img src="${P+b.dataset.file}">`;}target.innerHTML=person("Peter Brown")+zoom({dataset:{file:"2a.png"}});})();'
    await writeFile(join(root, 'index.html'), `<script>${code}</script>`)
    const result = await readHtmlClosure({ htmlPath: join(root, 'index.html') })
    expect(result.resources).toHaveLength(2)
    expect([...result.siblingFiles.keys()].sort()).toEqual(['unit1/pictures/2a.png', 'unit1/pictures/Peter Brown.png'])
    const target = { innerHTML: '' }, source = result.html.match(/<script>([\s\S]*?)<\/script>/)![1]
    new Function('target', source)(target)
    const doc = new DOMParser().parseFromString(target.innerHTML, 'text/html')
    expect([...doc.querySelectorAll('img')].map(image => image.getAttribute('src'))).toEqual(['Peter Brown.png', '2a.png'].map(name =>
      `cw-resource:${result.resources.find(resource => resource.origins.some(origin => origin.reference === `unit1/pictures/${name}`))!.key}`))
    expect(result.diagnostics.some(item => item.code === 'missing-relative-directory')).toBe(false)
  })

  it('closes a finite dynamic image table at its URL consumer without changing the table or visible text', async () => {
    const root = await mkdtemp(join(tmpdir(), 'html-dynamic-media-'))
    await mkdir(join(root, 'pictures'))
    await writeFile(join(root, 'pictures', 'one.png'), png)
    await writeFile(join(root, 'pictures', 'two.png'), Uint8Array.of(...png, 5))
    const code = `const pictures=['pictures/one.png','pictures/two.png']; image.src=pictures[index]; label.textContent=pictures[index];`
    await writeFile(join(root, 'index.html'), `<script>${code}</script>`)
    const result = await readHtmlClosure({ htmlPath: join(root, 'index.html') })
    expect(result.localReferences.sort()).toEqual(['pictures/one.png', 'pictures/two.png'])
    expect(result.resources).toHaveLength(2)
    const source = result.html.match(/<script>([\s\S]*?)<\/script>/)![1]
    for (const index of [0, 1]) {
      const image = { src: '' }, label = { textContent: '' }
      new Function('image', 'label', 'index', source)(image, label, index)
      expect(image.src).toMatch(/^cw-resource:/)
      expect(label.textContent).toBe(`pictures/${index ? 'two' : 'one'}.png`)
    }
  })

  it('admits a current project resource only from the supplied project bytes and preserves dollar literals in local scripts', () => {
    const script = `const $$='$$'; const dollar=${JSON.stringify("$& $` $'")}; image.src='cw-resource:hero'; window.result=[$$,dollar];`
    const result = extractHtmlResources({ html: '<script src="app.js"></script>', siblingFiles: new Map([['app.js', new TextEncoder().encode(script)]]),
      resourceReferences: new Map([['cw-resource:hero', { bytes: png, mediaType: 'image/png' }]]) })
    expect(result.resources).toHaveLength(1)
    expect(result.diagnostics.some(item => item.code === 'unsupported-url-scheme')).toBe(false)
    const body = result.html.match(/<script[^>]*>([\s\S]*?)<\/script>/)![1], state: Record<string, unknown> = {}
    new Function('image', 'window', body)({}, state)
    expect(state.result).toEqual(['$$', "$& $` $'"])
    const foreign = extractHtmlResources({ html: '<img src="cw-resource:other-project">' })
    expect(foreign.resources).toEqual([])
    expect(foreign.diagnostics).toContainEqual(expect.objectContaining({ code: 'unresolved-project-resource' }))
  })
  it('decodes JavaScript literals and safely re-encodes their runtime values', () => {
    const escaped = uri.replace('data:', '\\x64ata:')
    const result = extractHtmlResources({ html: `<script>const x = ''; image.src = '${escaped}'; image.poster = \`${uri}\`; const c = \`prefix\${x}${uri}\`;</script>` })
    expect(result.resources).toHaveLength(1)
    expect(result.resources[0]?.origins).toHaveLength(2)
    const code = result.html.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? ''
    expect(new Function('image', `${code}; return [image.src, image.poster];`)({})).toEqual([`cw-resource:${result.resources[0]?.key}`, `cw-resource:${result.resources[0]?.key}`])
    expect(code).toContain(`prefix\${x}${uri}`)
    expect(validateHtmlImport(result)).toEqual([])
  })

  it('keeps rewritten inline JavaScript intact in a real HTML parser', () => {
    const html = `<script>image.src = '${uri} \\x3c/script><p id="injected">'; const x = image.src; window.finished = true;</script>`
    const result = extractHtmlResources({ html })
    expect(validateHtmlImport(result)).toEqual([])
    const document = new DOMParser().parseFromString(result.html, 'text/html')
    expect(document.querySelector('#injected')).toBeNull()
    expect(document.querySelectorAll('script')).toHaveLength(1)
    const source = document.querySelector('script')?.textContent ?? ''
    const state: Record<string, unknown> = {}
    expect(new Function('window', 'image', `${source}; return [x, window.finished];`)(state, {})).toEqual([`cw-resource:${result.resources[0]?.key} </script><p id="injected">`, true])
  })

  it('keeps the HTML parser out of script escaped-comment mode after rewriting', () => {
    const html = `<script>image.src = '${uri} \\x3c!-- \\x3cscript>'; const x = image.src; window.finished = true;</script><p id="after">after</p>`
    const result = extractHtmlResources({ html })
    expect(validateHtmlImport(result)).toEqual([])
    const document = new DOMParser().parseFromString(result.html, 'text/html')
    expect(document.querySelector('#after')?.textContent).toBe('after')
    const source = document.querySelector('script')?.textContent ?? ''
    const state: Record<string, unknown> = {}
    expect(new Function('window', 'image', `${source}; return [x, window.finished];`)(state, {})).toEqual([`cw-resource:${result.resources[0]?.key} <!-- <script>`, true])
    expect(source).toContain('\\u003c!-- \\u003cscript>')
  })

  it('rejects invalid scripts and preserves an available local module graph', () => {
    const invalid = extractHtmlResources({ html: `<script>const = '${uri}'</script>` })
    expect(invalid.resources).toEqual([])
    expect(validateHtmlImport(invalid).map(error => error.code)).toContain('script-parse')
    const module = extractHtmlResources({ html: '<script type="module">import "./dependency.js"</script>', siblingFiles: new Map([['dependency.js', new TextEncoder().encode('export default 1')]]) })
    expect(validateHtmlImport(module)).toEqual([])
    expect(module.modules).toEqual({ 'dependency.js': 'export default 1' })
    expect(validateHtmlImport(module).some(error => error.level === 'error')).toBe(false)
    expect(module.resources).toEqual([])
    expect(module.html).toContain('import "./dependency.js"')
  })

  it.each(['./missing.js', 'http://example.test/mod.js', 'file:///C:/mod.js', 'blob:https://example.test/mod'])('diagnoses an explicitly bad module reference %s', reference => {
    const result = extractHtmlResources({ html: `<script type="module">import ${JSON.stringify(reference)}</script>` })
    // A missing local module is reported for later repair; addresses that can never load stay errors of the source.
    expect(validateHtmlImport(result).some(error => error.level === 'error' || error.code === 'missing-relative-resource')).toBe(true)
    expect(result.html).toContain(JSON.stringify(reference))
  })

  it('does not treat a bare package name as a missing local file', () => {
    const result = extractHtmlResources({ html: '<script type="module">import "react"</script>' })
    expect(validateHtmlImport(result).filter(error => error.level === 'error')).toEqual([])
    expect(result.html).toBe('<script type="module">import "react"</script>')
    expect(result.modules).toBeUndefined()
    expect(result.diagnostics).not.toContainEqual(expect.objectContaining({ code: 'missing-relative-resource' }))
  })

  it.each(['click', 'keydown', 'drop', 'dragover', 'dragstart', 'touchstart', 'wheel', 'mouseenter', 'mouseleave',
    'contextmenu', 'scroll', 'pointermove', 'ended', 'play', 'pause', 'timeupdate', 'error', 'load'])('mounts inline on%s handlers', name => {
    const source = createHtmlDocumentRuntimeSource({ html: `<body><div on${name}="window.called=true">text</div></body>`, resourceKeys: [] })
    let definition: any
    new Function('CoursewareRuntime', source)({ define(value: any) { definition = value } })
    const root = document.createElement('div')
    const lifecycle = definition.create({ dom: { root }, assets: {}, capture: { waitUntil(promise: Promise<unknown>) { promise.catch(() => {}) } } })
    expect(root.querySelector('iframe')).not.toBeNull()
    lifecycle.destroy()
  })

  it('warns for load timing without warning for drag interaction', () => {
    const result = extractHtmlResources({ html: '<body onload="ready()"><img onerror="fallback()"><div ondrop="drop(event)"></div></body>' })
    expect(result.diagnostics.filter(item => item.code === 'early-event-handler')).toHaveLength(2)
    expect(validateHtmlImport(result).filter(item => item.level === 'error')).toEqual([])
  })

  it('preserves unused resource-looking strings and visible text', () => {
    const result = extractHtmlResources({ html: `<script>const caption=${JSON.stringify(uri)};label.textContent=caption;</script>` })
    expect(validateHtmlImport(result)).toEqual([])
    expect(result.resources).toEqual([])
    const label = { textContent: '' }
    const source = result.html.match(/<script>([\s\S]*?)<\/script>/)![1]
    new Function('label', source)(label)
    expect(label.textContent).toBe(uri)
  })

  it('keeps non-executable JSON data and rejects direct network loaders', () => {
    const data = extractHtmlResources({ html: `<script type="application/json">{"picture":"${uri}"}</script>` })
    expect(data.resources).toEqual([])
    expect(data.html).toContain(uri)
    const network = extractHtmlResources({ html: '<script>fetch("https://example.test/data.json")</script>' })
    expect(validateHtmlImport(network).map(error => error.code)).toContain('unsupported-network-sink')
  })

  it('classifies member network calls and element URL assignments as sinks', () => {
    const remote = extractHtmlResources({ html: '<script>window.fetch("https://cdn.example/api"); image.src="https://cdn.example/pic.png";</script>' })
    expect(validateHtmlImport(remote).map(error => error.code)).toEqual(expect.arrayContaining(['unsupported-network-sink', 'remote-resource']))
    const padded = extractHtmlResources({ html: '<script>image.src="  https://cdn.example/pic.png";</script>' })
    expect(validateHtmlImport(padded).map(error => error.code)).toContain('remote-resource')
    const mixedSrcset = extractHtmlResources({ html: `<script>image.srcset="${uri} 1x, https://cdn.example/pic.png 2x";</script>` })
    expect(validateHtmlImport(mixedSrcset).map(error => error.code)).toContain('remote-resource')
    const missing = extractHtmlResources({ html: '<script>image.src="picture.png";</script>' })
    expect(validateHtmlImport(missing).map(error => error.code)).toContain('missing-relative-resource')
    const local = extractHtmlResources({ html: '<script>image.src="picture.png";</script>', siblingFiles: new Map([['picture.png', png]]) })
    expect(local.resources).toHaveLength(1)
    expect(validateHtmlImport(local)).toEqual([])
    const code = local.html.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? ''
    expect(new Function('image', `${code}; return image.src;`)({})).toBe(`cw-resource:${local.resources[0]?.key}`)
    const namespace = extractHtmlResources({ html: '<script>const ns="http://www.w3.org/2000/svg";</script>' })
    expect(validateHtmlImport(namespace)).toEqual([])
  })

  it('resolves simple constant URL sinks without treating ordinary URL text as a request', () => {
    const text = extractHtmlResources({ html: '<script>const ns="http://www.w3.org/2000/svg"; const docs="https://react.dev";</script>' })
    expect(validateHtmlImport(text)).toEqual([])
    const alias = extractHtmlResources({ html: '<script>const u="https://example.org/a.png"; document.createElement("img").src=u;</script>' })
    expect(validateHtmlImport(alias)).toEqual([expect.objectContaining({ level: 'warning', code: 'remote-media-preserved' })])
    const audio = extractHtmlResources({ html: '<script>new Audio("https://example.org/a.mp3")</script>' })
    expect(validateHtmlImport(audio)).toEqual([expect.objectContaining({ level: 'warning', code: 'remote-media-preserved' })])
    const audioAlias = extractHtmlResources({ html: '<script>const clip="https://example.org/a.mp3"; new Audio(clip)</script>' })
    expect(validateHtmlImport(audioAlias)).toEqual([expect.objectContaining({ level: 'warning', code: 'remote-media-preserved' })])
    const image = extractHtmlResources({ html: '<script>const img = new Image(); img.src="https://example.org/picture"</script>' })
    expect(validateHtmlImport(image)).toEqual([expect.objectContaining({ level: 'warning', code: 'remote-media-preserved' })])
    const background = extractHtmlResources({ html: '<script>image.style.backgroundImage="url(https://cdn.example.test/a.png)"</script>' })
    expect(validateHtmlImport(background)).toEqual([expect.objectContaining({ level: 'warning', code: 'remote-media-preserved' })])
    const script = extractHtmlResources({ html: '<script>const script = document.createElement("script"); script.src="https://example.org/code"</script>' })
    expect(validateHtmlImport(script).map(diagnostic => diagnostic.code)).toContain('remote-script')
  })

  it('rejects ambiguous or computed URL sinks instead of treating them as local', () => {
    for (const code of [
      'image.src=chooseImage()',
      'new Audio(chooseClip())',
      'const u="https://example.org/a.png"; function f(u){image.src=u}',
      'const u="local.png"; try {} catch(u) {image.src=u}',
      'const u="local.png"; function f({u}) {image.src=u}',
      'const u="https://example.org/a.png"; u="local.png"; image.src=u',
    ]) {
      const result = extractHtmlResources({ html: `<script>${code}</script>` })
      expect(validateHtmlImport(result).map(error => error.code)).toContain('unsupported-dynamic-url-sink')
    }
  })

  it('accepts an inert Vite modulepreload fallback but rejects an active fetch', () => {
    const vite = '(function(){let e=document.createElement(`link`).relList;if(e&&e.supports&&e.supports(`modulepreload`))return;for(let e of document.querySelectorAll(`link[rel="modulepreload"]`))n(e);function n(e){if(e.ep)return;e.ep=!0;let n={credentials:`same-origin`};fetch(e.href,n)}})();'
    expect(validateHtmlImport(extractHtmlResources({ html: `<script>${vite}</script>` }))).toEqual([])
    expect(validateHtmlImport(extractHtmlResources({ html: '<script>fetch(location.href)</script>' })).map(error => error.code)).toContain('unsupported-network-sink')
    expect(validateHtmlImport(extractHtmlResources({ html: `<script>${vite.replace('fetch(e.href,n)', 'fetch(e.href,n);fetch(location.href)')}</script>` })).map(error => error.code)).toContain('unsupported-network-sink')
    const eager = vite.replace('let e=document.createElement(`link`).relList;', 'n({href:location.href});let e=document.createElement(`link`).relList;')
    expect(validateHtmlImport(extractHtmlResources({ html: `<script>${eager}</script>` })).map(error => error.code)).toContain('unsupported-network-sink')
  })

  it('accepts the original complete Vite fallback and preserves its native-support early return', () => {
    const vite = '(function(){let e=document.createElement(`link`).relList;if(e&&e.supports&&e.supports(`modulepreload`))return;for(let e of document.querySelectorAll(`link[rel="modulepreload"]`))n(e);new MutationObserver(e=>{for(let t of e)if(t.type===`childList`)for(let e of t.addedNodes)e.tagName===`LINK`&&e.rel===`modulepreload`&&n(e)}).observe(document,{childList:!0,subtree:!0});function t(e){let t={};return e.integrity&&(t.integrity=e.integrity),e.referrerPolicy&&(t.referrerPolicy=e.referrerPolicy),e.crossOrigin===`use-credentials`?t.credentials=`include`:e.crossOrigin===`anonymous`?t.credentials=`omit`:t.credentials=`same-origin`,t}function n(e){if(e.ep)return;e.ep=!0;let n=t(e);fetch(e.href,n)}})();'
    const result = extractHtmlResources({ html: `<script type="module">${vite}</script>` })
    expect(validateHtmlImport(result)).toEqual([])
    const calls: unknown[] = []
    const document = {
      createElement: () => ({ relList: { supports: (name: string) => name === 'modulepreload' } }),
      querySelectorAll: () => { throw new Error('native support must return before querying links') },
    }
    new Function('document', 'fetch', 'MutationObserver', vite)(document, (...args: unknown[]) => calls.push(args), class { constructor() { throw new Error('observer must be unreachable') } })
    expect(calls).toEqual([])
    const quoted = vite.replaceAll('`', "'").replace('if(e&&', '/* preserved formatting */\nif (e&&')
    expect(validateHtmlImport(extractHtmlResources({ html: `<script>${quoted}</script>` }))).toEqual([])
  })

  it.each([
    ['comment-hidden eager call', (code: string) => code.replace('let e=document', 'n/**/({href:location.href});let e=document')],
    ['unused nested guard', (code: string) => code.replace('if(e&&e.supports&&e.supports(`modulepreload`))return;', 'function unused(){if(e&&e.supports&&e.supports(`modulepreload`))return;}')],
    ['inverted guard', (code: string) => code.replace('if(e&&e.supports&&e.supports(`modulepreload`))', 'if(!(e&&e.supports&&e.supports(`modulepreload`)))')],
    ['extra fetch', (code: string) => code.replace('fetch(e.href,n)', 'fetch(e.href,n);fetch(location.href)')],
    ['guard alternate branch', (code: string) => code.replace('))return;', ')){}else return;')],
    ['guard in callback', (code: string) => code.replace('if(e&&e.supports&&e.supports(`modulepreload`))return;', '(()=>{if(e&&e.supports&&e.supports(`modulepreload`))return;})();')],
    ['injected IIFE argument', (code: string) => code.replace('})();', '})(fetch(location.href));')],
    ['guard variable reassigned', (code: string) => code.replace('if(e&&', 'e=null;if(e&&')],
  ])('rejects the Vite lookalike with %s', (_name, mutate) => {
    const vite = '(function(){let e=document.createElement(`link`).relList;if(e&&e.supports&&e.supports(`modulepreload`))return;for(let e of document.querySelectorAll(`link[rel="modulepreload"]`))n(e);function n(e){if(e.ep)return;e.ep=!0;let n={credentials:`same-origin`};fetch(e.href,n)}})();'
    const result = extractHtmlResources({ html: `<script>${mutate(vite)}</script>` })
    expect(validateHtmlImport(result).map(error => error.code)).toContain('unsupported-network-sink')
  })

  it('inlines CSS import modifiers as layers and supports conditions', () => {
    const files = new Map([['theme.css', new TextEncoder().encode('.title{color:red}')]])
    const media = extractHtmlResources({ html: '<style>@import "theme.css" screen;</style>', siblingFiles: files })
    expect(validateHtmlImport(media)).toEqual([])
    expect(media.html).toContain('@media screen{.title{color:red}}')
    for (const modifier of ['layer(theme)', 'supports(display: grid)', 'layer(theme) supports(display: grid)', '/*comment*/ layer(theme)']) {
      const result = extractHtmlResources({ html: `<style>@import "theme.css" ${modifier};</style>`, siblingFiles: files })
      expect(validateHtmlImport(result)).toEqual([])
      expect(result.html).not.toContain('@import')
      expect(result.html).not.toContain('@media')
    }
  })

  it('nests layer, supports and media around recursive CSS imports and rewrites their resources', () => {
    const files = new Map([['css/theme.css', new TextEncoder().encode('@import "nested.css"; .title{background:url(../picture.png)}')],
      ['css/nested.css', new TextEncoder().encode('.nested{color:red}')], ['picture.png', png]])
    const result = extractHtmlResources({ html: '<style>@import "css/theme.css" layer(theme) supports(display: grid) screen and (min-width: 1px);</style>', siblingFiles: files })
    expect(validateHtmlImport(result)).toEqual([])
    expect(result.html).toContain('@layer theme{@supports (display: grid){@media screen and (min-width: 1px){.nested{color:red}')
    expect(result.html).not.toContain('@import')
    expect(result.resources).toHaveLength(1)
    expect(result.html).toContain('cw-resource:')
    const anonymous = extractHtmlResources({ html: '<style>@import "css/nested.css" layer supports((display: grid) and (color: red));</style>', siblingFiles: files })
    expect(anonymous.html).toContain('@layer{@supports (display: grid) and (color: red){.nested{color:red}}}')
  })

  it('marks only originally external classic defer scripts for carrier scheduling', () => {
    const result = extractHtmlResources({ html: '<script defer src="a.js"></script><script defer>window.inline=true</script><script async defer src="a.js"></script>',
      siblingFiles: new Map([['a.js', new TextEncoder().encode('window.external=true')]]) })
    expect(result.html.match(/data-cw-defer/g)).toHaveLength(1)
    expect(result.html).toContain('<script defer>window.inline=true</script>')
  })

  it('localizes image-set string resources and rejects remote strings', () => {
    const local = extractHtmlResources({ html: '<style>.x{background:image-set("picture.png" 1x, -webkit-image-set("picture.png" 2x))}</style>', siblingFiles: new Map([['picture.png', png]]) })
    expect(local.resources).toHaveLength(1)
    expect(local.resources[0]?.origins).toHaveLength(2)
    expect(validateHtmlImport(local)).toEqual([])
    const remote = extractHtmlResources({ html: '<style>.x{background:-webkit-image-set("https://cdn.example/a.png" 1x)}</style>' })
    expect(validateHtmlImport(remote)).toEqual([expect.objectContaining({ level: 'warning', code: 'remote-media-preserved' })])
    const typed = extractHtmlResources({ html: '<style>.x{background:image-set("picture.png" type("image/png") 1x)}</style>', siblingFiles: new Map([['picture.png', png]]) })
    expect(validateHtmlImport(typed)).toEqual([])
    expect(typed.resources).toHaveLength(1)
    const closingParen = extractHtmlResources({ html: '<style>.x{background:image-set("p).png" 1x,"https://cdn.example/b.png" 2x)}</style>', siblingFiles: new Map([['p).png', png]]) })
    expect(validateHtmlImport(closingParen).map(error => error.code)).toContain('remote-media-preserved')
  })

  it('rejects data URI script sources and handles computed property names precisely', () => {
    const script = extractHtmlResources({ html: '<script src="data:text/javascript,fetch(%22https%3A%2F%2Fcdn.example%22)"></script>' })
    expect(validateHtmlImport(script).map(error => error.code)).toContain('unsupported-script-source')
    const base64 = extractHtmlResources({ html: `<script src="data:text/javascript;base64,${Buffer.from('fetch("https://cdn.example")').toString('base64')}"></script>` })
    expect(validateHtmlImport(base64).map(error => error.code)).toContain('unsupported-script-source')
    const dynamic = extractHtmlResources({ html: '<script>const src="name"; state[src]="picture.png"</script>' })
    expect(validateHtmlImport(dynamic)).toEqual([])
    const literal = extractHtmlResources({ html: '<script>image["src"]="picture.png"</script>' })
    expect(validateHtmlImport(literal).map(error => error.code)).toContain('missing-relative-resource')
  })

  it('includes modulepreload and SVG image references in closure decisions', () => {
    const remote = extractHtmlResources({ html: '<link rel="modulepreload" href="https://cdn.example/mod.js">' })
    expect(validateHtmlImport(remote).map(error => error.code)).toEqual(expect.arrayContaining(['resource-hint-omitted', 'remote-script']))
    const local = extractHtmlResources({ html: '<svg><image href="picture.png"/><image xlink:href="picture.png"/></svg>', siblingFiles: new Map([['picture.png', png]]) })
    expect(local.resources).toHaveLength(1)
    expect(local.resources[0]?.origins).toHaveLength(2)
    expect(validateHtmlImport(local)).toEqual([])
  })

  it('does not rewrite comments or HTML text', () => {
    const result = extractHtmlResources({ html: `<!-- ${uri} --><p>${uri}</p><script>// ${uri}\nconst answer = 42</script>` })
    expect(result.resources).toEqual([])
    expect(result.html).toContain(`<!-- ${uri} -->`)
    expect(validateHtmlImport(result)).toEqual([])
  })

  it('reads only a recursive CSS closure and preserves nested relative paths', async () => {
    const root = await mkdtemp(join(tmpdir(), 'g20-html-'))
    await mkdir(join(root, 'css'))
    await mkdir(join(root, 'img'))
    await writeFile(join(root, 'page.html'), '<link rel="stylesheet" href="css/main.css">')
    await writeFile(join(root, 'css', 'main.css'), '@import "nested.css";')
    await writeFile(join(root, 'css', 'nested.css'), '.hero{background:url("../img/cat.png")}')
    await writeFile(join(root, 'img', 'cat.png'), png)
    const result = await readHtmlClosure({ htmlPath: join(root, 'page.html') })
    expect(validateHtmlImport(result)).toEqual([])
    expect([...result.siblingFiles.keys()].sort()).toEqual(['css/main.css', 'css/nested.css', 'img/cat.png'])
    expect(result.resources).toHaveLength(1)
    expect(result.html).toContain(`cw-resource:${result.resources[0]?.key}`)
  })

  it('does not read a symlinked sibling outside the approved root', async () => {
    const root = await mkdtemp(join(tmpdir(), 'g20-html-root-'))
    const outside = await mkdtemp(join(tmpdir(), 'g20-html-outside-'))
    await writeFile(join(root, 'page.html'), '<img src="linked/picture.png">')
    await writeFile(join(outside, 'picture.png'), png)
    await symlink(outside, join(root, 'linked'), 'junction')
    const result = await readHtmlClosure({ htmlPath: join(root, 'page.html') })
    expect(result.siblingFiles.size).toBe(0)
    expect(validateHtmlImport(result).map(error => error.code)).toContain('missing-relative-resource')
  })

  it('reports CSS cycles and unauthorized resource sinks', () => {
    const cycle = extractHtmlResources({ html: '<link rel="stylesheet" href="a.css">', siblingFiles: new Map([['a.css', new TextEncoder().encode('@import "a.css";')]]) })
    expect(validateHtmlImport(cycle).map(error => error.code)).toContain('css-import-cycle')
    const blocked = extractHtmlResources({ html: '<base href="/"><script src="https://cdn.example/a.js"></script><img src="../escape.png"><iframe src="x.html"></iframe>' })
    expect(validateHtmlImport(blocked).map(error => error.code)).toEqual(expect.arrayContaining(['unsupported-html-capability', 'remote-script', 'missing-relative-resource']))
  })
})


it.each([
  "[...document.querySelectorAll('section')]",
  "Array.from(document.querySelectorAll('section'))",
  "document.querySelectorAll('section')",
])('preserves ordinary DOM page indexing from %s without removing interactions', source => {
  const code = `const pages=${source};let active=0;function go(n){
    if(n<0||n>=pages.length)return;
    pages[active].classList.remove('active');active=n;pages[active].classList.add('active');
    pages[active].querySelector('h2')?.focus?.();
  } document.querySelector('button').addEventListener('click',()=>go(1));`
  const html = `<section class="active"><h2>One</h2></section><section><h2>Two</h2></section><button>Next</button><script>${code}</script>`
  const result = extractHtmlResources({ html })
  expect(validateHtmlImport(result)).toEqual([])
  expect(result.html).toContain(code)
  const doc = new DOMParser().parseFromString(result.html, 'text/html')
  new Function('document', code)(doc)
  doc.querySelector('button')!.click()
  expect(doc.querySelectorAll('section')[0]!.classList.contains('active')).toBe(false)
  expect(doc.querySelectorAll('section')[1]!.classList.contains('active')).toBe(true)
})

it.each([
  "const pages=[...document.querySelectorAll('section')];let i=0;pages[i].src=chooseUrl()",
  "const pages=[...document.querySelectorAll('section')];let i=0;pages[i][method]()",
  "const pages=[...document.querySelectorAll('section')];let i=0;pages.push(window);pages[i].src=chooseUrl()",
  "let pages=[...document.querySelectorAll('section')];let i=0;pages=unknown();pages[i].classList.add('x')",
  "const pages=[...document.querySelectorAll('section')];let i=0;unknown(pages);pages[i].src=chooseUrl()",
  "function f(document){const pages=[...document.querySelectorAll('section')];let i=0;pages[i].style.backgroundImage=chooseUrl()}",
])('does not exempt unknown resources or escaped collection capabilities: %s', code => {
  const result = extractHtmlResources({ html: `<script>${code}</script>` })
  expect(validateHtmlImport(result).some(issue => issue.level === 'error')).toBe(false)
  expect(validateHtmlImport(result)).toContainEqual(expect.objectContaining({ level: 'warning', code: 'unsupported-dynamic-url-sink' }))
})


describe('ordinary mutable data and non-resource styles', () => {
  it('reads indexed DOM-derived labels and numbers for text, calculations and comparisons without a resource warning', () => {
    const code = `const items=Array.from(document.querySelectorAll("li"));
      const labels=items.map(item=>item.textContent);
      const sizes=items.map(item=>item.textContent.length);
      items.forEach((item,i)=>{
        item.style.width=sizes[i]/4*100+"%";
        item.textContent=labels[i]+" "+String(sizes[i])+(sizes[i]>=3?"!":"");
      });`
    const result = extractHtmlResources({ html: '<ul><li>AB</li><li>ABC</li></ul><script src="list.js"></script>',
      siblingFiles: new Map([['list.js', new TextEncoder().encode(code)]]) })
    expect(validateHtmlImport(result)).toEqual([])
    const doc = new DOMParser().parseFromString(result.html, 'text/html')
    new Function('document', doc.querySelector('script')!.textContent!)(doc)
    expect([...doc.querySelectorAll('li')].map(item => [item.textContent, item.style.width]))
      .toEqual([['AB 2', '50%'], ['ABC 3!', '75%']])
  })
  it.each([
    'img.src = "assets/" + values[i]',
    'img.src = String(values[i])',
    'values[i]()',
    'const callback = values[i]; callback()',
    'function run(String){String(values[i])}',
    'tag`url(${values[i]})`',
  ])('keeps URL and callable uses of indexed values visible: %s', use => {
    const html = `<script>const values=Array.from(document.querySelectorAll("li")).map(item=>item.textContent); ${use}</script>`
    expect(validateHtmlImport(extractHtmlResources({ html }))).toContainEqual(
      expect.objectContaining({ level: 'warning', code: 'unsupported-dynamic-url-sink' }))
  })
  it('does not mistake an imported function for the global String conversion', () => {
    const html = '<script type="module">import {display as String} from "./format.js"; String(rows[i])</script>'
    const siblingFiles = new Map([['format.js', new TextEncoder().encode('export const display = x => x()')]])
    expect(validateHtmlImport(extractHtmlResources({ html, siblingFiles }))).toContainEqual(
      expect.objectContaining({ level: 'warning', code: 'unsupported-dynamic-url-sink' }))
  })
  it('runs dynamic local callback dispatch and HTML input feedback while collecting static resources', () => {
    const code = `const input=document.querySelector('input');const output=document.querySelector('output');
      const actions={answer:()=>{output.innerHTML='<strong>'+input.value+'</strong>';}};
      document.querySelector('button').addEventListener('click',event=>actions[event.currentTarget.name]());`
    const result = extractHtmlResources({ html: `<img src="${uri}"><input><button name="answer">Answer</button><output></output><script>${code}</script>` })
    expect(validateHtmlImport(result).filter(issue => issue.level === 'error')).toEqual([])
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'dynamic-html-preserved', level: 'warning' }))
    expect(result.resources).toHaveLength(1)
    expect(result.html).toContain(code)
    const doc = new DOMParser().parseFromString(result.html, 'text/html')
    new Function('document', code)(doc)
    for (const value of ['First', 'Revised']) {
      doc.querySelector('input')!.value = value
      doc.querySelector('button')!.click()
      expect(doc.querySelector('output > strong')!.textContent).toBe(value)
    }
  })
  it('preserves repeated input-driven answers through function parameters and data aliases', () => {
    const code = `const state={};const history=[];const alias=state;
      const input=document.querySelector('input');const output=document.querySelector('output');
      function answer(questionId,value){alias[questionId]=value;history.push(value);output.textContent=state[questionId];}
      input.addEventListener('input',()=>{state[input.name]=input.value;answer(input.name,state[input.name]);});`
    const result = extractHtmlResources({ html: `<input name="q1"><output></output><script>${code}</script>` })
    expect(validateHtmlImport(result)).toEqual([])
    expect(result.html).toContain(code)
    const doc = new DOMParser().parseFromString(result.html, 'text/html')
    const state = new Function('document', `${code};return {state,history};`)(doc)
    const input = doc.querySelector('input')!
    for (const value of ['预测答案', '观察后修订']) {
      input.value = value
      input.dispatchEvent(new Event('input'))
      expect(doc.querySelector('output')!.textContent).toBe(value)
      expect(state.state.q1).toBe(value)
    }
    expect(state.history).toEqual(['预测答案', '观察后修订'])
  })
  it.each([
    'const answers=[]; for(let i=0;i<3;i++) answers[i]=false;',
    'const state={}; const questionId="q"; const value=true; state[questionId]=value;',
    'const state={};function answer(questionId,value){state[questionId]=value;}',
    'const state={};const input=document.querySelector("input");state.data=input.value;state.src=input.value;state.innerHTML=input.value;',
    'const state={};function read(value){return value;}state[read("answer")]=read("hello");read(state);',
    'const answers=[]; const alias=answers; for(let i=0;i<3;i++) alias[i]=false;',
    'const e=document.querySelector("p"); e.style.opacity=String(Math.random());',
    'const e=document.querySelector("p"); e.style.transform=`translateX(${Math.random()*10}px)`;',
    'const e=document.querySelector("p"); e.style.setProperty("opacity",String(Math.random()));',
  ])('does not mistake ordinary logic for a resource: %s', code => {
    const result = extractHtmlResources({ html: `<p>题目</p><script>${code}</script>` })
    expect(validateHtmlImport(result).filter(issue => issue.level === 'error')).toEqual([])
    expect(result.resources).toEqual([])
    expect(result.html).toContain(code)
  })
  it.each([
    'let x={};x=document.querySelector("img");const key=location.hash.slice(1);x[key]=location.hash;',
    'const e=document.querySelector("p");e.style.backgroundImage=location.hash;',
    'const e=document.querySelector("p");const s=e.style;s.setProperty("background-image",location.hash);',
    'const e=document.querySelector("img");const key=location.hash.slice(1);e[key]=location.hash;',
    'const state={};state.image=document.querySelector("img");function answer(key,value){state[key].src=value;}',
    'const state={};state.style=document.body.style;const key=location.hash;state[key].backgroundImage=location.hash;',
  ])('keeps actual dynamic capability and resource failures visible: %s', code => {
    const issues = validateHtmlImport(extractHtmlResources({ html: `<script>${code}</script>` }))
    expect(issues.some(issue => issue.level === 'error')).toBe(false)
    expect(issues).toContainEqual(expect.objectContaining({ level: 'warning', code: 'unsupported-dynamic-url-sink' }))
  })
  it('flags indirect fetch aliases through containers as warning, not error', () => {
    const result = validateHtmlImport(extractHtmlResources({ html: `<script>const answers=[fetch];const k=location.hash.slice(1);answers[k]();</script>` }))
    expect(result.some(issue => issue.level === 'error')).toBe(false)
    expect(result.some(issue => issue.level === 'warning' && issue.code === 'unsupported-network-sink')).toBe(true)
  })
})
