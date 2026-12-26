import { afterEach, expect, it, vi, onTestFinished } from 'vitest'
import { installAuthoringInputArbitration, authoringCaretOffset } from '../../src/shared/html/preview/ownedDocumentAuthoring'
import { HtmlPreviewController, type HtmlTargetReport } from '../../src/renderer/documentFiles/html/htmlPreviewController'
import { htmlNodePath, htmlTargetFromPreview, htmlTargetNode } from '../../src/renderer/documentFiles/html/htmlEditingTarget'
import { inspectHtmlSource, flattenHtmlSourceNodes } from '../../src/shared/html/htmlSourceStructure'
import { extractHtmlAuthoringRecords, readHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { createDomAuthoring } from '../../src/shared/html/preview/authoringDom'
import { decorateHtmlFrameAuthoring, installHtmlFrameAuthoring } from '../../src/shared/html/htmlFrameAuthoring'
import { htmlPaintFixture } from '../helpers/htmlPaintFixture'
import { mountHtmlPreviewAgent } from '../../src/shared/html/preview/htmlPreviewAgent'
import { HtmlSourceAnalysis } from '../../src/renderer/documentFiles/html/htmlSourceAnalysis'
import { analyzeHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { decodeHtmlEntities, indexHtmlElements, scanHtmlSource } from '../../src/shared/html/htmlSourceScanner'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren() })

it('arbitrates the first pointer event before authored handlers, then releases normal run behavior', () => {
  const button = document.createElement('button'); button.textContent = 'Start'; document.body.append(button)
  let editing = true
  const select = vi.fn(), edit = vi.fn(), business = vi.fn()
  // The same function source is used in the early parser bootstrap.
  const install = new Function(`return (${installAuthoringInputArbitration.toString()})`)() as typeof installAuthoringInputArbitration
  const release = install(document, { editing: () => editing, select, edit })
  button.addEventListener('pointerdown', business)
  button.addEventListener('click', business)
  button.addEventListener('dblclick', business)
  try {
    const down = new MouseEvent('pointerdown', { button: 0, clientX: 11, clientY: 22, bubbles: true, cancelable: true })
    button.dispatchEvent(down)
    button.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }))
    button.dispatchEvent(new MouseEvent('click', { button: 0, bubbles: true, cancelable: true }))
    expect(down.defaultPrevented).toBe(true)
    expect(select).toHaveBeenCalledTimes(1)
    expect(select.mock.calls[0]?.[0]).toEqual({ x: 11, y: 22 })
    button.dispatchEvent(new MouseEvent('dblclick', { button: 0, clientX: 11, clientY: 22, bubbles: true, cancelable: true }))
    expect(select).toHaveBeenCalledTimes(1)
    expect(edit).toHaveBeenCalledTimes(1)
    expect(edit.mock.calls[0]?.[1].type).toBe('dblclick')
    expect(business).not.toHaveBeenCalled()
    editing = false
    button.dispatchEvent(new MouseEvent('pointerdown', { button: 0, bubbles: true, cancelable: true }))
    button.dispatchEvent(new MouseEvent('click', { button: 0, bubbles: true, cancelable: true }))
    expect(business).toHaveBeenCalledTimes(2)
  } finally { release() }
})

it('passes a draggable hit only to the same press, even across cancellation and text selection', () => {
  const select = vi.fn().mockReturnValueOnce('title').mockReturnValueOnce(undefined).mockReturnValueOnce('caption')
  const gesture = vi.fn(), extend = vi.fn()
  let text = false
  const release = installAuthoringInputArbitration(document, {
    editing: () => true, contentEditing: () => text, select, gesture, extend,
  })
  const fire = (type: string) => document.body.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }))
  try {
    fire('pointerdown'); fire('pointermove'); fire('pointercancel')
    fire('pointerdown'); fire('pointerup')
    text = true
    fire('pointerdown'); fire('pointerup')
    expect(gesture.mock.calls.map(([, event, phase, handle]) => [event.type, phase, handle])).toEqual([
      ['pointerdown', 'start', 'title'], ['pointermove', 'update', undefined], ['pointercancel', 'cancel', undefined],
      ['pointerdown', 'start', undefined], ['pointerup', 'end', undefined],
    ])
    expect(extend).toHaveBeenCalledTimes(1)
  } finally { release() }
})

it('keeps one discovery IPC in flight and retains the latest scan without losing its chunks', async () => {
  const iframe = document.createElement('iframe'); document.body.append(iframe)
  const original = window.desktopAPI
  const pending: Array<{ targets: Array<{ handle: string }>; resolve(value: unknown): void }> = []
  window.desktopAPI = { ...original, workspaceFiles: vi.fn(input => new Promise(resolve => {
    pending.push({ targets: (input as { targets: Array<{ handle: string }> }).targets, resolve })
  })) } as typeof window.desktopAPI
  vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation(() => {})
  const controller = new HtmlPreviewController(iframe, { leaseId: 'lease', loadId: 'load', documentId: 'doc', epoch: 'epoch',
    revision: 1, bindingVersion: 1, url: 'https://preview.invalid/' }, {
    onTarget: vi.fn(), onReady: vi.fn(), onEditModeReady: vi.fn(), onPage: vi.fn(), onEditing: vi.fn(),
    onApplied: vi.fn(), onEditSettled: vi.fn(), onPatchMismatch: vi.fn(),
  })
  const report = (seq: number, scanId: string, handle: string) => window.dispatchEvent(new MessageEvent('message', {
    source: iframe.contentWindow, data: { protocol: 1, leaseId: 'lease', loadId: 'load', event: 'edit-targets', seq, scanId,
      targets: [{ handle, kind: 'text', domPath: [], sectionOrder: null, rawText: 'text', attributeName: null,
        rect: { x: 0, y: 0, width: 10, height: 10 }, scriptCreated: false }] },
  }))
  try {
    controller.setEditMode(true)
    report(1, 'old', 'old-in-flight'); report(2, 'old', 'old-pending')
    report(3, 'latest', 'latest-a'); report(4, 'latest', 'latest-b')
    expect(pending).toHaveLength(1)
    pending[0]!.resolve({ revision: 1, targets: [] })
    for (let i = 0; i < 5; i++) await Promise.resolve()
    expect(pending).toHaveLength(2)
    expect(pending[1]!.targets.map(target => target.handle)).toEqual(['latest-a', 'latest-b'])
    controller.dispose()
    pending[1]!.resolve({ revision: 1, targets: [] })
    for (let i = 0; i < 5; i++) await Promise.resolve()
    expect(pending).toHaveLength(2)
  } finally { controller.dispose(); window.desktopAPI = original }
})

it.each([[0, 'p'], [2, 'p'], [0, 'other']] as const)('restores only the formatted occurrence at run %i on paragraph %s', async (selected, page) => {
  const iframe = document.createElement('iframe'); document.body.append(iframe)
  const original = window.desktopAPI, onTarget = vi.fn()
  const field = (runIndex: number, wrapped: boolean, textIndex: number, id = page): HtmlTargetReport => {
    const handle = 'same-' + runIndex
    const path = [{ tag: 'p', index: 0 }, ...(wrapped ? [{ tag: 'span', index: runIndex === 0 ? 0 : 1 }] : [])]
    const binding = { kind: 'dom' as const, path, baseline: '重复', textIndex }
    return { handle, kind: 'text', domPath: path.map(({ tag, index }) => ({ name: tag, index })),
      sectionOrder: null, rawText: '重复', attributeName: null, rect: { x: 0, y: 0, width: 10, height: 10 },
      scriptCreated: false, bindingStatus: 'bound',
      authoring: { authorKey: handle, record: { kind: 'text', binding, overrides: {},
        scope: { [wrapped ? 'dom:1:data-id' : 'dom:0:data-id']: id } } },
      geometry: { frame: { width: 100, height: 20, transform: [1, 0, 0, 1, 0, 0] },
        parentToInstance: [1, 0, 0, 1, 0, 0], boxInsets: { width: 0, height: 0 }, author: {},
        textBlock: { authorKey: 'same-0', binding, runIndex } } }
  }
  // First or last direct text node around <em>邻字</em> now lives in a span.
  // The other retains the paragraph path and always has textIndex 0.
  const targets = [field(0, selected === 0, 0), field(2, selected === 2, 0)]
  window.desktopAPI = { ...original, workspaceFiles: vi.fn(async () => ({
    revision: 1, targets: targets.map(({ handle }) => ({ handle, status: 'editable', locator: { revision: 1 } })),
  })) } as unknown as typeof window.desktopAPI
  vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation(() => {})
  const controller = new HtmlPreviewController(iframe, { leaseId: 'lease', loadId: 'load', documentId: 'doc', epoch: 'epoch',
    revision: 1, bindingVersion: 1, url: 'https://preview.invalid/' }, {
    onTarget, onReady: vi.fn(), onEditModeReady: vi.fn(), onPage: vi.fn(), onEditing: vi.fn(),
    onApplied: vi.fn(), onEditSettled: vi.fn(), onPatchMismatch: vi.fn(),
  })
  try {
    controller.setEditMode(true, field(selected, false, selected === 0 ? 0 : 1, 'p'))
    window.dispatchEvent(new MessageEvent('message', { source: iframe.contentWindow, data: {
      protocol: 1, leaseId: 'lease', loadId: 'load', seq: 1, scanId: 'new', event: 'edit-targets', targets,
    } }))
    await Promise.resolve()
    expect(onTarget.mock.calls.flatMap(([target]) => target ? [target.report.handle] : []))
      .toEqual(page === 'p' ? ['same-' + selected] : [])
  } finally { controller.dispose(); window.desktopAPI = original }
})

it('offers a live program writer before display fallback and refreshes a linked result without a stale label patch', async () => {
  const iframe = document.createElement('iframe'); document.body.append(iframe)
  const onTarget = vi.fn(), onPatchMismatch = vi.fn(), onApplied = vi.fn()
  vi.stubGlobal('desktopAPI', { workspaceFiles: async ({ type }: { type: string }) =>
    type === 'html-preview.edit' ? { status: 'applied', revision: 2, patch: { recompute: true } }
      : { revision: 1, targets: [{ handle: 'price', status: 'editable', locator: { revision: 1, liveText: 'display' } }] } })
  const controller = new HtmlPreviewController(iframe, { leaseId: 'lease', loadId: 'load', documentId: 'doc', epoch: 'epoch',
    revision: 1, bindingVersion: 1, url: 'https://preview.invalid/' }, {
    onTarget, onReady: vi.fn(), onEditModeReady: vi.fn(), onPage: vi.fn(), onEditing: vi.fn(),
    onApplied, onEditSettled: vi.fn(), onPatchMismatch, hasProgramWriter: () => true,
  })
  const post = vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation(() => {})
  try {
    controller.setEditMode(true)
    window.dispatchEvent(new MessageEvent('message', { source: iframe.contentWindow, data: {
      protocol: 1, leaseId: 'lease', loadId: 'load', seq: 1, event: 'targets', intent: 'select',
      targets: [{ handle: 'price', kind: 'text', domPath: [], sectionOrder: null, rawText: '10', attributeName: null,
        rect: { x: 0, y: 0, width: 100, height: 40 }, scriptCreated: true }],
    } }))
    await Promise.resolve()
    expect(onTarget.mock.lastCall?.[0]?.resolved.locator.liveText).toBe('program')
    await controller.editText('12')
    expect(onPatchMismatch).toHaveBeenCalledOnce()
    expect(onApplied).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'html-preview.patch' }), '*')
  } finally { controller.dispose() }
})

it.each(['applied', 'rejected', 'page-change'])('hands the child preview to its own CSS receipt (%s)', async action => {
  const iframe = document.createElement('iframe'); document.body.append(iframe)
  const post = vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation(() => {})
  const onApplied = vi.fn(), onEditing = vi.fn()
  const controller = new HtmlPreviewController(iframe, { leaseId: 'lease', loadId: 'load', documentId: 'doc', epoch: 'epoch',
    revision: 1, bindingVersion: 1, url: 'https://preview.invalid/' }, {
    onTarget: vi.fn(), onReady: vi.fn(), onEditModeReady: vi.fn(), onPage: vi.fn(), onEditing,
    onApplied, onEditSettled: vi.fn(), onPatchMismatch: vi.fn(),
  })
  const liveStyle = { frame: 'slide', expected: '', css: 'p{translate:12px}' }
  const target = { report: { scriptCreated: true, handle: 'caption', rawText: 'Text', live: {}, authoring: { authorKey: 'caption-key' } },
    resolved: { status: 'editable', locator: { revision: 1, liveText: 'source', authoring: { record: { scope: { 'html:frame': 'slide' } } } } } }
  let release!: () => void
  const receipt = new Promise<void>(resolve => { release = resolve })
  vi.stubGlobal('desktopAPI', { workspaceFiles: async () => {
    await receipt
    return action === 'rejected' ? { status: 'rejected', reason: 'conflict' } :
      { status: 'applied', revision: 2, patch: { handle: 'caption', kind: 'text', value: 'Text', liveStyle } }
  } })
  try {
    const operation = controller.editGeometry({ translateX: 12 }, target as unknown as Parameters<typeof controller.editGeometry>[1])
    if (action === 'applied') controller.updateCommitted({
      documentId: 'doc', epoch: 'epoch', revision: 2, undoHead: { operationId: onEditing.mock.calls[0]![0] },
      binding: { kind: 'file', bindingVersion: 1 }, model: { kind: 'text', source: '' },
    } as unknown as Parameters<typeof controller.updateCommitted>[0])
    const resets = () => post.mock.calls.filter(([message]) => message.type === 'html-preview.authoring-preview' && message.geometry === null)
    expect(resets()).toHaveLength(0)
    if (action === 'page-change') controller.clearSelection()
    release(); await operation
    expect(resets()).toHaveLength(action === 'applied' ? 0 : 1)
    const patch = post.mock.calls.find(([message]) => message.type === 'html-preview.patch')?.[0]
    expect(patch?.previewKey).toBe(action === 'applied' ? 'caption-key' : undefined)
    if (action !== 'rejected') expect(onApplied.mock.calls[0]![1]).not.toHaveProperty('previewKey')
  } finally { controller.dispose() }
})

it.each(['resize', 'other', 'clear', 'different-source'])('retains an edit across a passive measurement only at the same address (%s)', async action => {
  const iframe = document.createElement('iframe'); document.body.append(iframe)
  const onTarget = vi.fn()
  let release!: () => void, start = 0, seq = 0
  const writing = new Promise<void>(resolve => { release = resolve })
  vi.stubGlobal('desktopAPI', { workspaceFiles: async ({ type, targets, revision }: {
    type: string; targets: HtmlTargetReport[]; revision: number
  }) => {
    if (type === 'html-preview.edit') {
      await writing
      return { status: 'applied', revision: 2, patch: { kind: 'text', value: '' } }
    }
    return { revision, targets: targets.map(({ handle }) => ({ handle, status: 'editable',
      locator: { revision, elementSpan: { start, end: start + 10 } } })) }
  } })
  vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation(() => {})
  const controller = new HtmlPreviewController(iframe, { leaseId: 'lease', loadId: 'load', documentId: 'doc', epoch: 'epoch',
    revision: 1, bindingVersion: 1, url: 'https://preview.invalid/' }, {
    onTarget, onReady: vi.fn(), onEditModeReady: vi.fn(), onPage: vi.fn(), onEditing: vi.fn(),
    onApplied: vi.fn(), onEditSettled: vi.fn(), onPatchMismatch: vi.fn(),
  })
  const hit = async (handle: string, intent: 'select' | 'observe', x: number) => {
    window.dispatchEvent(new MessageEvent('message', { source: iframe.contentWindow, data: {
      protocol: 1, leaseId: 'lease', loadId: 'load', seq: ++seq, event: 'targets', intent,
      targets: [{ handle, kind: 'text', domPath: [], sectionOrder: null, rawText: 'A', attributeName: null,
        rect: { x, y: 0, width: 100, height: 40 }, scriptCreated: false }],
    } }))
    await Promise.resolve()
    expect(onTarget.mock.lastCall?.[0]?.report).toMatchObject({ handle, rect: { x } })
  }
  try {
    controller.setEditMode(true)
    await hit('first', 'select', 0)
    const cut = controller.editText('')
    if (action === 'different-source') start = 20
    if (action === 'clear') controller.clearSelection()
    else if (action === 'other') await hit('second', 'select', 100)
    else await hit('first', 'observe', 50)
    onTarget.mockClear()
    release()
    expect(await cut).toMatchObject({ status: 'applied' })
    if (action === 'resize') {
      expect(onTarget.mock.lastCall?.[0]).toMatchObject({ report: { handle: 'first', rawText: '', rect: { x: 50 } },
        resolved: { status: 'editable', locator: { revision: 2 } } })
    } else if (action === 'other') {
      expect(onTarget.mock.lastCall?.[0]).toMatchObject({ report: { handle: 'second', rawText: 'A' },
        resolved: { status: 'editable', locator: { revision: 2 } } })
    } else expect(onTarget).not.toHaveBeenCalled()
  } finally { controller.dispose() }
})

it.each(['observe', 'select', 'late-error', 'early-click'] as const)('keeps the intended field when %s crosses a cut receipt', async intent => {
  const iframe = document.createElement('iframe'); document.body.append(iframe)
  const onTarget = vi.fn(), writes: string[] = [], staleLookups: string[] = []
  let release!: () => void, finish!: () => void, seq = 0
  const receipt = new Promise<void>(resolve => { release = resolve })
  const lookup = new Promise<void>(resolve => { finish = resolve })
  vi.stubGlobal('desktopAPI', { workspaceFiles: async (request: {
    type: string; targets: HtmlTargetReport[]; target: string; revision: number; change: { value: string }
  }) => {
    if (request.type === 'html-preview.edit') {
      writes.push(request.target)
      await receipt
      return { status: 'applied', revision: writes.length + 1, patch: { kind: 'text', value: request.change.value } }
    }
    const { revision, targets: [field] } = request
    if (intent === 'select' && field.handle === 'second' && revision === 1) await lookup
    if (intent === 'late-error' && field.handle === 'first' && revision === 1 && writes.length) {
      await lookup
      throw new Error('HTML preview source changed')
    }
    const stale = field.handle === 'first' && field.rawText === 'A' && revision === 2
    if (stale) staleLookups.push(field.handle)
    return { revision, targets: [{ handle: field.handle, status: stale ? 'not-editable' : 'editable', locator: { revision } }] }
  } })
  vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation(() => {})
  const controller = new HtmlPreviewController(iframe, { leaseId: 'lease', loadId: 'load', documentId: 'doc', epoch: 'epoch',
    revision: 1, bindingVersion: 1, url: 'https://preview.invalid/' }, {
    onTarget, onReady: vi.fn(), onEditModeReady: vi.fn(), onPage: vi.fn(), onEditing: vi.fn(),
    onApplied() {
      if (intent === 'observe' && writes.length === 1) {
        hit('first', 'observe')
        hit('first', 'scan')
      }
    }, onEditSettled: vi.fn(), onPatchMismatch: vi.fn(),
  })
  const hit = (handle: string, kind: 'select' | 'observe' | 'scan') => window.dispatchEvent(new MessageEvent('message', {
    source: iframe.contentWindow, data: { protocol: 1, leaseId: 'lease', loadId: 'load', seq: ++seq,
      ...(kind === 'select' ? {} : { revision: 1 }),
      ...(kind === 'scan' ? { event: 'edit-targets', scanId: 'old' } : { event: 'targets', intent: kind }),
      targets: [{ handle, kind: 'text', domPath: [], sectionOrder: null, rawText: 'A', attributeName: null,
        rect: { x: 0, y: 0, width: 100, height: 40 }, scriptCreated: false }] },
  }))
  try {
    controller.setEditMode(true)
    hit('first', 'select')
    await Promise.resolve()
    const cut = controller.editText('')
    if (intent === 'late-error') hit('first', 'observe')
    if (intent === 'select' || intent === 'early-click') hit('second', 'select')
    if (intent === 'early-click') await vi.waitFor(() => expect(onTarget.mock.lastCall?.[0]?.report.handle).toBe('second'))
    release()
    await cut
    // Previously sent reports may still arrive after the selection has renewed.
    if (intent === 'observe') {
      hit('first', 'observe')
      hit('first', 'scan')
    }
    finish()
    // The next key event runs after all pending IPC continuations.
    await new Promise<void>(resolve => setTimeout(resolve, 0))
    expect(staleLookups).toEqual([])
    const intended = intent === 'select' || intent === 'early-click' ? 'second' : 'first'
    expect(onTarget.mock.lastCall?.[0]).toMatchObject({ report: { handle: intended, rawText: intended === 'first' ? '' : 'A' },
      resolved: { status: 'editable', locator: { revision: 2 } } })
    expect(await controller.editText('paste')).toMatchObject({ status: 'applied' })
    expect(writes).toEqual(['first', intended])
  } finally { controller.dispose() }
})

it('retains the current pointer range and word intent while its source target is resolving', async () => {
  const iframe = document.createElement('iframe'); document.body.append(iframe)
  const original = window.desktopAPI, onTarget = vi.fn(), pending: Array<(value: unknown) => void> = []
  window.desktopAPI = { ...original, workspaceFiles: vi.fn(() => new Promise(resolve => pending.push(resolve))) } as typeof window.desktopAPI
  vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation(() => {})
  const controller = new HtmlPreviewController(iframe, { leaseId: 'lease', loadId: 'load', documentId: 'doc', epoch: 'epoch',
    revision: 1, bindingVersion: 1, url: 'https://preview.invalid/' }, {
    onTarget, onReady: vi.fn(), onEditModeReady: vi.fn(), onPage: vi.fn(), onEditing: vi.fn(),
    onApplied: vi.fn(), onEditSettled: vi.fn(), onPatchMismatch: vi.fn(),
  })
  let seq = 0
  const message = (body: object) => window.dispatchEvent(new MessageEvent('message', { source: iframe.contentWindow,
    data: { protocol: 1, leaseId: 'lease', loadId: 'load', seq: ++seq, ...body } }))
  const target = (handle: string, intent: 'select' | 'edit' = 'select') => message({ event: 'targets', intent, targets: [{ handle, kind: 'text', domPath: [], sectionOrder: null,
    rawText: 'Editable heading', attributeName: null, rect: { x: 0, y: 0, width: 100, height: 40 }, scriptCreated: false,
    selection: { anchor: 5, focus: 5, word: intent === 'edit' } }] })
  try {
    controller.setEditMode(true)
    target('old'); message({ event: 'selection', handle: 'old', anchor: 1, focus: 6 })
    target('current'); target('current', 'edit')
    expect(pending).toHaveLength(2)
    message({ event: 'selection', handle: 'current', anchor: 5, focus: 5, word: true })
    message({ event: 'selection', handle: 'old', anchor: 0, focus: 2 })
    pending[1]!({ revision: 1, targets: [{ handle: 'current', status: 'not-editable', reason: 'source-mismatch' }] })
    await Promise.resolve()
    // Selection is a successful action even when only an AI quote is available.
    expect(onTarget).toHaveBeenLastCalledWith(expect.objectContaining({ intent: 'edit', resolved: expect.objectContaining({ status: 'not-editable' }),
      report: expect.objectContaining({ handle: 'current', selection: { anchor: 5, focus: 5, word: true } }) }), undefined, undefined)
    const count = onTarget.mock.calls.length
    pending[0]!({ revision: 1, targets: [{ handle: 'old', status: 'not-editable', reason: 'source-mismatch' }] })
    await Promise.resolve(); expect(onTarget).toHaveBeenCalledTimes(count)
  } finally { controller.dispose(); window.desktopAPI = original }
})

it('uses source addresses for static targets and retains author identity without inventing a dynamic source span', () => {
  const source = '<main><script>keep()</script><p id="a">Text</p><img src="x.png"></main>'
  const structure = inspectHtmlSource(source), nodes = flattenHtmlSourceNodes(structure.roots)
  const paragraph = nodes.find(node => node.attributes.id === 'a')!, text = paragraph.children[0]!
  const path = htmlNodePath(structure.roots, text.key)!
  expect(path.at(-1)).toEqual({ name: 'p', index: 1 })
  expect(htmlTargetNode({ revision: 1, source: text.address }, nodes, 1)?.key).toBe(text.key)
  expect(htmlTargetNode({ revision: 0, source: text.address }, nodes, 1)).toBeUndefined()
  const target = htmlTargetFromPreview({ report: { handle: 'live', kind: 'text', domPath: path, sectionOrder: null,
    rawText: 'Text', attributeName: null, rect: { x: 0, y: 0, width: 10, height: 10 }, scriptCreated: true,
    authoring: { authorKey: 'author', record: { kind: 'text', binding: { kind: 'dom', path: [], baseline: 'Text' }, overrides: {} } } },
    resolved: { handle: 'live', status: 'not-editable', reason: 'script-created' } }, 1)
  expect(target).toEqual({ revision: 1, authorKey: 'author' })
})

it('highlights a unique source button for generated captions without granting a text span', () => {
  const east = '<button class="pin" data-gate="east"></button>'
  const source = east + '<button class="pin" data-gate="west"></button>'
  const nodes = flattenHtmlSourceNodes(inspectHtmlSource(source).roots)
  const path = [{ tag: 'button', index: 1, attributes: { class: 'pin active', 'data-gate': 'east' } }, { tag: 'strong', index: 0 }]
  const target = htmlTargetFromPreview({ report: { handle: 'live', kind: 'text', domPath: [], sectionOrder: null,
    rawText: 'East', attributeName: null, rect: { x: 0, y: 0, width: 10, height: 10 }, scriptCreated: true,
    authoring: { authorKey: 'caption', record: { kind: 'text', binding: { kind: 'dom', path, baseline: 'East' }, overrides: {} } } },
    resolved: { handle: 'live', status: 'not-editable', reason: 'script-created' } }, 1)
  expect(target.source).toBeUndefined()
  expect(htmlTargetNode(target, nodes, 1)?.attributes['data-gate']).toBe('east')
  expect(htmlTargetNode(target, flattenHtmlSourceNodes(inspectHtmlSource(source + east).roots), 1)).toBeUndefined()
})

it('extracts one software payload without treating an invalid empty payload as an absent wrapper', () => {
  const source = '<p>Keep</p><script id="cw-html-authoring-records" type="application/json">{"version":1,"records":{},"sources":{"child":{"html":"<p>Child</p>","base":"https://example.test/"}}}</script>'
  expect(extractHtmlAuthoringRecords(source)).toEqual({ source: '<p>Keep</p>', authoringRecords: {},
    frameSources: { child: { html: '<p>Child</p>', base: 'https://example.test/' } } })
  expect(() => readHtmlAuthoringRecords('<script id="cw-html-authoring-records">{}</script>')).toThrow('作者数据区格式不完整')
})


it('refreshes only the recognized software bootstrap body and continues into an authored srcdoc', () => {
  const child = '<script id="cw-html-frame-bootstrap">oldChild()</script><p>Child</p>'
  const encoded = child.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
  const authored = '<script>const marker="cw-html-frame-bootstrap"; keep()</script>'
  const source = `<!doctype html><html><head><script id='cw-html-frame-bootstrap' data-own="preserve">oldRoot()</script>${authored}</head><body><iframe srcdoc="${encoded}"></iframe></body></html>`
  const result = decorateHtmlFrameAuthoring(source, 'newGuard()')
  expect(result).toContain(`<script id='cw-html-frame-bootstrap' data-own="preserve">newGuard()</script>${authored}`)
  const attribute = scanHtmlSource(result).tokens.find(token => token.kind === 'start-tag' && token.name === 'iframe')!.attributes!.find(attribute => attribute.name === 'srcdoc')!
  const nested = attribute.decodedValue ?? decodeHtmlEntities(result.slice(attribute.valueSpan!.start, attribute.valueSpan!.end))
  expect(nested).toBe('<script id="cw-html-frame-bootstrap">newGuard()</script><p>Child</p>')
  expect(indexHtmlElements(result).elements.filter(element => element.name === 'script' && element.id === 'cw-html-frame-bootstrap')).toHaveLength(1)
  expect(decorateHtmlFrameAuthoring(result, 'newGuard()')).toBe(result)
})


it('reinstalls the parser input owner on a real bootstrap while retaining the current edit controls', () => {
  let editing: (() => boolean) | undefined
  const release = vi.fn()
  const input = vi.fn((_document, options) => { editing = options.editing; return release }) as unknown as typeof installAuthoringInputArbitration
  const first = installHtmlFrameAuthoring(createDomAuthoring, document, input)
  first.setEditMode(true)
  const second = installHtmlFrameAuthoring(createDomAuthoring, document, input, true)
  try {
    expect(second).not.toBe(first)
    expect(release).toHaveBeenCalledTimes(1)
    expect(input).toHaveBeenCalledTimes(2)
    expect(editing?.()).toBe(true)
    expect(installHtmlFrameAuthoring(createDomAuthoring, document, input)).toBe(second)
    expect(input).toHaveBeenCalledTimes(2)
  } finally { second.dispose() }
})


it('shares each caller-owned source analysis without retaining prior revisions or re-reading a software payload', () => {
  const source = '<p>Keep</p><script id="cw-html-authoring-records">{"version":1,"records":{}}</script>'
  const scan = vi.fn(() => scanHtmlSource(source).tokens)
  const authoring = analyzeHtmlAuthoringRecords(source, scan)
  expect(authoring.authoringRecords).toBe(authoring.authoringRecords)
  expect(authoring.frameSources).toBe(authoring.frameSources)
  expect(authoring.source).toBe('<p>Keep</p>')
  expect(scan).toHaveBeenCalledTimes(1)
  const analysis = new HtmlSourceAnalysis(source)
  expect(analysis.scan).toBe(analysis.scan)
  expect(analysis.authoring).toBe(analysis.authoring)
  expect(analysis.structure).toBe(analysis.structure)
  expect(analysis.nodes).toBe(analysis.nodes)
  expect(new HtmlSourceAnalysis('<p>Next</p>').authoring.source).toBe('<p>Next</p>')
})


it('measures only current intersections after scrolling and leaves formerly confirmed markers outside the geometry batch', () => {
  document.body.innerHTML = '<p id="first">First</p><p id="second">Second</p>'
  let intersect: (entries: Array<{ target: Element; isIntersecting: boolean }>) => void = () => {}
  const watched = new Set<Element>()
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: typeof intersect) { intersect = callback }
    observe(element: Element) { watched.add(element) }
    unobserve(element: Element) { watched.delete(element) }
    disconnect() { watched.clear() }
  })
  const frames = new Map<number, FrameRequestCallback>(); let next = 0
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { frames.set(++next, callback); return next })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => { frames.delete(id) })
  const drain = () => { const callbacks = [...frames.values()]; frames.clear(); for (const callback of callbacks) callback(0) }
  const measured: string[] = []
  const rangeBox = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect')
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: function (this: Range) {
    measured.push(this.startContainer.parentElement?.id ?? '')
    return { x: 10, y: 10, width: 40, height: 20, left: 10, top: 10, right: 50, bottom: 30, toJSON: () => ({}) }
  } })
  const sent = vi.spyOn(window, 'postMessage').mockImplementation(() => {})
  const release = mountHtmlPreviewAgent(document)
  const command = (data: object) => window.dispatchEvent(new MessageEvent('message', { source: window, data }))
  try {
    command({ type: 'html-preview.init', leaseId: 'lease', loadId: 'load' })
    command({ type: 'html-preview.edit-mode', loadId: 'load', enabled: true, requestId: 'mode' })
    const first = document.querySelector('#first')!, second = document.querySelector('#second')!
    expect(watched.has(first)).toBe(true); expect(watched.has(second)).toBe(true)
    measured.length = 0
    intersect([{ target: first, isIntersecting: true }, { target: second, isIntersecting: false }]); drain()
    expect(measured).toContain('first'); expect(measured).not.toContain('second')
    const report = sent.mock.calls.map(call => call[0]).reverse().find(value => value.event === 'edit-targets')
    command({ type: 'html-preview.confirm-targets', loadId: 'load', scanId: report.scanId, handles: report.targets.map((target: { handle: string }) => target.handle) })
    measured.length = 0
    intersect([{ target: first, isIntersecting: false }, { target: second, isIntersecting: true }]); drain()
    expect(measured).not.toContain('first'); expect(measured).toContain('second')
    sent.mockClear()
    command({ type: 'html-preview.edit-mode', loadId: 'load', enabled: true, requestId: 'local', locateOnly: true })
    expect(sent.mock.calls.some(([message]) => message.event === 'edit-targets')).toBe(false)
    const marks = document.querySelector('[data-html-preview-edit-markers]')?.shadowRoot?.querySelectorAll('div')
    expect(marks).toHaveLength(1)
    expect(marks?.[0]?.style.borderStyle).toBe('dashed')
  } finally {
    release()
    ;(window as Window & { __cwHtmlFrameAuthoring?: { dispose(): void } }).__cwHtmlFrameAuthoring?.dispose()
    if (rangeBox) Object.defineProperty(Range.prototype, 'getBoundingClientRect', rangeBox)
    else Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect')
  }
})


it('delegates an older root frame guard to the current preview owner after a real remount', () => {
  document.body.innerHTML = '<p>Current text</p>'
  onTestFinished(htmlPaintFixture(document.querySelector('p')!))
  vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1)
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
  const rangeBox = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect')
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => ({
    x: 10, y: 10, width: 40, height: 20, left: 10, top: 10, right: 50, bottom: 30, toJSON: () => ({}),
  }) })
  const caret = Object.getOwnPropertyDescriptor(document, 'caretRangeFromPoint')
  Object.defineProperty(document, 'caretRangeFromPoint', { configurable: true, value: () => {
    const range = document.createRange(); const text = document.querySelector('p')!.firstChild!; range.setStart(text, 0); range.setEnd(text, text.textContent!.length); return range
  } })
  const posted = vi.spyOn(window, 'postMessage').mockImplementation(() => {})
  const command = (data: object) => window.dispatchEvent(new MessageEvent('message', { source: window, data }))
  const enable = (loadId: string) => {
    command({ type: 'html-preview.init', leaseId: 'lease', loadId })
    command({ type: 'html-preview.edit-mode', loadId, enabled: true, requestId: 'mode' })
  }
  const parserBridge = installHtmlFrameAuthoring(createDomAuthoring, document)
  let release = mountHtmlPreviewAgent(document)
  try {
    enable('old')
    release()
    expect((window as Window & { __cwHtmlFrameAuthoring?: unknown }).__cwHtmlFrameAuthoring).toBe(parserBridge)
    release = mountHtmlPreviewAgent(document)
    enable('current')
    posted.mockClear()
    document.querySelector('p')!.dispatchEvent(new MouseEvent('click', { button: 0, clientX: 12, clientY: 12, bubbles: true, cancelable: true }))
    expect(posted.mock.calls.map(call => call[0]).filter(value => value.event === 'targets')).toMatchObject([
      { loadId: 'current', targets: [{ rawText: 'Current text' }] },
    ])
  } finally {
    release()
    ;(window as Window & { __cwHtmlFrameAuthoring?: { dispose(): void } }).__cwHtmlFrameAuthoring?.dispose()
    if (rangeBox) Object.defineProperty(Range.prototype, 'getBoundingClientRect', rangeBox); else Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect')
    if (caret) Object.defineProperty(document, 'caretRangeFromPoint', caret); else Reflect.deleteProperty(document, 'caretRangeFromPoint')
  }
})


it('keeps caret intent only for the exact current text leaf and counts UTF-16 units', () => {
  document.body.innerHTML = '<p>A😀B</p><p>A😀B</p>'
  const [text, other] = [...document.querySelectorAll('p')].map(element => element.firstChild!)
  const descriptor = Object.getOwnPropertyDescriptor(document, 'caretPositionFromPoint')
  Object.defineProperty(document, 'caretPositionFromPoint', { configurable: true, value: () => ({ offsetNode: text, offset: 3 }) })
  try {
    const offset = new Function(`return (${authoringCaretOffset.toString()})`)() as typeof authoringCaretOffset
    expect(offset(document, text, 1, 1)).toBe(3)
    expect(offset(document, other, 1, 1)).toBeUndefined()
    expect(offset(document, text!.parentElement!, 1, 1)).toBeUndefined()
  } finally {
    if (descriptor) Object.defineProperty(document, 'caretPositionFromPoint', descriptor); else Reflect.deleteProperty(document, 'caretPositionFromPoint')
  }
})


it('retires registered child realms while hidden even when their own old document tree stays connected', async () => {
  document.body.innerHTML = '<iframe></iframe>'
  const frame = document.querySelector('iframe')!, child = frame.contentDocument!
  child.open(); child.write('<p>Child</p><iframe></iframe>'); child.close()
  const nested = child.querySelector('iframe')!.contentDocument!
  nested.open(); nested.write('<p>Nested</p>'); nested.close()
  const childElement = child.querySelector('p')!, nestedElement = nested.querySelector('p')!
  const childText = childElement.firstChild!, nestedText = nestedElement.firstChild!
  // jsdom clears removed frame trees eagerly; preserve the old document's
  // connected-node signal so this checks realm ownership, not only DOM removal.
  Object.defineProperty(childText, 'isConnected', { configurable: true, value: true })
  Object.defineProperty(nestedText, 'isConnected', { configurable: true, value: true })
  const watched = new Set<Element>()
  vi.stubGlobal('IntersectionObserver', class {
    observe(element: Element) { watched.add(element) }
    unobserve(element: Element) { watched.delete(element) }
    disconnect() { watched.clear() }
  })
  vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1)
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
  vi.spyOn(window, 'postMessage').mockImplementation(() => {})
  const release = mountHtmlPreviewAgent(document)
  const command = (data: object) => window.dispatchEvent(new MessageEvent('message', { source: window, data }))
  try {
    command({ type: 'html-preview.init', leaseId: 'lease', loadId: 'load' })
    command({ type: 'html-preview.edit-mode', loadId: 'load', enabled: true, requestId: 'mode' })
    expect(watched.has(childElement)).toBe(true)
    expect(watched.has(nestedElement)).toBe(true)
    command({ type: 'html-preview.visibility', loadId: 'load', active: false })
    frame.remove()
    expect(childText.isConnected).toBe(true)
    expect(nestedText.isConnected).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(watched.has(childElement)).toBe(false)
    expect(watched.has(nestedElement)).toBe(false)
  } finally {
    release()
    ;(window as Window & { __cwHtmlFrameAuthoring?: { dispose(): void } }).__cwHtmlFrameAuthoring?.dispose()
  }
})

it('upgrades an old saved nested observer without changing the authored DOM or running its handlers', () => {
  document.body.innerHTML = '<p>Keep program state</p>'
  const element = document.querySelector('p')!, business = vi.fn(); element.onclick = business
  const old = { documents: () => [document], dispose: vi.fn(), setActive: undefined, targets: undefined }
  Reflect.set(window, '__cwHtmlAuthoringConsumer', old)
  vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1)
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
  const release = mountHtmlPreviewAgent(document)
  try {
    const current = (window as Window & { __cwHtmlAuthoringConsumer?: { targets?: unknown; setActive?: unknown } }).__cwHtmlAuthoringConsumer
    expect(old.dispose).toHaveBeenCalledOnce()
    expect(current?.targets).toBeTypeOf('function'); expect(current?.setActive).toBeTypeOf('function')
    expect(document.querySelector('p')).toBe(element)
    expect(element.textContent).toBe('Keep program state')
    expect(business).not.toHaveBeenCalled()
    element.click()
    expect(business).toHaveBeenCalledOnce()
  } finally {
    release()
    ;(window as Window & { __cwHtmlFrameAuthoring?: { dispose(): void } }).__cwHtmlFrameAuthoring?.dispose()
  }
})


it('releases only the preview agent-owned fallback frame bridge on teardown', () => {
  document.body.innerHTML = '<p>Keep</p>'
  vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1)
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
  const own = mountHtmlPreviewAgent(document)
  const bridgeWindow = window as Window & { __cwHtmlFrameAuthoring?: unknown }
  expect(bridgeWindow.__cwHtmlFrameAuthoring).toBeDefined()
  own()
  expect(bridgeWindow.__cwHtmlFrameAuthoring).toBeUndefined()
  const parserBridge = installHtmlFrameAuthoring(createDomAuthoring, document)
  const inherited = mountHtmlPreviewAgent(document)
  inherited()
  expect(bridgeWindow.__cwHtmlFrameAuthoring).toBe(parserBridge)
  parserBridge.dispose()
})


it('maps an author key only when the static source is unique, keeping explicit source spans usable', () => {
  const structure = inspectHtmlSource('<p data-cw-author-key="same">First</p><p data-cw-author-key="same">Second</p>')
  const nodes = flattenHtmlSourceNodes(structure.roots), text = nodes.find(node => node.value === 'Second')!
  expect(htmlTargetNode({ revision: 1, authorKey: 'same' }, nodes, 1)).toBeUndefined()
  expect(htmlTargetNode({ revision: 1, authorKey: 'same', source: text.address }, nodes, 1)).toBe(text)
  const unique = flattenHtmlSourceNodes(inspectHtmlSource('<p data-cw-author-key="unique">Only</p>').roots)
  expect(htmlTargetNode({ revision: 1, authorKey: 'unique' }, unique, 1)?.name).toBe('p')
})

it('rebinds a changed child document root before observing later child mutations', async () => {
  document.body.innerHTML = '<iframe></iframe>'
  const frame = document.querySelector('iframe')!, child = frame.contentDocument!
  child.open(); child.write('<p>Old</p>'); child.close()
  const watched = new Set<Element>()
  vi.stubGlobal('IntersectionObserver', class {
    observe(element: Element) { watched.add(element) }
    unobserve(element: Element) { watched.delete(element) }
    disconnect() { watched.clear() }
  })
  const frames = new Map<number, FrameRequestCallback>(); let next = 0
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { frames.set(++next, callback); return next })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => { frames.delete(id) })
  const drain = () => { const callbacks = [...frames.values()]; frames.clear(); for (const callback of callbacks) callback(0) }
  vi.spyOn(window, 'postMessage').mockImplementation(() => {})
  const release = mountHtmlPreviewAgent(document)
  const command = (data: object) => window.dispatchEvent(new MessageEvent('message', { source: window, data }))
  try {
    command({ type: 'html-preview.init', leaseId: 'lease', loadId: 'load' })
    command({ type: 'html-preview.edit-mode', loadId: 'load', enabled: true, requestId: 'mode' })
    const root = child.createElement('html'); root.innerHTML = '<head></head><body><p>Current</p></body>'
    child.replaceChild(root, child.documentElement)
    frame.dispatchEvent(new Event('load'))
    drain()
    const later = child.createElement('p'); later.textContent = 'Later'; child.body.append(later)
    await new Promise(resolve => setTimeout(resolve, 0)); drain()
    expect(watched.has(later)).toBe(true)
  } finally {
    release()
    ;(window as Window & { __cwHtmlFrameAuthoring?: { dispose(): void } }).__cwHtmlFrameAuthoring?.dispose()
  }
})
