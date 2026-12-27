import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { fireEvent, render, waitFor } from '@testing-library/react'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import { HtmlElementInspector } from '../../src/renderer/documentFiles/html/HtmlElementInspector'
import { workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'
import { elementCards } from '../../src/renderer/workbench/elementCards/elementCardController'
import { probeHtmlElements } from '../../src/shared/html/preview/probeHtmlElements'
import { HtmlSourceAnalysis } from '../../src/renderer/documentFiles/html/htmlSourceAnalysis'
import { inspectHtmlPreview, registerHtmlInspection, resolveHtmlProbe } from '../../src/renderer/documentFiles/html/htmlRegionTargets'
import { htmlSourceClues, lineAt } from '../../src/renderer/documentFiles/html/htmlSourceClues'
import { htmlProgramOrigin } from '../../src/renderer/documentFiles/html/htmlProgramOrigin'
import type { HtmlElementProbe } from '../../src/shared/workbench/htmlPreview'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { HtmlPreviewController } from '../../src/renderer/documentFiles/html/htmlPreviewController'
import { htmlPreviewPageMessageSchema } from '../../src/shared/workbench/htmlPreview'

const source = '<style>.node{color:red}</style>\r\n<main>🚲<p class="node">One</p>\r\n<p class="node">Two</p><canvas id="art"></canvas><input type="password" value="private"></main>\n<script>document.querySelector("#art").getContext("2d")</script>'

function setup() {
  const doc = new DOMParser().parseFromString(source, 'text/html')
  const elements = Array.from(doc.querySelectorAll('main>*'))
  Object.defineProperty(doc, 'elementFromPoint', { value: (x: number) => elements[x] ?? null })
  return { analysis: new HtmlSourceAnalysis(source), doc, elements }
}

describe('HTML point inspection', () => {
  it('offers covered layers only for explicit inspection and keeps the foreground chain first', () => {
    const { analysis, doc, elements } = setup()
    Object.defineProperty(doc, 'elementsFromPoint', { value: () => [elements[1], elements[0], doc.querySelector('main'), doc.body] })
    const points = [{ x: 1, y: 1 }]
    expect(probeHtmlElements(doc, points, true, () => false)).toHaveLength(2)
    const hits = probeHtmlElements(doc, points, true, () => false, undefined, undefined, undefined, undefined, true)
    expect(hits.map(hit => [hit.path.at(-1)?.name, !!hit.behind])).toEqual([['p', false], ['main', false], ['p', true]])
    const node = resolveHtmlProbe(analysis, hits[2]!)!
    expect(source.slice(node.address!.from, node.address!.to)).toContain('One')
  })

  it('selects the specific occurrence even if two marks and both rows have the same value', () => {
    const source = [
      '<script>const teams = { b: {name:"Club", low:7, high:7}, a: {name:"Club", low:7, high:7} };',
      'for (const [id, team] of Object.entries(teams)) {',
      '  const lane = document.createElement("div"); lane.className = `lane ${id}`;',
      '  lane.innerHTML = `<i class="mark" style="top:${team.low}%"></i><i style="top:${team.high}%" class="mark"></i>`;',
      '  document.body.append(lane)',
      '}</script>',
    ].join('\n')
    const probe: HtmlElementProbe = {
      dynamic: true, directText: '', rect: { x: 0, y: 0, width: 10, height: 2 }, styles: [],
      path: [{ name: 'div', index: 0, id: '', peers: 2, classes: 'lane b' }, { name: 'i', index: 1, id: '', peers: 2, classes: 'mark' }],
      markup: { depth: 1, script: 0, keys: [] },
      paint: [{ property: 'top', value: '35px', declaration: '7%', selector: 'style' }],
    }
    const analysis = new HtmlSourceAnalysis(source)
    const high = htmlProgramOrigin(analysis, probe)?.clues[0]
    expect(high?.address.from).toEqual(source.indexOf('high:7') + 5)
    probe.path[1].index = 0
    expect(htmlProgramOrigin(analysis, probe)?.clues[0]?.address.from).toEqual(source.indexOf('low:7') + 4)
    probe.paint![0].declaration = '9%'
    // The slot and all its reads still agree on the row. A changed position
    // invalidates the field and formula only.
    expect(htmlProgramOrigin(analysis, probe)?.clues.map(item => item.label)).toEqual(['数据行'])
  })

  it('does not label mixed or swapped inputs with the key of the control slot', () => {
    const source = '<script>const teams={a:{label:"One",name:"Club"},b:{label:"Two",name:"Club"}};' +
      'for (const [key, team] of Object.entries(teams)) {' +
      'const button=document.querySelector(`[data-slot="${key}"]`);' +
      'const other=teams[key === "a" ? "b" : "a"];' +
      'button.innerHTML="<b>" + team.label + "</b>" + team.name;}</script>'
    const probe: HtmlElementProbe = {
      dynamic: true, directText: '', receiver: true, rect: { x: 2, y: 2, width: 10, height: 10 }, styles: [],
      path: [{ name: 'button', index: 1, id: '', peers: 2, classes: '' }],
      markup: { depth: 0, script: 0, keys: [['data-slot', 'b']] },
    }
    const title = (html: string) => htmlProgramOrigin(new HtmlSourceAnalysis(html), probe)?.title
    expect(title(source)).toBe('Two · Club')
    expect(title(source.replace('team.label', 'other.label'))).toBeUndefined()
    expect(title(source.replaceAll('team.', 'other.'))).toBeUndefined()
  })
  it('correlates duplicate siblings by their actual path, retains UTF-16 positions and reports related CSS and JS separately', () => {
    const { analysis, doc } = setup()
    const [text, canvas] = probeHtmlElements(doc, [1, 1, 2].map(x => ({ x, y: 0 })), false, () => false)
    const node = resolveHtmlProbe(analysis, text)!
    expect(source.slice(node.address!.from, node.address!.to)).toBe('<p class="node">Two</p>')
    expect(lineAt(source, node.address!.from)).toBe(3)
    expect(htmlSourceClues(analysis, text).map(c => c.label)).toEqual(['样式'])
    expect(htmlSourceClues(analysis, canvas)).toMatchObject([{ label: '脚本' }])
    expect(resolveHtmlProbe(analysis, canvas)?.name).toBe('canvas')
    expect(probeHtmlElements(doc, [{ x: 1, y: 0 }], true, () => false).map(hit => hit.path.at(-1)?.name)).toEqual(['p', 'main'])
  })

  it('refuses mismatched or generated paths, preserves only clues, and never exposes a password value', () => {
    const { analysis, doc, elements } = setup()
    const [runtime, input] = probeHtmlElements(doc, [1, 3].map(x => ({ x, y: 0 })), false, () => true)
    expect(resolveHtmlProbe(analysis, runtime)).toBeUndefined()
    expect(htmlSourceClues(analysis, runtime).length).toBeGreaterThan(0)
    expect(JSON.stringify(input)).not.toContain('private')
    elements[1].textContent = 'Changed'
    const [changed] = probeHtmlElements(doc, [{ x: 1, y: 0 }], false, () => false)
    expect(resolveHtmlProbe(analysis, changed)).toBeUndefined()
    expect(resolveHtmlProbe(analysis, { ...changed, directText: 'Two', path: changed.path.slice(1) })).toBeUndefined()
    const message = { event: 'element-probes', protocol: 1, leaseId: 'lease', loadId: 'load', seq: 1, requestId: 'request', probes: [runtime] }
    expect(htmlPreviewPageMessageSchema.safeParse(message).success).toBe(true)
    expect(htmlPreviewPageMessageSchema.safeParse({ ...message, probes: [{ ...runtime, source: { from: 0, to: 10 } }] }).success).toBe(false)
  })

  it('does not confuse a remaining duplicate with its deleted neighbour', () => {
    const { doc, elements } = setup()
    const analysis = new HtmlSourceAnalysis(source.replace('One', 'Two'))
    elements[0].remove()
    const [shifted] = probeHtmlElements(doc, [{ x: 1, y: 0 }], false, () => false)
    expect(resolveHtmlProbe(analysis, shifted)).toBeUndefined()
  })

  it('keeps unbound canvas location private to a short task without copying the page into the AI draft', async () => {
    const { doc, analysis } = setup()
    const [canvas] = probeHtmlElements(doc, [{ x: 2, y: 1 }], false, () => true)
    const committed = { documentId: 'canvas', epoch: 'a', revision: 2,
      model: { kind: 'text', source, resources: { assets: {}, components: {} } } } as DocumentSnapshot
    const lease = { leaseId: 'lease', loadId: 'load', documentId: 'canvas', epoch: 'a', revision: 2, bindingVersion: 1, url: 'about:blank' }
    const request = vi.fn()
    const unregister = workbenchSelection.register('canvas', async () => committed)
    const unsubscribe = workbenchSelection.onRequest(request)
    const open = vi.spyOn(elementCards, 'openHtmlLocation')
    const view = render(createElement(HtmlElementInspector, { frame: { current: document.createElement('iframe') },
      analysis, lease, committed, initial: [canvas], select() {}, close() {} }))
    try {
      expect(request).not.toHaveBeenCalled()
      fireEvent.click(view.getByRole('button', { name: 'AI 修改' }))
      await waitFor(() => expect(open).toHaveBeenCalledOnce())
      expect(request).not.toHaveBeenCalled()
      const [,reference] = open.mock.calls[0]
      const location = reference.htmlFocus.element!.location
      expect(location).toContain('art')
      expect(location).not.toContain('private')
      expect(location).not.toContain('getContext')
    } finally { view.unmount(); unsubscribe(); unregister(); open.mockRestore(); elementCards.forgetDocument('canvas') }
  })

  it('opens AI only for the chosen source range and refuses a stale revision', async () => {
    const { doc, analysis } = setup()
    const driver = new TextDriver()
    const session = await DocumentSession.create({ documentId: 'doc', epoch: 'a', model: driver.load(new TextEncoder().encode(source)),
      binding: { kind: 'file', path: 'sample.html', version: null, bindingVersion: 1 } }, driver,
      { async append() {}, async save(input) { return input.binding as Extract<typeof input.binding, { kind: 'file' }> } })
    const committed = session.read()
    const lease = { leaseId: 'lease', loadId: 'load', documentId: 'doc', epoch: 'a', revision: committed.revision, bindingVersion: 1, url: 'about:blank' }
    const frame = document.createElement('iframe')
    Object.defineProperties(frame, { clientWidth: { value: 30 }, clientHeight: { value: 30 },
      offsetWidth: { value: 30 }, offsetHeight: { value: 30 }, getBoundingClientRect: { value: () => new DOMRect(0, 0, 30, 30) } })
    const broker = { inspect: async (points: { x: number; y: number }[]) => probeHtmlElements(doc, points, true, () => false) }
    const clear = registerHtmlInspection(frame, { analysis, broker: broker as unknown as HtmlPreviewController })
    let latest = committed
    const unregister = workbenchSelection.register('doc', async () => latest)
    const open = vi.spyOn(elementCards, 'openText').mockReturnValue('picked-html')
    const reveal = vi.fn(), select = vi.fn()
    const view = render(createElement(HtmlElementInspector, { frame: { current: frame }, analysis, lease, committed, select, reveal, close() {} }))
    try {
      fireEvent.click(view.getByLabelText('从预览拾取元素'), { clientX: 1, clientY: 5 })
      const button = await view.findByRole('button', { name: 'AI 修改' })
      expect(open).not.toHaveBeenCalled()
      fireEvent.click(button)
      await waitFor(() => expect(open).toHaveBeenCalledOnce())
      const content = '<p class="node">Two</p>', from = source.indexOf(content)
      expect(open.mock.calls[0]![0]).toMatchObject({ content, target: { kind: 'markdown-range', from, to: from + content.length } })
      fireEvent.change(view.getByLabelText('修改范围'), { target: { value: '0' } })
      fireEvent.click(view.getByRole('button', { name: /定位源码/ }))
      expect(reveal).toHaveBeenCalledWith(select.mock.lastCall![0])
      latest = { ...committed, revision: committed.revision + 1 }
      fireEvent.click(view.getByRole('button', { name: 'AI 修改' }))
      expect((await view.findByRole('alert')).textContent).toContain('源码已改变')
      expect(open).toHaveBeenCalledOnce()
    } finally { view.unmount(); open.mockRestore(); unregister(); clear() }
  })

  it('converts a scaled viewport once, rejects foreign frames and late observations, and retires probes on reload', async () => {
    const { analysis, doc } = setup()
    const frame = document.createElement('iframe')
    document.body.append(frame)
    Object.defineProperties(frame, {
      clientWidth: { value: 400 }, clientHeight: { value: 300 }, offsetWidth: { value: 400 }, offsetHeight: { value: 300 },
      getBoundingClientRect: { value: () => new DOMRect(50, 40, 800, 600) },
    })
    const events = { onTarget: vi.fn(), onReady: vi.fn(), onEditModeReady: vi.fn(), onPage: vi.fn(),
      onEditing: vi.fn(), onApplied: vi.fn(), onEditSettled: vi.fn(), onPatchMismatch: vi.fn() }
    const lease = { leaseId: 'lease', loadId: 'load', documentId: 'doc', epoch: 'a', revision: 1, bindingVersion: 1, url: 'about:blank' }
    const broker = new HtmlPreviewController(frame, lease, events)
    const post = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {})
    const points = [{ x: 52, y: 60 }, { x: 20, y: 20 }]
    expect(await inspectHtmlPreview(frame, points)).toEqual([])
    const clear = registerHtmlInspection(frame, { broker, analysis })
    try {
      const pending = inspectHtmlPreview(frame, points)
      const data = post.mock.calls.at(-1)![0]
      expect(data.points).toEqual([{ x: 1, y: 10 }])
      const probes = probeHtmlElements(doc, data.points, false, () => false)
      const report = (loadId: string) => window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data: {
        event: 'element-probes', protocol: 1, leaseId: 'lease', loadId, seq: 1, requestId: data.requestId, probes,
      } }))
      report('old')
      report('load')
      const [result] = await pending
      expect(source.slice(result.from, result.to)).toBe('<p class="node">Two</p>')
      const late = inspectHtmlPreview(frame, points)
      broker.beginReload()
      expect(await late).toEqual([])
      expect(events.onTarget).toHaveBeenCalledTimes(1)
      expect(events.onEditing).not.toHaveBeenCalled()
    } finally { clear(); broker.dispose(); frame.remove() }
  })
})
