import { launchTestChromium } from '../helpers/launchTestChromium'
import { legacyHtml } from '../helpers/legacyHtml'
import { expectMountedParagraphImage } from '../helpers/htmlParagraphLayout'
import { expect, it, vi } from 'vitest'
import * as scanner from '../../src/shared/html/htmlSourceScanner'
import { analyzeHtmlAuthoringRecords, extractHtmlAuthoringRecords, patchHtmlAuthoringRecords, readHtmlAuthoringRecords, readHtmlFrameSources, refreshHtmlAuthoringConsumer, updateHtmlParagraphLayout } from '../../src/shared/html/htmlAuthoringRecords'
import { reconcileHtmlRewrite } from '../../src/shared/html/htmlRewrite'
import { sourceEditsFromChanges } from '../../src/shared/document/sourceMerge'
import type { ComponentAuthorRecord } from '../../src/shared/html/preview/contracts'

const record: ComponentAuthorRecord = { kind: 'text', binding: { kind: 'dom',
  path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0 }], textIndex: 0, baseline: 'Original' }, overrides: { text: 'Changed' } }

it('materializes legacy captions with or without a saved bootstrap and never re-executes it', () => {
  const original = '<html><head></head><body><p>Original</p></body></html>'
  const legacy = legacyHtml(original, { field: record }, { 'child.html': { html: '<p>Child</p>', base: 'child.html' } })
  const previous = legacy + '<script id="cw-html-frame-bootstrap">window.oldBridge=true;</script>'
  const delivered = refreshHtmlAuthoringConsumer(previous)
  expect(delivered).toBe(original.replace('Original', 'Changed'))
  expect(refreshHtmlAuthoringConsumer(delivered)).toBe(delivered)
  expect(refreshHtmlAuthoringConsumer(legacy)).toBe(delivered)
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
    const reuse = vi.fn(() => prepared)
    const analysis = analyzeHtmlAuthoringRecords(source, reuse)
    expect(reuse).toHaveBeenCalledOnce()
    expect(scan.mock.calls.filter(call => call[0] === source)).toHaveLength(0)
    const changes: Array<{ from: number; to: number; inserted: number }> = []
    const updated = patchHtmlAuthoringRecords(source, { ...analysis.authoringRecords, field: record }, { tokens: reuse }, changes)
    expect(reuse).toHaveBeenCalledTimes(2)
    expect(extractHtmlAuthoringRecords(updated).source).toBe(source.replace('Original', 'Changed'))
    const edits = sourceEditsFromChanges(source, updated, changes)!
    expect(edits).toBeDefined()
    expect(edits.every(edit => !source.slice(edit.from, edit.to).includes('KEEP'.repeat(10)) && !edit.text.includes('KEEP'.repeat(10)))).toBe(true)
    let replayed = source
    for (const edit of [...edits].sort((a, b) => b.from - a.from)) replayed = replayed.slice(0, edit.from) + edit.text + replayed.slice(edit.to)
    expect(replayed).toBe(updated)
  } finally { scan.mockRestore() }
})

it('removes text origin stamps only with legacy author records and retains lookalike user content', () => {
  const stamp = '<!--cw-text:t0-' + 'a'.repeat(64) + '-0-->'
  const original = '<html><head></head><body><p>Original</p></body></html>'
  const marked = original.replace('Original', 'Original' + stamp)
  const old = legacyHtml(marked, { field: record })
  const recovered = analyzeHtmlAuthoringRecords(old, () => scanner.scanHtmlSource(old).tokens)
  expect(recovered.source).toBe(original)
  expect(recovered.authoringRecords.field?.overrides.text).toBe('Changed')
  expect(refreshHtmlAuthoringConsumer(old)).toBe(original.replace('Original', 'Changed'))

  for (const example of [
    '<script>const demo = "cw-html-authoring-records"</script>',
    '<script type="application/json" id="cw-html-authoring-records">{"example":true}</script>',
  ]) {
    const source = marked.replace('</head>', example + '</head>')
    const tokens = scanner.scanHtmlSource(source).tokens
    const analysis = analyzeHtmlAuthoringRecords(source, () => tokens)
    expect(analysis.source).toBe(source)
    expect(analysis.authoringRecords).toEqual({})
    expect(patchHtmlAuthoringRecords(source, { field: record }, { tokens: () => tokens }))
      .toBe(source.replace('Original', 'Changed'))
  }
})

it('recovers frame sources from an old document before a record-only update strips the wrapper', () => {
  const source = '<html><head></head><body><p>Original</p></body></html>'
  const sources = { 'child.html': { html: '<p>Child</p>', base: 'child.html' } }
  const old = legacyHtml(source, { field: record }, sources) + '<script id="cw-html-frame-bootstrap">window.oldBridge=true</script>'
  expect(readHtmlFrameSources(old)).toEqual(sources)
  const editing = refreshHtmlAuthoringConsumer(old, undefined, { editing: true })
  expect(readHtmlFrameSources(editing)).toEqual(sources)
  expect(editing).not.toContain('window.oldSoftware')
  expect(editing).not.toContain('window.oldBridge')
  const tokens = scanner.scanHtmlSource(old).tokens
  const next = patchHtmlAuthoringRecords(old, { field: { ...record, overrides: { text: 'Again' } } }, { tokens: () => tokens })
  expect(readHtmlFrameSources(next)).toEqual({})
  expect(readHtmlAuthoringRecords(next)).toEqual({})
  expect(next).toBe(source.replace('Original', 'Again'))
})

it('does not let prepared tokens bypass duplicate or invalid existing metadata diagnostics', () => {
  const source = '<html><head></head><body><p>Original</p></body></html>'
  const saved = legacyHtml(source, { field: record })
  const data = scanner.indexHtmlElements(saved).elements.find(region => region.id === 'cw-html-authoring-records')!
  const duplicate = saved + saved.slice(data.full.start, data.full.end)
  expect(() => patchHtmlAuthoringRecords(duplicate, { field: record }, { tokens: () => scanner.scanHtmlSource(duplicate).tokens })).toThrow('作者数据区重复')
  const invalid = saved.slice(0, data.content.start) + '{"version":1,"records":null}' + saved.slice(data.content.end)
  expect(() => patchHtmlAuthoringRecords(invalid, { field: record }, { tokens: () => scanner.scanHtmlSource(invalid).tokens })).toThrow('作者数据区格式不完整')
})

it('retains unconvertible old edits and applies independent fields without replay or a new override', () => {
  const raw = '<html><body><p>Original</p><h1>Heading</h1><div id="slot"></div></body></html>'
  const address = (tag: string, index: number, baseline: string, text: string): ComponentAuthorRecord => ({
    kind: 'text', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 }, { tag, index }], baseline },
    overrides: { text },
  })
  const prior = address('div', 2, 'Program output', 'Keep </script> & input')
  const hosted = { 'old.html': { html: '<p>Original child</p>', base: 'old.html' } }
  const original = legacyHtml(raw, { prior, paragraph: record }, hosted)
  const title = address('h1', 1, 'Heading', 'New heading')
  const changes: { from: number; to: number; inserted: number }[] = []
  const saved = patchHtmlAuthoringRecords(original, { ...readHtmlAuthoringRecords(original), title }, {}, changes)
  expect(sourceEditsFromChanges(original, saved, changes)).toBeDefined()
  expect(extractHtmlAuthoringRecords(saved)).toEqual({
    source: raw.replace('Original', 'Changed').replace('Heading', 'New heading'),
    authoringRecords: { prior }, frameSources: hosted,
  })
  expect(saved).not.toContain('window.oldSoftware')
  expect(refreshHtmlAuthoringConsumer(saved)).toBe(saved)
  expect(() => patchHtmlAuthoringRecords(saved, { prior: { ...prior, overrides: { text: 'New request' } } }))
    .toThrow(/无法确定唯一可写/)
  expect(readHtmlAuthoringRecords(saved)).toEqual({ prior })
})

it('keeps a merged caption editable without playing back an empty override', () => {
  const raw = '<html><head></head><body><p data-cw-author-key="field">Original</p></body></html>'
  const paragraph = { tag: 'p', index: 0, attributes: { 'data-cw-author-key': 'field' } }
  const caption = { ...record, binding: { ...record.binding, path: [record.binding.path[0], paragraph] } }
  const saved = patchHtmlAuthoringRecords(raw, { field: caption })
  const merged = reconcileHtmlRewrite(saved, raw.replace('Original', 'Changed')).source
  expect(readHtmlAuthoringRecords(merged)).toEqual({})
  expect(merged).not.toContain('cw-html-authoring-consumer')
  expect(merged).toContain('>Changed</p>')
  const field = { ...record, binding: { ...record.binding, baseline: 'Changed' } }
  const next = patchHtmlAuthoringRecords(merged, { field: { ...field, overrides: { text: 'Again' } } })
  expect(next).toContain('>Again</p>')
  expect(next).not.toContain('cw-html-authoring-consumer')
  const placed = updateHtmlParagraphLayout(merged.replace('</body>', '<p><img style="--flow-bilateral:1"></p></body>'))
  expectMountedParagraphImage(placed)
  expect(placed).not.toContain('__cwHtmlAuthoringConsumer')
  expect(readHtmlAuthoringRecords(placed)).toEqual({})
  expect(placed).toContain('>Changed</p>')
})

it('projects a source-bound offset once and keeps the same record editable in the preview', () => {
  const raw = '<html><head></head><body><p data-cw-author-key="field">Original</p></body></html>'
  const paragraph = { tag: 'p', index: 0, attributes: { 'data-cw-author-key': 'field' } }
  const moved = (x: number): ComponentAuthorRecord => ({ ...record,
    binding: { ...record.binding, path: [record.binding.path[0], paragraph] },
    overrides: { geometry: { translateX: x, translateY: -4 } } })
  const first = patchHtmlAuthoringRecords(raw, { field: moved(14) })
  const offset = (source: string) => new DOMParser().parseFromString(source, 'text/html').querySelector('p')?.style.translate
  expect(offset(first)).toBe('14px -4px')
  expect(first).not.toContain('data-cw-author-key')
  expect(first).not.toContain('cw-html-frame-bootstrap')
  const preview = refreshHtmlAuthoringConsumer(first, undefined, { editing: true })
  expect(preview).toBe(first)
  expect(readHtmlAuthoringRecords(preview)).toEqual({})
  const again = patchHtmlAuthoringRecords(first, { field: { ...record, overrides: { geometry: { translateX: -7, translateY: 0 } } } })
  expect(offset(again)).toBe('7px -4px')
  expect(extractHtmlAuthoringRecords(again).source).toBe(again)
  expect(refreshHtmlAuthoringConsumer(again)).toBe(again)
  const styled = refreshHtmlAuthoringConsumer(again.replace('<head>', '<head><style>p{translate:20px}</style>'))
  expect(styled).not.toContain('MutationObserver')
  expect(styled).toContain('<style>p{translate:20px}</style>')
  expect(offset(styled)).toBe('7px -4px')
  const ambiguous = raw.replace('</body>', '<p data-cw-author-key="field">Original</p></body>')
  expect(() => patchHtmlAuthoringRecords(ambiguous, { field: moved(7) })).toThrow(/源码/)
})

it('moves directly anchored and nested control boxes without any caption watcher', async () => {
  const html = '<body><button style="transform:rotate(3deg)" data-cw-author-key="field">Original</button><script>var count = 0</script></body>'
  const button = { tag: 'button', index: 0, attributes: { 'data-cw-author-key': 'field' } }
  const moved: ComponentAuthorRecord = { ...record, binding: { ...record.binding, path: [record.binding.path[0], button] },
    overrides: { geometry: { control: true, translateX: 29 } } }
  const saved = patchHtmlAuthoringRecords(html, { field: moved })
  expect(saved).not.toContain('MutationObserver')
  expect(saved).not.toContain('__cwHtmlAuthoringConsumer')
  expect(extractHtmlAuthoringRecords(saved)).toMatchObject({ source: saved, authoringRecords: {} })
  expect(saved).toContain('rotate(3deg)')
  expect(refreshHtmlAuthoringConsumer(saved, undefined, { editing: true })).toBe(saved)

  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    await page.setContent(saved)
    const action = page.locator('button').first()
    const offset = () => action.evaluate(node => getComputedStyle(node).translate)
    expect(await offset()).toBe('29px')
    await action.evaluate(node => {
      const copy = document.createElement('button')
      copy.textContent = 'Another action'
      node.after(copy)
      node.textContent = '1'
    })
    expect(await offset()).toBe('29px')
    expect(await page.locator('button').last().evaluate(node => getComputedStyle(node).translate)).toBe('none')
    await action.evaluate(node => node.replaceWith(node.cloneNode(true)))
    expect(await offset()).toBe('29px')
    await action.evaluate(node => node.removeAttribute('style'))
    expect(await offset()).toBe('none')
    await action.evaluate(node => { node.textContent = 'Original' })
    expect(await offset()).toBe('none')
  } finally { await browser.close() }

  const nested = html.replace(' data-cw', '><span data-cw').replace('</button>', '</span></button>')
  const label = { ...moved, binding: { ...moved.binding,
    path: [record.binding.path[0], { tag: 'button', index: 0 }, { ...button, tag: 'span' }] } }
  const native = patchHtmlAuthoringRecords(nested, { field: label })
  expect(native).not.toContain('__cwHtmlAuthoringConsumer')
  const parsed = new DOMParser().parseFromString(native, 'text/html')
  expect(parsed.querySelector('button')?.style.translate).toBe('29px 0px')
  expect(parsed.querySelector('span')?.style.translate).toBe('')
})
