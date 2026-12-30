import { describe, expect, it, vi } from 'vitest'
import { captureRegionFrame } from '../../src/renderer/workbench/regions/captureRegionFrame'
import { maskBounds, maskSamples, selectionBounds, type Mask } from '../../src/renderer/workbench/regions/regionGeometry'
import { checkHtmlRegionTargets, freezeRegionTargets, prepareRegionTargets, resolveRegionTargets } from '../../src/renderer/workbench/regions/regionTargets'
import { HtmlPreviewController } from '../../src/renderer/documentFiles/html/htmlPreviewController'
import { registerHtmlInspection } from '../../src/renderer/documentFiles/html/htmlRegionTargets'
import { HtmlSourceAnalysis } from '../../src/shared/html/htmlSourceAnalysis'
import { mountHtmlPreviewAgent } from '../../src/shared/html/preview/htmlPreviewAgent'
import { visualRegionSchema } from '../../src/shared/workbench/visualRegion'

describe('visual citations', () => {
  it('keeps the original HTML hit but never borrows one from the next carousel slide', async () => {
    const root = document.createElement('div')
    root.innerHTML = '<div class="html-preview-pane__body"><iframe title="HTML 预览"></iframe></div>'
    document.body.append(root)
    const frame = root.querySelector('iframe')!, child = frame.contentWindow!, doc = frame.contentDocument!
    const viewport = { x: 0, y: 0, width: 400, height: 260 }
    Object.defineProperties(frame, { clientWidth: { value: 400 }, clientHeight: { value: 260 },
      offsetWidth: { value: 400 }, offsetHeight: { value: 260 } })
    frame.parentElement!.getBoundingClientRect = frame.getBoundingClientRect = () => new DOMRect(0, 0, 400, 260)
    const source = '<input hidden type="checkbox"><select hidden><option>A</option><option>B</option></select>' +
      '<button>第一张</button><button hidden>第二张</button>'
    doc.head.innerHTML = '<style>html[data-slide="1"] button:first-of-type{display:block}html[data-slide="1"] button:nth-of-type(2){display:none}</style>'
    doc.body.innerHTML = source
    const [first, second] = doc.querySelectorAll('button')
    for (const button of [first, second]) button.getBoundingClientRect = () => new DOMRect(0, 0, 200, 100)
    doc.elementFromPoint = () => [first, second].find(button => child.getComputedStyle(button).display !== 'none') ?? null
    const parentPost = vi.spyOn(child.parent, 'postMessage').mockImplementation(data => {
      window.dispatchEvent(new MessageEvent('message', { source: child, data }))
    })
    const childPost = vi.spyOn(child, 'postMessage').mockImplementation(data => {
      child.dispatchEvent(new MessageEvent('message', { source: child.parent, data }))
    })
    // jsdom only accepts the iframe's own AbortSignal for its input listeners.
    vi.stubGlobal('AbortController', Reflect.get(child, 'AbortController'))
    const dispose = mountHtmlPreviewAgent(doc)
    vi.unstubAllGlobals()
    const lease = { leaseId: 'lease', loadId: 'load', documentId: 'doc', epoch: 'a', revision: 1, bindingVersion: 1, url: 'about:blank' }
    const broker = new HtmlPreviewController(frame, lease, { onTarget: vi.fn(), onReady: vi.fn(), onEditModeReady: vi.fn(),
      onPage: vi.fn(), onEditing: vi.fn(), onApplied: vi.fn(), onEditSettled: vi.fn(), onPatchMismatch: vi.fn() })
    const clear = registerHtmlInspection(frame, { broker, analysis: new HtmlSourceAnalysis(source) })
    try {
      broker.init()
      const anchors = freezeRegionTargets(root, viewport)
      await prepareRegionTargets(anchors)
      const read = async () => (await resolveRegionTargets(anchors, viewport,
        { crop: { x: 25, y: 25, width: 1, height: 1 }, rgba: new Uint8ClampedArray([0, 0, 0, 255]) })).candidates
      const [hit] = await read()
      expect(source.slice(hit.from, hit.to)).toBe('<button>第一张</button>')
      expect((await read())[0]).toEqual(hit)
      first.hidden = true
      second.hidden = false
      expect(await read()).toMatchObject([{ kind: 'html', id: 'viewport', cropPermille: { x: 62, y: 96 } }])
      await prepareRegionTargets(anchors)
      const [next] = await read()
      expect(source.slice(next.from, next.to)).toBe('<button hidden>第二张</button>')
      doc.documentElement.dataset.slide = '1'
      expect(doc.elementFromPoint(25, 25)).toBe(first)
      expect(await read()).toMatchObject([{ kind: 'html', id: 'viewport' }])
      await prepareRegionTargets(anchors)
      expect((await read())[0]).toEqual(hit)
      doc.head.querySelector('style')!.textContent = 'button:first-of-type{display:none}'
      expect(doc.elementFromPoint(25, 25)).toBe(second)
      expect(await read()).toMatchObject([{ kind: 'html', id: 'viewport' }])
      await prepareRegionTargets(anchors)
      expect((await read())[0]).toEqual(next)
      doc.head.querySelector('style')!.media = 'print'
      expect(await read()).toMatchObject([{ kind: 'html', id: 'viewport' }])

      // A carousel can move by changing a property alone, without an attribute mutation or input event.
      const slide = doc.querySelector('input')!
      first.hidden = false
      const hidden = 'input:checked ~ button:first-of-type, input:not(:checked) ~ button:last-of-type'
      doc.head.innerHTML = '<style>' + hidden + '{display:none}</style>'
      doc.elementFromPoint = () => [first, second].find(button => !button.matches(hidden)) ?? null
      await Promise.resolve()
      await prepareRegionTargets(anchors)
      expect((await read())[0]).toEqual(hit)
      slide.checked = true
      expect(doc.elementFromPoint(25, 25)).toBe(second)
      expect(await read()).toMatchObject([{ kind: 'html', id: 'viewport' }])
      await prepareRegionTargets(anchors)
      expect((await read())[0]).toEqual(next)
      slide.checked = false
      expect(await read()).toMatchObject([{ kind: 'html', id: 'viewport' }])

      // The captured frame can differ from both preparation and the later
      // brush stroke. Returning to the original view must not rearm a photo.
      await prepareRegionTargets(anchors)
      slide.checked = true
      await checkHtmlRegionTargets(anchors)
      expect(doc.elementFromPoint(25, 25)).toBe(second)
      slide.checked = false
      await checkHtmlRegionTargets(anchors)
      expect(await read()).toMatchObject([{ kind: 'html', id: 'viewport' }])

      const menu = doc.querySelector('select')!
      const hiddenByOption = 'select:has(option:last-child:checked) ~ button:first-of-type, select:has(option:first-child:checked) ~ button:last-of-type'
      doc.head.innerHTML = '<style>' + hiddenByOption + '{display:none}</style>'
      doc.elementFromPoint = () => [first, second].find(button => !button.matches(hiddenByOption)) ?? null
      await Promise.resolve()
      await prepareRegionTargets(anchors)
      await checkHtmlRegionTargets(anchors)
      await checkHtmlRegionTargets(anchors)
      expect((await read())[0]).toEqual(hit)
      menu.selectedIndex = 1
      expect(doc.elementFromPoint(25, 25)).toBe(second)
      expect(await read()).toMatchObject([{ kind: 'html', id: 'viewport' }])
      await prepareRegionTargets(anchors)
      expect((await read())[0]).toEqual(next)

      // Async answer restoration can change :valid without dispatching input.
      slide.type = 'text'
      slide.required = true
      slide.value = ''
      const hiddenByValidity = 'input:valid ~ button:first-of-type, input:invalid ~ button:last-of-type'
      doc.head.innerHTML = '<style>' + hiddenByValidity + '{display:none}</style>'
      doc.elementFromPoint = () => [first, second].find(button => !button.matches(hiddenByValidity)) ?? null
      await Promise.resolve()
      await prepareRegionTargets(anchors)
      await checkHtmlRegionTargets(anchors)
      expect((await read())[0]).toEqual(hit)
      slide.value = '42'
      expect(doc.elementFromPoint(25, 25)).toBe(second)
      expect(await read()).toMatchObject([{ kind: 'html', id: 'viewport' }])
      await prepareRegionTargets(anchors)
      slide.value = '43'
      expect((await read())[0]).toEqual(next)

      // A required, unchecked box stays :invalid across the change.
      // A combined selector would see the same element both times.
      slide.type = 'checkbox'
      slide.checked = false
      const hiddenByMixed = 'input:indeterminate ~ button:first-of-type, input:not(:indeterminate) ~ button:last-of-type'
      doc.head.innerHTML = '<style>' + hiddenByMixed + '{display:none}</style>'
      doc.elementFromPoint = () => [first, second].find(button => !button.matches(hiddenByMixed)) ?? null
      await Promise.resolve()
      await prepareRegionTargets(anchors)
      expect((await read())[0]).toEqual(hit)
      expect(slide.matches(':invalid:not(:checked)')).toBe(true)
      slide.indeterminate = true
      expect(slide.matches(':invalid:not(:checked)')).toBe(true)
      expect(doc.elementFromPoint(25, 25)).toBe(second)
      expect(await read()).toMatchObject([{ kind: 'html', id: 'viewport' }])
    } finally {
      clear(); broker.dispose(); dispose(); childPost.mockRestore(); parentPost.mockRestore(); root.remove()
    }
  })

  it('retains an out-of-sync GLX screenshot as history only when the mask touches that preview', async () => {
    const root = document.createElement('div')
    root.className = 'glx-surface-world'
    const viewport = { x: 0, y: 0, width: 100, height: 40 }
    for (const [index, id] of ['older', 'ready'].entries()) {
      const block = document.createElement('div')
      block.className = 'glx-surface-block'
      block.dataset.blockId = id
      if (!index) block.innerHTML = '<div class="glx-surface-original"><div class="glx-live-host" data-awaiting="true"><iframe class="glx-frame"></iframe></div></div>'
      block.getBoundingClientRect = () => new DOMRect(index * 50, 0, 50, 40)
      root.append(block)
    }
    const anchors = freezeRegionTargets(root, viewport)
    root.querySelector('[data-awaiting]')!.removeAttribute('data-awaiting')
    const read = async (x: number) => ({ revision: 5, ...await resolveRegionTargets(anchors, viewport,
      { crop: { x, y: 5, width: 1, height: 1 }, rgba: new Uint8ClampedArray([0, 0, 0, 255]) }) })
    expect(await read(7)).toMatchObject({ revision: undefined, candidates: [{ id: 'older', role: 'candidate' }] })
    expect(await read(70)).toMatchObject({ revision: 5, candidates: [{ id: 'ready', role: 'hit' }] })
  })

  it('clips the pen radius and reverse rectangles to the frozen viewport', () => {
    expect(selectionBounds([{ mode: 'rectangle', start: { x: 8, y: 9.3 }, end: { x: 3, y: 4 } },
      { mode: 'brush', size: 6, points: [{ x: 1, y: 1 }] }], { width: 20, height: 20 })).toEqual({ x: 0, y: 0, width: 8, height: 10 })
    expect(selectionBounds([], { width: 20, height: 20 })).toBeUndefined()
  })
  it('does not select objects or probe iframe positions in the gaps of a freehand stroke', async () => {
    const mask: Mask = { crop: { x: 8, y: 10, width: 80, height: 60 }, rgba: new Uint8ClampedArray(80 * 60 * 4) }
    mask.rgba[3] = mask.rgba[mask.rgba.length - 1] = 255
    expect(maskBounds(mask, { x: 20, y: 21, width: 50, height: 40 })).toBeUndefined()
    expect(maskSamples(mask, mask.crop)).toEqual([{ x: 8.5, y: 10.5 }, { x: 87.5, y: 69.5 }])
    const root = document.createElement('div')
    for (const [x, y, name, value] of [[8, 10, 'block-id', 'front'], [40, 40, 'paragraph-index', '1'], [85, 68, 'block-id', 'end']] as const) {
      const node = document.createElement('div')
      if (name === 'block-id') node.className = 'glx-surface-block'
      node.setAttribute('data-' + name, value); node.textContent = 'private body'
      node.getBoundingClientRect = () => new DOMRect(x + 50, y + 100, 10, 10)
      root.append(node)
    }
    const viewport = { x: 50, y: 100, width: 100, height: 100 }
    const frozen = freezeRegionTargets(root, viewport)
    root.replaceChildren()
    const result = await resolveRegionTargets(frozen, viewport, mask)
    expect(result.candidates.map(item => item.id)).toEqual(['front', 'end'])
    expect(result.candidates[0].cropPermille).toEqual({ x: 0, y: 0, width: 100, height: 100 })
    expect(JSON.stringify(result)).not.toContain('private body')
  })
  it('captures the visible GLX page and rejects a frame when its state has changed', async () => {
    const host = document.createElement('div')
    host.className = 'lesson-workspace-workbench'
    host.innerHTML = '<div class="lesson-file-tab" hidden></div><div class="lesson-file-tab">' +
      '<div class="glx-workspace" data-active="true" data-document-id="doc" data-revision="4" ' +
      'data-active-page="intro" data-page-index="2" data-state-id="open"></div></div>'
    document.body.append(host)
    const tab = host.lastElementChild!, glx = tab.firstElementChild!
    tab.getBoundingClientRect = () => new DOMRect(10, 20, 500, 300)
    const capture = vi.fn(async () => ({ dataUrl: 'blob:frame', capturedAt: 1 }))
    vi.stubGlobal('desktopAPI', { captureAuthoringObservation: capture })
    vi.stubGlobal('Image', class { async decode() {} })
    try {
      const frame = await captureRegionFrame([])
      expect(frame.location).toMatchObject({ documentId: 'doc', surfaceId: 'intro', stateId: 'open', page: 2, revision: 4 })
      expect(capture).toHaveBeenCalledWith({ x: 10, y: 20, width: 500, height: 300 })
      const stale = captureRegionFrame([])
      glx.setAttribute('data-state-id', 'closed')
      await expect(stale).rejects.toThrow('画面已切换')
    } finally { host.remove(); vi.unstubAllGlobals() }
  })
  it('refuses invalid crops and authorization fields', () => {
    const input = { mode: 'brush', viewport: { width: 10, height: 10 }, crop: { x: 2, y: 4, width: 8, height: 6 }, candidates: [], capturedAt: 1 }
    expect(visualRegionSchema.safeParse(input).success).toBe(true)
    expect(visualRegionSchema.safeParse({ ...input, crop: { ...input.crop, width: 9 } }).success).toBe(false)
    expect(visualRegionSchema.safeParse({ ...input, writable: true }).success).toBe(false)
  })
})
