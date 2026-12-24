// @vitest-environment node
import { expect, it } from 'vitest'
import { importGlxOriginal } from '../../src/main/workbench/glx/GlxInsert'
import { compiledNativePage } from '../../src/main/workbench/htmlImport/compiledNativePage'
import { nativeFrameSource } from '../../src/main/workbench/htmlPreview/HtmlSourceEditService'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'

function example() {
  const designSize = { width: 960, height: 600 }
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="7" height="4"><rect width="7" height="4" fill="green"/></svg>'
  const url = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64')
  const resourceBindings = { 'cw-resource:leaf': 'pic' }
  const html = `<!doctype html><html><head><style>p{background-image:url('cw-resource:leaf')}</style></head>
    <body><p>叶片</p><img src="cw-resource:leaf"><button>观察</button>
    <script>document.querySelector('button').onclick = e => e.target.textContent = '观察完成'</script></body></html>`
  return {
    format: 'compiled-course-v1',
    course: {
      id: 'lesson', schemaVersion: 3, global: { overlay: [] as string[], underlay: [] },
      definitions: { 'guoling.html-program': { implementation: { kind: 'builtin', key: 'guoling.html-program' } } },
      assets: { pic: { url, byteLength: Buffer.byteLength(svg) } },
      surfaces: [{ id: 'sheet', kind: 'slide', childIds: ['content'], designSize }],
      instances: { content: {
        id: 'content', definitionId: 'guoling.html-program', data: { html: 'compiled-web:0', resourceBindings },
        frame: { ...designSize, transform: [1, 0, 0, 1, 0, 0] },
      } },
    },
    webPrograms: { content: [{ program: { nativeData: { html, resourceBindings } } }] },
  }
}

function wrap(data: ReturnType<typeof example>, extra = '') {
  return '<!doctype html><main id="course-root"></main><script type="application/json" id="course-data">' +
    JSON.stringify(data).replaceAll('<', '\\u003c') + '</script>' + extra
}

it('writes only the single nested HTML field when editing the original player file', () => {
  const data = example()
  const source = wrap(data)
  const page = nativeFrameSource(source)!
  const edited = page.replace(page.html.replace('叶片', '枝叶'))
  expect(edited).toBe(source.replace('叶片', '枝叶'))
  expect(nativeFrameSource(edited)?.html).toContain('<p>枝叶</p>')
  data.webPrograms.content.push(data.webPrograms.content[0])
  expect(nativeFrameSource(wrap(data))).toBeUndefined()
})

it.each(['desktop', 'file', 'inline'])('imports the sole native document via %s with one shared asset and retains its dimensions on reopen', async route => {
  const source = wrap(example())
  const fixture = await htmlGlxFixture(source)
  const opened = route === 'desktop' ? await fixture.desktop()
    : await fixture.workflow(route === 'file' ? { from: 'entry.html' } : { content: source })
  const cold = await fixture.reopen(opened.documentId)
  expect(cold.deck.pages).toMatchObject([{ width: 960, height: 600 }])
  const html = cold.files[cold.deck.pages[0].path]
  expect(html).toContain('<p>叶片</p>')
  expect(html).not.toContain('course-data')
  expect(html).not.toContain('cw-resource:')
  expect(Object.keys(cold.files).filter(p => p.endsWith('.svg'))).toHaveLength(1)
  // All three routes now have the same project representation and reader.
  if (route !== 'desktop') return
  const reader = await fixture.offline(cold)
  expect(await reader.locator('img').evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(7)
  expect(await reader.locator('p').evaluate(el => getComputedStyle(el).backgroundImage)).toContain('data:image/svg+xml')
  await reader.locator('button').click()
  expect(await reader.locator('button').innerText()).toBe('观察完成')
}, 15_000)

it('honors explicit whole-page import even if the only original is independently editable', async () => {
  const fixture = await htmlGlxFixture(wrap(example()))
  const opened = await importGlxOriginal(fixture.host, { path: fixture.sourcePath }, async file => file, true)
  const cold = await fixture.reopen(opened.documentId)
  expect(cold.files[cold.deck.pages[0].path]).toContain('course-data')
})

it('keeps the complete program for ambiguous ownership, hand edits, interactions and missing media', async () => {
  const otherPage = example(), otherProgram = example(), moved = example(), missing = example(), overlay = example()
  otherPage.course.surfaces.push({ ...otherPage.course.surfaces[0], id: 'second' })
  otherProgram.webPrograms.content.push(otherProgram.webPrograms.content[0])
  moved.course.instances.content.frame.transform[4] = 100
  missing.course.assets.pic.byteLength++
  overlay.course.global.overlay.push('notes')
  for (const source of [
    wrap(otherPage), wrap(otherProgram), wrap(moved), wrap(missing), wrap(overlay),
    wrap(example(), '<script id="cw-html-authoring-records" type="application/json">{}</script>'),
    wrap(example(), '<script>window.extra = true</script>'),
    wrap(example()).replaceAll('cw-resource:leaf', 'cw-resource:leaf-invalid').replace('leaf-invalid', 'no-binding'),
  ]) expect(await compiledNativePage(source)).toBeUndefined()
})
