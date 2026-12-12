import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { fireEvent, render, waitFor } from '@testing-library/react'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import { HtmlElementInspector } from '../../src/renderer/documentFiles/html/HtmlElementInspector'
import { workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'
import { elementCards } from '../../src/renderer/workbench/elementCards/elementCardController'
import { probeHtmlElements } from '../../src/player/htmlPreview/probeHtmlElements'
import { HtmlSourceAnalysis } from '../../src/renderer/documentFiles/html/htmlSourceAnalysis'
import { inspectHtmlPreview, registerHtmlInspection, resolveHtmlProbe } from '../../src/renderer/documentFiles/html/htmlRegionTargets'
import { htmlSourceClues, lineAt } from '../../src/renderer/documentFiles/html/htmlSourceClues'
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
