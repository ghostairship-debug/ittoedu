import { expect, it, vi } from 'vitest'
import { HtmlPreviewController } from '../../src/renderer/documentFiles/html/htmlPreviewController'
import type { HtmlPreviewLease } from '../../src/shared/workbench/htmlPreview'
import { createDomAuthoring } from '../../src/shared/html/preview/authoringDom'
import { createNestedDomAuthoring } from '../../src/shared/html/preview/nestedAuthoringDom'

it('releases old fields and admits waiting live cards within the 64-key frame protocol', () => {
  const iframe = document.createElement('iframe'); document.body.append(iframe)
  const post = vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation(() => {})
  const lease = { leaseId: 'lease', loadId: 'load', documentId: 'html', epoch: 'epoch', revision: 0, bindingVersion: 1, url: 'about:blank' }
  const controller = new HtmlPreviewController(iframe, lease, { onTarget: vi.fn(), onReady: vi.fn(), onEditModeReady: vi.fn(),
    onPage: vi.fn(), onEditing: vi.fn(), onApplied: vi.fn(), onEditSettled: vi.fn(), onPatchMismatch: vi.fn() })
  const keys = () => post.mock.calls.at(-1)![0].authorKeys
  try {
    for (let i = 0; i < 70; i++) {
      const release = controller.retainCard('field-' + i)
      expect(keys()).toEqual(['field-' + i])
      release()
    }
    const releases = Array.from({ length: 65 }, (_, i) => controller.retainCard('live-' + i))
    expect(keys()).toHaveLength(64)
    expect(keys()).not.toContain('live-64')
    releases[0]!()
    expect(keys()).toHaveLength(64)
    expect(keys()).toContain('live-64')
    expect(keys()).not.toContain('live-0')
    releases.slice(1).forEach(release => release())
    expect(keys()).toEqual([])
    expect(post.mock.calls.every(([message]) => message.authorKeys.length <= 64)).toBe(true)
  } finally { controller.dispose(); post.mockRestore(); iframe.remove() }
})

it('resumes only the original source text after reload even when two labels match', () => {
  const frame = document.createElement('iframe'); document.body.append(frame)
  const doc = frame.contentDocument!
  const labels = '<main><span id="east">Recorded</span><span id="north">Recorded</span></main>'
  const records = {}
  doc.body.innerHTML = labels
  const first = createDomAuthoring(doc.documentElement, { records: () => records })
  const { authorKey, record } = first.describe(doc.getElementById('north')!.firstChild!)!
  first.dispose()
  doc.body.innerHTML = labels
  const next = createNestedDomAuthoring(doc.documentElement, createDomAuthoring, { records: () => records })
  try {
    const north = doc.getElementById('north')!.firstChild!
    expect(next.resumeSourceText(authorKey, record, () => false)).toBeUndefined()
    expect(next.resumeSourceText(authorKey, record, node => node === north)).toBe(north)
    expect(next.describe(north)?.authorKey).toBe(authorKey)
    expect(next.describe(doc.getElementById('east')!.firstChild!)?.authorKey).not.toBe(authorKey)
    expect(records).toEqual({})
  } finally { next.dispose(); frame.remove() }
})

it('tracks original HTML author target geometry after deselection, rejects stale reports and selects only on explicit click', () => {
  const iframe = document.createElement('iframe'); document.body.append(iframe)
  const post = vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation(() => {})
  let width = 400
  Object.defineProperty(iframe, 'clientWidth', { get: () => width }); Object.defineProperty(iframe, 'clientHeight', { value: 200 })
  iframe.getBoundingClientRect = () => new DOMRect(100, 50, 800, 400)
  const lease = { leaseId: 'lease', loadId: 'load', documentId: 'html', epoch: 'epoch', revision: 0, bindingVersion: 1, url: 'http://127.0.0.1/fixture' } satisfies HtmlPreviewLease
  const controller = new HtmlPreviewController(iframe, lease, { onTarget: vi.fn(), onReady: vi.fn(), onEditModeReady: vi.fn(), onPage: vi.fn(), onEditing: vi.fn(), onApplied: vi.fn(), onEditSettled: vi.fn(), onPatchMismatch: vi.fn() })
  const target = { handle: 'title', kind: 'text', domPath: [], sectionOrder: null, rawText: 'Hello', attributeName: null,
    rect: { x: 20, y: 40, width: 100, height: 20 }, scriptCreated: false,
    authoring: { authorKey: 'title-key', record: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'p', index: 0 }], textIndex: 0, baseline: 'Hello' }, overrides: {} } } }
  const report = (seq: number, targets = [target], loadId = 'load') => window.dispatchEvent(new MessageEvent('message', { source: iframe.contentWindow,
    data: { event: 'card-targets', protocol: 1, leaseId: 'lease', loadId, seq, targets } }))
  try {
    controller.retainCard('title-key')
    controller.setEditMode(true); expect(controller.cardRect('title-key')).toBeNull()
    expect(post).toHaveBeenCalledWith({ type: 'html-preview.card-targets', loadId: 'load', authorKeys: ['title-key'] }, '*')
    report(2)
    expect(controller.cardRect('title-key')).toMatchObject({ x: 140, y: 130, width: 200, height: 40 })
    expect(post.mock.calls.filter(call => call[0].type === 'html-preview.select-author')).toHaveLength(0)
    controller.clearSelection(); expect(controller.cardRect('title-key')).not.toBeNull()
    report(1, []); report(3, [], 'previous-load'); expect(controller.cardRect('title-key')).not.toBeNull()
    expect(controller.selectAuthor('title-key')).toBe(true)
    expect(post).toHaveBeenCalledWith({ type: 'html-preview.select-author', loadId: 'load', authorKey: 'title-key' }, '*')
    report(4, []); expect(controller.cardRect('title-key')).toBeNull(); expect(controller.selectAuthor('title-key')).toBe(false)

    controller.setEditMode(false)
    const measurements = () => post.mock.calls.filter(call => call[0].type === 'html-preview.card-targets')
    post.mockClear()
    controller.patch({ kind: 'text', domPath: [], attributes: {}, expected: 'Hello', value: 'Longer title' })
    expect(measurements()).toHaveLength(0)
    controller.cardRect('title-key')
    expect(measurements()).toHaveLength(1)
    width = 200
    controller.cardRect('title-key')
    expect(measurements()).toHaveLength(2)
    report(5, [{ ...target, rect: { ...target.rect, x: 10, width: 120 } }])
    expect(controller.cardRect('title-key')).toMatchObject({ x: 140, width: 480 })
    expect(measurements()).toHaveLength(2)
  } finally { controller.dispose(); post.mockRestore(); iframe.remove() }
})
