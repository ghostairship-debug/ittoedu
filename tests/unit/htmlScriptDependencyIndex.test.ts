// @vitest-environment node
import { expect, it } from 'vitest'
import { extractHtmlResources } from '../../src/core/htmlImport/extractHtmlResources'
import { isHtmlTextReader, writeHtmlTextOverrides } from '../../src/shared/html/liveEdit'
import { liveReactRecord, liveTarget } from '../../src/shared/html/liveTarget'

it('propagates exposure through a recursive parameter chain only when it reaches an unknown consumer', () => {
  const analyze = (use: string) => extractHtmlResources({ html: `<script>
    const data = {nested: {name: "hello"}}
    forward(data)
    function forward(a) { relay(a) }
    function relay(b) { if (again) forward(b); ${use} }
    data.nested[unknown]
  </script>` }).diagnostics.map(d => d.code)
  expect(analyze('')).toEqual([])
  expect(analyze('external(b)')).toContain('unsupported-dynamic-url-sink')
})

it('keeps local shadowing, module URLs, nested markup and later calls in source order', () => {
  const html = `<script type="module">
    const src = "outer.jpg"
    function render() {
      const photo = new Image()
      const src = "inner.jpg"
      photo.src = src
    }
    const cover = new URL("cover.png", import.meta.url).href
    document.body.innerHTML = '<img src="nested.png">'
    fetch("notes.json")
    import("./entry.js")
  </script>`
  const result = extractHtmlResources({ html, portableData: true,
    siblingFiles: new Map([
      ['inner.jpg', Uint8Array.of(1)], ['cover.png', Uint8Array.of(2)], ['nested.png', Uint8Array.of(3)],
      ['notes.json', new TextEncoder().encode('[]')], ['entry.js', new TextEncoder().encode('export default 1')],
    ]) })
  expect(result.localReferences).toEqual(['inner.jpg', 'cover.png', 'nested.png', 'notes.json', 'entry.js'])
  expect(result.diagnostics.filter(d => d.code === 'script-rewrite' || d.code === 'missing-relative-resource')).toEqual([])
  expect(result.html).toContain('cw-resource:')
  expect(result.modules?.['entry.js']).toContain('export default 1')
})

it('preserves the serialized frame reader and still analyzes an author-modified reader', () => {
  const root = { stateNode: {} as { current?: object } }
  root.stateNode.current = root
  const record = { __reactFiber$test: { return: root, type: () => {}, memoizedProps: { itemId: 'two' } } }
  const guard = { react: liveReactRecord(record as unknown as Element)! }
  expect(guard.react).toBe('[["itemId","two"]]')
  const html = writeHtmlTextOverrides('', [{ selector: 'p', before: 'Hello', after: 'Welcome', index: 0, guard }])
  expect(isHtmlTextReader(html, html.indexOf('<script id="gl-live-reader">'), html.length)).toBe(true)
  expect(extractHtmlResources({ html }).diagnostics).toEqual([])
  const modified = html.replace('id="gl-live-reader">', 'id="gl-live-reader">fetch("extra.json");')
  expect(extractHtmlResources({ html: modified, portableData: true }).localReferences).toEqual(['extra.json'])
  // Frame code can run without an injected reader for a disconnected node.
  const frameTarget = new Function('return (' + liveTarget.toString() + ')')()
  expect(frameTarget({ ownerDocument: { defaultView: null } })).toBeUndefined()
})
