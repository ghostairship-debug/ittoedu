// @vitest-environment node
import { expect, it } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { deliveryScopeIssues, projectDelivery } from '../../src/core/v2/glxDeliveryScope'
import { projectDeliveryRoutes } from '../../src/core/v2/glxDeliveryRoutes'
import { entryPage, parseProject } from '../../src/core/v2/guolingProject'
import { readGlxGestures, writeGlxGesture } from '../../src/shared/html/v2/glxGesture'

const fourth = 'pages/four.html', second = 'pages/two.html'
const pageIds = ['four', 'two']
function draft() {
  const pages = ['one', 'two', 'three', 'four'].map(id => ({
    id, title: id, width: 960, height: 720, path: 'pages/' + id + '.html',
  }))
  return parseProject({
    manifest: { schemaVersion: 2, projectId: 'test', title: '投影', entry: pages[0].path, media: ['narration.mp3', 'secret.mp3'] },
    deck: { pages, toc: [{ pageIds: pages.map(p => p.id) }], navigation: 'authored', showControls: false, showToc: false },
    files: {
      'pages/one.html': '<p>SECRET PAGE</p>', 'pages/three.html': '<p>SECRET THREE</p>',
      [second]: '<p>第二页</p>', [fourth]: '<button data-jump="two">去看详情</button>',
      'logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>', 'private.xlsx': Uint8Array.of(7),
      'secret.png': Uint8Array.of(8), 'secret.js': 'console.log("SECRET SCRIPT")', 'voice.vtt': 'WEBVTT\n',
    },
    canvas: {
      blocks: [
        { id: 'logo', pageId: 'one', name: '标志', path: 'logo.svg', global: { layer: 'front', mode: 'except', pageIds: ['three'] },
          frame: { x: 0, y: 0, w: 30, h: 30, z: 1 } },
        { id: 'voice', pageId: 'two', path: 'narration.mp3', captions: 'voice.vtt', frame: { x: 0, y: 0, w: 200, h: 32, z: 2 } },
        { id: 'private', pageId: 'three', path: 'secret.png', frame: { x: 0, y: 0, w: 50, h: 50, z: 1 } },
      ],
      cameras: [{ id: 'detail', pageId: 'two', name: '细节', blockId: 'logo' },
        { id: 'secret-camera', pageId: 'one', name: 'SECRET CAMERA', blockId: 'logo' }], states: [],
    },
    bindings: { links: [], publicCells: [{ path: 'private.xlsx', sheet: 'SECRET SHEET', cells: ['A1'], pages: ['pages/one.html'] }],
      trials: [{ id: 't', path: 'frozen.xlsx', sheet: '公开试算', pages: [fourth, 'pages/three.html'],
        input: 'A1', outputs: ['B1'], minimum: 1, maximum: 2, frozen: { cells: { A1: 1 }, columns: { B1: [7, 14] } } }] },
  })
}

it('publishes 4 then 2 with only the selected views, source grants, media and public readings, without rewriting the author', async () => {
  const p = draft(), before = structuredClone(p)
  const selected = projectDelivery(p, { pageIds })
  expect(selected.deck.pages.map(page => page.id)).toEqual(pageIds)
  expect(selected.deck.toc).toEqual([{ pageIds }])
  expect(entryPage(selected).id).toBe('four')
  expect(entryPage(projectDelivery(p, { pageIds, entryPageId: 'two' })).id).toBe('two')
  expect(selected.canvas.blocks.map(b => [b.id, b.pageId])).toEqual([['logo', 'four'], ['voice', 'two']])
  expect(selected.canvas.cameras.map(c => c.id)).toEqual(['detail'])
  expect(selected.manifest.media).toEqual(['narration.mp3'])
  expect(Object.keys(selected.files).sort()).toEqual(['logo.svg', fourth, second, 'voice.vtt'])
  expect(selected.bindings.publicCells).toBeUndefined()
  expect(selected.bindings.trials?.[0].pages).toEqual([fourth])
  const { html } = await compileDelivery(selected, { media: url => ({ url, mime: 'audio/mpeg' }) })
  expect(html.indexOf('data-page="four"')).toBeLessThan(html.indexOf('data-page="two"'))
  expect(html).toContain('公开试算')
  expect(html).not.toMatch(/SECRET|secret\.mp3|private\.xlsx/)
  expect(p).toEqual(before)
})

it('repairs explicit controls, relative hyperlinks, structured gestures and placement metadata for just this export', () => {
  const p = draft()
  p.deck.pages[3].nextPageId = 'one'
  p.deck.pages[1].outlets = [{ id: 'exit', pageId: 'three' }]
  p.canvas.blocks[0].onClick = { pageId: 'one', cameraId: 'secret-camera', trigger: 'swipe-up', emphasis: { seconds: .6 } }
  p.files[fourth] = writeGlxGesture('<a href="three.html">开三</a><p data-jump="one">开一</p><button id="go">去试算</button>', {
    selector: '#go', trigger: { kind: 'dblclick' }, branches: [{ actions: [
      { kind: 'camera', target: 'secret-camera', delay: .5 }, { kind: 'hide', target: '#go' },
    ] }],
  })
  expect(new Set(deliveryScopeIssues(p, { pageIds }).map(issue => issue.to))).toEqual(new Set(['one', 'three']))
  expect(() => projectDelivery(p, { pageIds })).toThrow('交付范围')
  const scope = { pageIds, redirects: { one: 'two', three: null } }
  const selected = projectDelivery(p, scope)
  expect(deliveryScopeIssues(p, scope)).toEqual([])
  expect(selected.deck.pages[0].nextPageId).toBe('two')
  expect(selected.deck.pages[1].outlets).toBeUndefined()
  expect(selected.canvas.blocks[0].onClick).toEqual({ pageId: 'two', trigger: 'swipe-up', emphasis: { seconds: .6 } })
  const html = selected.files[fourth] as string
  expect(html).toContain('data-jump="two"')
  expect(html).not.toContain('three.html')
  expect(readGlxGestures(html)[0].branches[0].actions).toEqual([
    { kind: 'page', target: 'two', delay: .5 }, { kind: 'hide', target: '#go' },
  ])
  expect(p.files[fourth]).toContain('three.html')
  expect(projectDelivery(p, { pageIds }, { print: true }).deck.pages[0].nextPageId).toBeUndefined()
})

it('runs an unplaced program with its own transitive stylesheet and module assets only', async () => {
  const p = draft()
  Object.assign(p.files, {
    'demo/app.html': '<link rel="stylesheet" href="css/base.css"><button>运行</button><script type="module" src="./entry.js"></script>',
    'demo/entry.js': 'import {label} from "./label.js";document.querySelector("button").textContent=label',
    'demo/label.js': 'export const label="已运行"',
    'demo/css/base.css': '@import "./more.css";', 'demo/css/more.css': 'button{background-image:url("../../logo.svg")}',
  })
  const standalone = projectDelivery(p, { programPath: 'demo/app.html' })
  expect(standalone.canvas.blocks).toEqual([])
  expect(standalone.bindings).toEqual({ links: [] })
  expect(Object.keys(standalone.files).sort()).toEqual(['demo/app.html', 'demo/css/base.css', 'demo/css/more.css',
    'demo/entry.js', 'demo/label.js', 'logo.svg'])
  const { html } = await compileDelivery(standalone)
  expect(decodeURIComponent(html)).toContain('已运行')
  expect(html).not.toContain('SECRET')
})

it('keeps program-controlled exits and embedded private pages visible for an explicit scope decision', () => {
  const p = draft(), scope = { pageIds, redirects: { one: 'two' } }
  p.files[fourth] = '<script>if (confirm("go")) window.reader.go("one")</script>'
  expect(deliveryScopeIssues(p, scope)).toMatchObject([{ from: 'four', to: 'one', readonly: true }])
  p.files[fourth] = '<iframe src="one.html"></iframe>'
  expect(() => projectDelivery(p, scope)).toThrow('嵌入网页')
})

it('remaps copied page addresses without rewriting relative links, local camera identifiers or disabled flags', () => {
  const p = draft()
  p.files[fourth] = writeGlxGesture('<a href="two.html">链接</a><p data-jump="two" data-camera="detail">镜头</p><button id="go">选</button>', {
    selector: '#go', trigger: { kind: 'swipe', direction: 'up' }, branches: [{ actions: [{ kind: 'page', target: 'two', disabled: true }] }],
  })
  const copy = structuredClone(p)
  projectDeliveryRoutes(p, copy, () => undefined, { remap: new Map([['two', 'copy-two']]), preserveDisabled: true })
  const html = copy.files[fourth] as string
  expect(html).toContain('href="two.html"')
  expect(html).toContain('data-jump="copy-two" data-camera="detail"')
  expect(readGlxGestures(html)[0].branches[0].actions[0]).toEqual({ kind: 'page', target: 'copy-two', disabled: true })
})
