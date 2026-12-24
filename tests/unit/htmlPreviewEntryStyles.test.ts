// @vitest-environment jsdom
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { mountHtmlPreviewAgent } from '../../src/shared/html/preview/htmlPreviewAgent'
import { entryStyleChanges } from '../../src/shared/html/developmentEntryStyles'
import { HtmlSourceAnalysis } from '../../src/renderer/documentFiles/html/htmlSourceAnalysis'
import { sourceElementStyleChange } from '../../src/renderer/documentFiles/html/htmlEditingTarget'

const before = '<style>\r\n:root{--accent:red}</style><input><script>const sample="<style>text</style>"</script>'
const after = before.replace('red', 'blue')

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

it('only accepts changes inside unambiguous style text, never script strings, attributes or page edits', () => {
  expect(entryStyleChanges(before, after)).toEqual([{ expected: '\n:root{--accent:red}', css: '\n:root{--accent:blue}' }])
  for (const mixed of [after.replace('text', 'new'), after.replace('<style>', '<style media="print">'),
    after.replace('<input>', '<select></select>'), after + '<style>input{margin:0}</style>'])
    expect(entryStyleChanges(before, mixed)).toBeNull()
  expect(entryStyleChanges(before + before, after + before)).toBeNull()
})

it('installs, changes and removes generated geometry in place without resetting a running program', () => {
  const page = '<head></head><body><input></body>'
  const moved = page.replace('</head>', '<style id="gl-live-style">input{translate:14px}</style></head>')
  const again = moved.replace('14px', '19px')
  document.body.innerHTML = '<input>'
  const input = document.querySelector('input')!
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
  onTestFinished(mountHtmlPreviewAgent(document))
  const send = (data: object) => window.dispatchEvent(new MessageEvent('message', { source: window.parent, data }))
  send({ type: 'html-preview.init', leaseId: 'lease', loadId: 'load' })
  input.value = '继续'
  for (const [a, b] of [[page, moved], [moved, again], [again, page]] as const) {
    send({ type: 'html-preview.styles', loadId: 'load', styles: [], inline: entryStyleChanges(a, b) })
    expect(document.getElementById('gl-live-style')?.textContent).toBe(b.match(/<style.*?>(.+)<\/style>/)?.[1])
    expect(document.querySelector('input')?.value).toBe('继续')
  }
  expect(entryStyleChanges(page, moved.replace('input>', 'p>'))).toBeNull()
})

it('keeps only the submitted program run on remount and removes its projection on undo', async () => {
  document.body.innerHTML = '<section><p class="caption">First</p><p>First</p></section>'
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
  onTestFinished(mountHtmlPreviewAgent(document))
  const send = (data: object) => window.dispatchEvent(new MessageEvent('message', { source: window.parent, data }))
  send({ type: 'html-preview.init', leaseId: 'lease', loadId: 'load' })
  const patch = { type: 'html-preview.patch', loadId: 'load', kind: 'text', handle: 'original',
    live: { selector: '.caption', index: 0 }, expected: 'First', value: 'Revised' }
  send(patch)
  const root = document.querySelector('section')!
  expect(root.textContent).toBe('RevisedFirst')
  root.innerHTML = '<p class="caption">Second</p>'
  await Promise.resolve()
  expect(root.textContent).toBe('Second')
  root.innerHTML = '<p class="caption">First</p><p>First</p>'
  await Promise.resolve()
  expect(root.textContent).toBe('RevisedFirst')
  send({ ...patch, expected: 'Revised', value: 'First' })
  root.innerHTML = '<p class="caption">First</p>'
  await Promise.resolve()
  expect(root.textContent).toBe('First')
})

it('updates the running page and undo in place, refusing changed runtime rules before any partial write', () => {
  document.body.innerHTML = before + '<style data-vite-dev-id="app.css">input{height:30px}</style>'
  const [sheet, external] = document.querySelectorAll('style')
  const input = document.querySelector('input')!
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
  onTestFinished(mountHtmlPreviewAgent(document))
  const receipt = vi.fn()
  const send = (data: object) => window.dispatchEvent(new MessageEvent('message', {
    source: window.parent, data, ports: [{ postMessage: receipt } as unknown as MessagePort],
  }))
  send({ type: 'html-preview.init', leaseId: 'lease', loadId: 'load' })
  input.value = '2'
  input.focus()
  const patch = { type: 'html-preview.styles', loadId: 'load', styles: [], inline: entryStyleChanges(before, after) }
  send({ ...patch, loadId: 'old' })
  expect(receipt).not.toHaveBeenCalled()
  send(patch)
  expect(receipt).toHaveBeenLastCalledWith(true)
  expect(sheet!.sheet!.cssRules[0]!.cssText).toContain('blue')
  expect(document.activeElement).toBe(input)
  expect(input.value).toBe('2')
  send({ ...patch, inline: entryStyleChanges(after, before) })
  expect(receipt).toHaveBeenLastCalledWith(true)
  expect(sheet!.sheet!.cssRules[0]!.cssText).toContain('red')
  sheet!.sheet!.insertRule('input{color:green}')
  send({ ...patch, styles: [{ id: 'app.css', css: 'input{height:60px}' }] })
  expect(receipt).toHaveBeenLastCalledWith(false)
  expect(sheet!.sheet!.cssRules[0]!.cssText).toContain('green')
  expect(external!.textContent).toBe('input{height:30px}')
})

it('keeps a control and its edited state through a source drag and undo without patching a different live style', () => {
  const source = '<body><button id="a">再来</button><button id="b">再来</button><input></body>'
  const moved = source.replace('id="b"', 'id="b" style="translate:-60px 24px;"')
  const a = new HtmlSourceAnalysis(source), b = new HtmlSourceAnalysis(moved)
  expect(sourceElementStyleChange(a, new HtmlSourceAnalysis(moved.replace('id="b"', 'id="c"')))).toBeUndefined()
  expect(sourceElementStyleChange(a, new HtmlSourceAnalysis(moved.replace('<input>', '<input disabled>')))).toBeUndefined()
  document.body.innerHTML = source
  const selected = document.querySelector('button#b')!, field = document.querySelector('input')!
  field.value = '3'
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
  onTestFinished(mountHtmlPreviewAgent(document))
  const receipt = vi.fn()
  const send = (data: object) => window.dispatchEvent(new MessageEvent('message', {
    source: window.parent, data, ports: [{ postMessage: receipt } as unknown as MessagePort],
  }))
  send({ type: 'html-preview.init', leaseId: 'lease', loadId: 'load' })
  const patch = (from: HtmlSourceAnalysis, to: HtmlSourceAnalysis) => {
    const change = sourceElementStyleChange(from, to)
    expect(change).toBeDefined()
    send({ type: 'html-preview.styles', loadId: 'load', styles: [], inline: [change] })
  }
  patch(a, b)
  expect(receipt).toHaveBeenLastCalledWith(true)
  expect(selected.getAttribute('style')).toBe('translate:-60px 24px;')
  expect(document.querySelector('#a')!.hasAttribute('style')).toBe(false)
  patch(b, a)
  expect(receipt).toHaveBeenLastCalledWith(true)
  expect(selected.hasAttribute('style')).toBe(false)
  expect(field.value).toBe('3')
  selected.setAttribute('style', 'translate:15px 0')
  patch(a, b)
  expect(receipt).toHaveBeenLastCalledWith(false)
  expect(selected.getAttribute('style')).toBe('translate:15px 0')
})
