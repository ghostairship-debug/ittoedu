import { chromium } from 'playwright'
import { expect, it, vi } from 'vitest'
import * as scanner from '../../src/shared/html/htmlSourceScanner'
import { analyzeHtmlAuthoringRecords, extractHtmlAuthoringRecords, patchHtmlAuthoringRecords, readHtmlAuthoringRecords, readHtmlFrameSources, refreshHtmlAuthoringConsumer, updateHtmlParagraphLayout } from '../../src/shared/html/htmlAuthoringRecords'
import { reconcileHtmlRewrite } from '../../src/shared/html/htmlRewrite'
import { htmlFrameAuthoringBootstrapSource } from '../../src/shared/html/htmlFrameAuthoring'
import { sourceEditsFromChanges } from '../../src/shared/document/sourceMerge'
import type { ComponentAuthorRecord } from '../../src/shared/contracts/component-platform/runtime'

const record: ComponentAuthorRecord = { kind: 'text', binding: { kind: 'dom',
  path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0 }], textIndex: 0, baseline: 'Original' }, overrides: { text: 'Changed' } }

it('shares the installed factory while keeping legacy documents without a bootstrap readable', () => {
  // A top-level caption now replays directly. Keep an actual child source for the bridge case.
  const saved = patchHtmlAuthoringRecords('<html><head></head><body><p>Original</p></body></html>', { field: record },
    { sources: { 'child.html': { html: '<p>Child</p>', base: 'child.html' } } })
  const bootstrap = scanner.indexHtmlElements(saved).elements.find(node => node.id === 'cw-html-frame-bootstrap')!
  const previous = saved.slice(0, bootstrap.content.start) + 'window.oldBridge=true;' + saved.slice(bootstrap.content.end)
  const delivered = refreshHtmlAuthoringConsumer(previous)
  expect(delivered).toBe(saved)
  expect(refreshHtmlAuthoringConsumer(delivered)).toBe(delivered)
  const legacy = saved.slice(0, bootstrap.full.start) + saved.slice(bootstrap.full.end)
  expect(refreshHtmlAuthoringConsumer(saved)).toBe(saved)
  expect(saved.slice(bootstrap.full.end)).toContain('bridge.domFactory')
  const frame = document.createElement('iframe')
  document.body.append(frame)
  try {
    const doc = frame.contentDocument!
    doc.open(); doc.write(refreshHtmlAuthoringConsumer(legacy)); doc.close()
    expect(doc.querySelector('p')?.textContent).toBe('Changed')
  } finally { frame.remove() }
})

it('reuses caller-owned lexical facts and retains exact source changes and unrelated author bytes', () => {
  const source = '<html><head><script>const inert="cw-html-authoring-records";</script></head><body><p>Original</p><script type="application/json">' + 'KEEP'.repeat(10_000) + '</script></body></html>'
  const prepared = scanner.scanHtmlSource(source).tokens
  const scan = vi.spyOn(scanner, 'scanHtmlSource')
  try {
    const analysis = analyzeHtmlAuthoringRecords(source, () => prepared)
    const changes: Array<{ from: number; to: number; inserted: number }> = []
    const updated = patchHtmlAuthoringRecords(source, { ...analysis.authoringRecords, field: record }, { tokens: () => prepared }, changes)
    expect(scan.mock.calls.filter(call => call[0] === source)).toHaveLength(0)
    expect(extractHtmlAuthoringRecords(updated).source).toBe(source)
    const edits = sourceEditsFromChanges(source, updated, changes)!
    expect(edits).toBeDefined()
    expect(edits.every(edit => !source.slice(edit.from, edit.to).includes('KEEP'.repeat(10)) && !edit.text.includes('KEEP'.repeat(10)))).toBe(true)
    let replayed = source
    for (const edit of [...edits].sort((a, b) => b.from - a.from)) replayed = replayed.slice(0, edit.from) + edit.text + replayed.slice(edit.to)
    expect(replayed).toBe(updated)
  } finally { scan.mockRestore() }
})

it('still upgrades old executable software while retaining frame sources on a record-only update', () => {
  const source = '<html><head></head><body><p>Original</p></body></html>'
  const sources = { 'child.html': { html: '<p>Child</p>', base: 'child.html' } }
  const saved = patchHtmlAuthoringRecords(source, { field: record }, { sources })
  const regions = scanner.indexHtmlElements(saved).elements
  let old = saved
  for (const region of regions.filter(region => ['cw-html-frame-bootstrap', 'cw-html-authoring-consumer'].includes(region.id ?? '')).sort((a, b) => b.content.start - a.content.start)) {
    old = old.slice(0, region.content.start) + 'window.oldSoftware=true;' + old.slice(region.content.end)
  }
  const tokens = scanner.scanHtmlSource(old).tokens
  const next = patchHtmlAuthoringRecords(old, { field: { ...record, overrides: { text: 'Again' } } }, { tokens: () => tokens })
  expect(readHtmlFrameSources(next)).toEqual(sources)
  expect(readHtmlAuthoringRecords(next).field.overrides.text).toBe('Again')
  const bootstrap = scanner.indexHtmlElements(next).elements.find(region => region.id === 'cw-html-frame-bootstrap')!
  expect(next.slice(bootstrap.content.start, bootstrap.content.end)).toBe(htmlFrameAuthoringBootstrapSource())
  expect(next).not.toContain('window.oldSoftware=true;')
})

it('does not let prepared tokens bypass duplicate or invalid existing metadata diagnostics', () => {
  const source = '<html><head></head><body><p>Original</p></body></html>'
  const saved = patchHtmlAuthoringRecords(source, { field: record })
  const data = scanner.indexHtmlElements(saved).elements.find(region => region.id === 'cw-html-authoring-records')!
  const duplicate = saved + saved.slice(data.full.start, data.full.end)
  expect(() => patchHtmlAuthoringRecords(duplicate, { field: record }, { tokens: () => scanner.scanHtmlSource(duplicate).tokens })).toThrow('作者数据区重复')
  const invalid = saved.slice(0, data.content.start) + '{"version":1,"records":null}' + saved.slice(data.content.end)
  expect(() => patchHtmlAuthoringRecords(invalid, { field: record }, { tokens: () => scanner.scanHtmlSource(invalid).tokens })).toThrow('作者数据区格式不完整')
})

it('keeps a merged caption editable without playing back an empty override', () => {
  const raw = '<html><head></head><body><p data-cw-author-key="field">Original</p></body></html>'
  const paragraph = { tag: 'p', index: 0, attributes: { 'data-cw-author-key': 'field' } }
  const caption = { ...record, binding: { ...record.binding, path: [record.binding.path[0], paragraph] } }
  const saved = patchHtmlAuthoringRecords(raw, { field: caption })
  const merged = reconcileHtmlRewrite(saved, raw.replace('Original', 'Changed')).source
  const field = readHtmlAuthoringRecords(merged).field
  expect(field).toMatchObject({ binding: { baseline: 'Changed' } })
  expect(field.overrides).toEqual({})
  expect(merged).not.toContain('cw-html-authoring-consumer')
  const next = patchHtmlAuthoringRecords(merged, { field: { ...field, overrides: { text: 'Again' } } })
  expect(next).toContain('cw-html-authoring-consumer')
  const placed = updateHtmlParagraphLayout(merged.replace('</body>', '<p><img style="--flow-bilateral:1"></p></body>'))
  expect(placed).toContain('imageLayout.mount(img)')
  expect(placed).not.toContain('__cwHtmlAuthoringConsumer')
  expect(readHtmlAuthoringRecords(placed).field).toEqual(field)
})

it('projects a source-bound offset once and keeps the same record editable in the preview', () => {
  const raw = '<html><head></head><body><p data-cw-author-key="field">Original</p></body></html>'
  const paragraph = { tag: 'p', index: 0, attributes: { 'data-cw-author-key': 'field' } }
  const moved = (x: number): ComponentAuthorRecord => ({ ...record,
    binding: { ...record.binding, path: [record.binding.path[0], paragraph] },
    overrides: { geometry: { translateX: x, translateY: -4 } } })
  const first = patchHtmlAuthoringRecords(raw, { field: moved(14) })
  expect(first).toContain('[data-cw-author-key="field"]{translate:14px -4px}')
  expect(first).not.toContain('cw-html-frame-bootstrap')
  const preview = refreshHtmlAuthoringConsumer(first, undefined, { editing: true })
  expect(preview).not.toContain('translate:14px')
  expect(readHtmlAuthoringRecords(preview)).toEqual({ field: moved(14) })
  const again = patchHtmlAuthoringRecords(first, { field: moved(7) })
  expect(again).not.toContain('translate:14px')
  expect(again).toContain('translate:7px -4px')
  expect(extractHtmlAuthoringRecords(again).source).toBe(raw)
  expect(refreshHtmlAuthoringConsumer(again)).toBe(again)

  const styled = refreshHtmlAuthoringConsumer(again.replace('<head>', '<head><style>p{translate:20px}</style>'))
  expect(styled).toContain('MutationObserver')
  expect(styled).not.toContain('cw-html-frame-bootstrap')
  expect(styled).not.toContain('translate:7px -4px')
  const ambiguous = raw.replace('</body>', '<p data-cw-author-key="field">Original</p></body>')
  expect(patchHtmlAuthoringRecords(ambiguous, { field: moved(7) })).not.toContain('translate:7px -4px')
})

it('moves a directly anchored button without the editor and leaves nested controls to the DOM adapter', async () => {
  const html = '<body><button style="transform:rotate(3deg)" data-cw-author-key="field">Original</button><script>var count = 0</script></body>'
  const button = { tag: 'button', index: 0, attributes: { 'data-cw-author-key': 'field' } }
  const moved: ComponentAuthorRecord = { ...record, binding: { ...record.binding, path: [record.binding.path[0], button] },
    overrides: { geometry: { control: true, translateX: 29 } } }
  const saved = patchHtmlAuthoringRecords(html, { field: moved })
  expect(saved).toContain('MutationObserver')
  expect(saved).not.toContain('__cwHtmlAuthoringConsumer')
  expect(extractHtmlAuthoringRecords(saved)).toMatchObject({ source: html, authoringRecords: { field: moved } })
  expect(refreshHtmlAuthoringConsumer(saved, undefined, { editing: true })).toContain('__cwHtmlAuthoringConsumer')

  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
  try {
    const page = await browser.newPage()
    await page.setContent(saved)
    const action = page.locator('button').first()
    const offset = () => action.evaluate(node => getComputedStyle(node).translate)
    expect(await offset()).toBe('29px')
    await action.evaluate(node => {
      const copy = node.cloneNode(true)
      copy.textContent = 'Another action'
      node.after(copy)
      node.textContent = '1'
    })
    expect(await offset()).toBe('29px')
    expect(await page.locator('button').last().evaluate(node => getComputedStyle(node).translate)).toBe('none')
    await action.evaluate(node => node.replaceWith(node.cloneNode(true)))
    expect(await offset()).toBe('none')
    await action.evaluate(node => { node.textContent = 'Original' })
    expect(await offset()).toBe('29px')
  } finally { await browser.close() }

  const nested = html.replace(' data-cw', '><span data-cw').replace('</button>', '</span></button>')
  const label = { ...moved, binding: { ...moved.binding,
    path: [record.binding.path[0], { tag: 'button', index: 0 }, { ...button, tag: 'span' }] } }
  expect(patchHtmlAuthoringRecords(nested, { field: label })).toContain('__cwHtmlAuthoringConsumer')
})
