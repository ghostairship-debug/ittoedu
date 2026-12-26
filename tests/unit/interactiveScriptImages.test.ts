// @vitest-environment node
import { expect, it } from 'vitest'
import { compileHtml, ReaderSources } from '../../src/core/delivery/html'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { captureHtmlClosure } from '../../src/main/workbench/htmlImport/readHtmlClosure'

it('carries script-created images from the document directory into a GLX reader without changing the script original', async () => {
  const html = '<script src="lib/paint.js"></script>'
  const code = `(() => {
    const prefix = "./paint/";
    function brush() {}
    window.load = function(name, suffix = "") {
      const brush = new Image();
      brush.src = prefix + name() + ".webp" + suffix;
      return [brush.src, prefix];
    }
  })()`
  const paint = Uint8Array.of(1, 2, 3)
  const captured = await captureHtmlClosure({ html, portableData: true,
    readRelative: async path => path === 'lib/paint.js' ? Buffer.from(code) : undefined,
    readRelativeDirectory: async path => {
      expect(path).toBe('paint')
      return new Map([['paint/red.webp', paint], ['paint/unused.json', paint], ['paint/sub/blue.webp', paint]])
    } })
  expect([...captured.siblingFiles.keys()].sort()).toEqual(['lib/paint.js', 'paint/red.webp'])
  const entry = 'web/entry.html'
  const project = modelToProjectData(createGlxModel({ title: '灯', entry, files: {
    [entry]: Buffer.from(html), ...Object.fromEntries([...captured.siblingFiles].map(([p, bytes]) => ['web/' + p, bytes])),
  } }))
  const sources = new ReaderSources(project)
  const result = await compileHtml(html, entry, sources)
  const script = decodeURIComponent(result.match(/data:text\/javascript;charset=utf-8,([^"]+)/)![1])
  const view = {} as { load: (name: () => string, suffix?: string) => string[] }
  new Function('window', 'Image', captured.html.match(/<script[^>]*>([\s\S]*?)<\/script>/)![1])(view, class {})
  expect(view.load(() => 'red', '?v=2#detail')[0]).toBe('cw-resource:' + captured.resources[0].key + '#detail')
  new Function('window', 'Image', script)(view, class {})
  let calls = 0
  expect(view.load(() => { calls++; return 'red' })).toEqual(['data:image/webp;base64,AQID', './paint/'])
  expect(calls).toBe(1)
  expect(view.load(() => 'red', '?v=2')[0]).toBe('data:image/webp;base64,AQID')
  expect(view.load(() => 'red', '?v=2#detail')[0]).toBe('data:image/webp;base64,AQID#detail')
  expect(view.load(() => 'other', '?v=2#detail')[0]).toBe('./paint/other.webp?v=2#detail')
  expect(view.load(() => 'other')[0]).toBe('./paint/other.webp')
  expect(sources.text('web/lib/paint.js')).toBe(code)
})

it('does not collect directories from a record or a locally defined Image', async () => {
  const result = await captureHtmlClosure({ html: `<script>
    const record = {}; record.src = "notes/" + filename
    function create(Image) { const icon = new Image; icon.src = "hidden/" + filename }
  </script>` })
  expect(result.diagnostics.some(item => item.code === 'missing-relative-directory')).toBe(false)
})

it.each([
  ['base + "fish/" + name + ".webp"', 'assets/fish'],
  ['`${base}fish/${name}.webp`', 'assets/fish'],
  ['base + folder + "/" + name + ".webp"', undefined],
  ['`${base}${folder}/${name}.webp`', undefined],
])('never substitutes the parent image directory for %s', async (expression, directory) => {
  const reads: string[] = []
  const captured = await captureHtmlClosure({
    html: `<script>const base="assets/", image=new Image(); image.src=${expression};</script>`,
    readRelativeDirectory: async path => {
      reads.push(path)
      return new Map([[path === 'assets' ? 'assets/wrong.png' : 'assets/fish/home.webp', Uint8Array.of(1)]])
    },
  })
  expect(reads).toEqual(directory ? [directory] : [])
  expect([...captured.siblingFiles.keys()]).toEqual(directory ? ['assets/fish/home.webp'] : [])
  if (!directory) expect(captured.diagnostics.some(item => item.code === 'unsupported-dynamic-url-sink')).toBe(true)
})
