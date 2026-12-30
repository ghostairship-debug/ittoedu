// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest'
import { JSDOM } from 'jsdom'
import { executeViewCheck } from '../../src/core/tools/ViewActionTools'
import { htmlActionScript, type HtmlPageState } from '../../src/main/workbench/observation/HtmlActionPageScript'
import type { PublishedActionAutomationContext } from '../../src/main/workbench/observation/HtmlActionDesktopPort'

const current = vi.hoisted(() => ({ painted: false, order: [] as string[], contents: undefined as unknown }))
vi.mock('electron', () => ({ webContents: { fromId: () => current.contents } }))
vi.mock('../../src/main/workbench/observation/captureFramePaint', () => ({
  async waitForCaptureFramePaint() { current.order.push('paint'); current.painted = true },
}))
import { HtmlActionDesktopPort } from '../../src/main/workbench/observation/HtmlActionDesktopPort'

beforeEach(() => { current.painted = false; current.order = [] })

it('prefers native values and resolves only an exact, unambiguous enabled option label', () => {
  const { window } = new JSDOM(`<select aria-label="Size">
    <option value="s">m</option><option value="m" label="Medium">Other</option>
    <option disabled value="m">Medium</option><optgroup disabled><option value="l">Medium</option></optgroup>
    <option value="x">Large</option><option value="y">Large</option>
    <option value="z">Small</option><option value="z">Tiny</option></select>`, { runScripts: 'outside-only' })
  try {
    window.Element.prototype.getBoundingClientRect = () => new window.DOMRect(10, 12, 100, 40)
    window.document.elementFromPoint = () => window.document.querySelector('select')!
    const state = window.eval(htmlActionScript({ type: 'observe' })) as HtmlPageState
    const { path, fingerprint } = state.elements.find(e => e.tag === 'select')!
    const prepare = (value: string) => window.eval(htmlActionScript({ type: 'input', path, fingerprint, value }))
    expect(prepare('m')).toMatchObject({ applied: true, selectIndex: 1 })
    expect(prepare('Medium')).toMatchObject({ applied: true, selectIndex: 1, resolvedOptionValue: 'm' })
    for (const value of ['Med', 'Other', 'Large', 'Small'])
      expect(prepare(value)).toMatchObject({ applied: false, reason: 'invalid-option' })
  } finally { window.close() }
})

it('checks the retained native select value without rewriting an explicit expectation', async () => {
  const target = { label: 'Size' }
  const elements = (value: string) => [{ ...target, handle: 'field', tag: 'select', role: '', editable: true, value }]
  const check = (expected?: string) => executeViewCheck({ steps: [{ action: 'input', target, value: 'Medium',
    ...(expected && { expect: { ...target, value: expected } }) }] },
    async () => ({ kind: 'read', data: { elements: elements('s') } }),
    async () => ({ kind: 'read', data: { elements: elements('m'), actionReceipt: {
      application: 'applied', observation: 'complete', goal: 'achieved', resolvedOptionValue: 'm' } } }), () => null)
  await expect(check()).resolves.toMatchObject({ data: { check: { status: 'passed' } } })
  await expect(check('Medium')).resolves.toMatchObject({ data: { check: { status: 'failed' } } })
})

it.each(['retained', 'reset', 'replaced'] as const)('stops trusted keys and measures a redrawn select after change (%s)', async mode => {
  const { window } = new JSDOM('<label for="size">大小</label><select id="size"><option>小</option><option>大</option></select>',
    { runScripts: 'outside-only' })
  try {
    window.Element.prototype.getBoundingClientRect = () => new window.DOMRect(10, 12, 100, 40)
    const select = () => window.document.querySelector('select')!
    window.document.elementFromPoint = select
    Object.assign(window, { __COURSEWARE_OBSERVATION_READ__: () => ({}) })
    const state = window.eval(htmlActionScript({ type: 'observe' })) as HtmlPageState
    const { path, fingerprint } = state.elements.find(e => e.tag === 'select')!
    const frame = { processId: 1, frameToken: 'root', url: 'courseware-editor://app/main.html', detached: false,
      isDestroyed: () => false, executeJavaScript: async (script: string) => window.eval(script) }
    const keys: string[] = []
    current.contents = { mainFrame: frame, focusedFrame: frame, isDestroyed: () => false,
      debugger: { isAttached: () => true, sendCommand: async (_method: string, event: { type: string; key: string }) => {
        if (event.type === 'mousePressed') select().focus()
        if (event.type !== 'keyDown') return
        keys.push(event.key)
        if (event.key !== 'ArrowDown') return
        const next = select().cloneNode(true) as HTMLSelectElement
        if (mode !== 'reset') next.value = '大'
        if (mode === 'replaced') window.document.querySelector('label')!.textContent = '字号'
        select().replaceWith(next)
      } } }
    const context: PublishedActionAutomationContext = { kind: 'published', runId: 'run', webContentsId: 1,
      frameProcessId: 1, frameToken: 'root', url: frame.url,
      identity: { documentId: 'doc', epoch: 'epoch', revision: 1, projectId: 'project', locationId: 'page', stateId: null, viewGeneration: 'view' } }
    const result = new HtmlActionDesktopPort().act(context, 'root', { type: 'input', path, fingerprint, value: '大' })
    if (mode === 'retained') await expect(result).resolves.toMatchObject({ applied: true, trustedInputDispatched: true })
    else await expect(result).rejects.toThrow(/焦点/)
    expect(keys).toEqual(['Home', 'ArrowDown'])
  } finally { window.close() }
})

it.each(['root-ready', 'dom-root', 'capture'] as const)('bounds a stalled %s and does not resume it after a later observation', async stage => {
  let blocked = true, release!: (value?: unknown) => void, captures = 0
  const pending = new Promise<unknown>(resolve => { release = resolve })
  const state = { url: 'courseware-editor://app/observation.html', title: 'current', readyState: 'complete',
    pageIndex: 0, pageCount: 1, viewport: { width: 640, height: 480 }, structure: [], diagnostics: [], elements: [] }
  const frame = { processId: 1, frameToken: 'root', url: state.url, detached: false,
    isDestroyed: () => false, frames: [], framesInSubtree: [], async executeJavaScript(script: string) {
      if (script === '({width:innerWidth,height:innerHeight})') return { width: 640, height: 480 }
      if (script.includes('"type":"observe"')) return blocked && stage === 'dom-root' ? pending : structuredClone(state)
      if (blocked && stage === 'root-ready') return pending
      return undefined
    } }
  const bitmap = { getSize: () => ({ width: 640, height: 480 }), isEmpty: () => false, toPNG: () => new Uint8Array([1]) }
  const endFrameSubscription = vi.fn()
  current.contents = { mainFrame: frame, isDestroyed: () => false, beginFrameSubscription: vi.fn(), endFrameSubscription, capturePage: async () => {
    captures++
    return blocked && stage === 'capture' ? pending : bitmap
  } }
  const context: PublishedActionAutomationContext = { kind: 'published', runId: 'run', webContentsId: 1,
    frameProcessId: 1, frameToken: 'root', url: frame.url,
    identity: { documentId: 'doc', epoch: 'epoch', revision: 1, projectId: 'project', locationId: 'page', stateId: null, viewGeneration: 'view' } }
  const port = new HtmlActionDesktopPort(40)
  await expect(port.observeAndCapture(context, 'root')).rejects.toMatchObject({ code: 'observation-timeout', observationStage: stage })
  expect(endFrameSubscription).toHaveBeenCalledTimes(1)
  blocked = false
  expect((await port.observeAndCapture(context, 'root')).state.title).toBe('current')
  expect(endFrameSubscription).toHaveBeenCalledTimes(2)
  const count = captures
  release(stage === 'capture' ? bitmap : stage === 'dom-root' ? structuredClone(state) : undefined)
  await Promise.resolve(); await Promise.resolve()
  expect(captures).toBe(count)
})

it('aborts an in-flight root readiness wait without waiting for its browser acknowledgement', async () => {
  const frame = { processId: 1, frameToken: 'root', url: 'courseware-editor://app/observation.html', detached: false,
    isDestroyed: () => false, frames: [], framesInSubtree: [], executeJavaScript: () => new Promise(() => {}) }
  const endFrameSubscription = vi.fn()
  current.contents = { mainFrame: frame, isDestroyed: () => false, beginFrameSubscription: vi.fn(), endFrameSubscription }
  const context: PublishedActionAutomationContext = { kind: 'published', runId: 'run', webContentsId: 1,
    frameProcessId: 1, frameToken: 'root', url: frame.url,
    identity: { documentId: 'doc', epoch: 'epoch', revision: 1, projectId: 'project', locationId: 'page', stateId: null, viewGeneration: 'view' } }
  const controller = new AbortController()
  const observed = new HtmlActionDesktopPort().observeAndCapture(context, 'root', controller.signal)
  controller.abort()
  await expect(observed).rejects.toThrow()
  expect(endFrameSubscription).toHaveBeenCalledOnce()
  expect(current.order).toEqual([])
})

it('prepares frame paint before sampling the returned DOM, rather than only before PNG capture', async () => {
  const frame = { processId: 1, frameToken: 'root', url: 'courseware-editor://app/observation.html', detached: false,
    isDestroyed: () => false, frames: [], framesInSubtree: [], async executeJavaScript(script: string) {
      if (script === '({width:innerWidth,height:innerHeight})') return { width: 640, height: 480 }
      if (script.includes('"type":"observe"')) {
        current.order.push('dom')
        return { url: frame.url, title: current.painted ? 'I30 / 1800 / 2200' : 'I8 / 480 / 3520', readyState: 'complete',
          pageIndex: 0, pageCount: 1, structure: [], diagnostics: [], elements: [] }
      }
      // Existing root readiness; the child-frame paint barrier is distinct.
      return undefined
    } }
  current.contents = { mainFrame: frame, isDestroyed: () => false }
  const context: PublishedActionAutomationContext = { kind: 'published', runId: 'run', webContentsId: 1,
    frameProcessId: 1, frameToken: 'root', url: frame.url,
    identity: { documentId: 'doc', epoch: 'epoch', revision: 1, projectId: 'project', locationId: 'page', stateId: null, viewGeneration: 'view' } }
  const observed = await new HtmlActionDesktopPort().observe(context, 'root')
  expect(observed.title).toBe('I30 / 1800 / 2200')
  expect(current.order).toEqual(['paint', 'dom'])
})

it('reads sibling owner geometry concurrently while retaining tree order and hidden-parent boundaries', async () => {
  type Frame = { processId: number; frameTreeNodeId: number; frameToken: string; url: string; detached: boolean;
    isDestroyed(): boolean; parent: Frame | null; frames: Frame[]; framesInSubtree: Frame[]; executeJavaScript(script: string): Promise<unknown> }
  const requested: string[] = [], owners = new Map<string, string>()
  let releaseFirst!: () => void
  const firstPending = new Promise<void>(resolve => { releaseFirst = resolve })
  const geometry = (name: string) => ({ x: name === 'second' ? 200 : 0, y: 0, scaleX: 1, scaleY: 1,
    viewportWidth: 100, viewportHeight: 100, clip: { x: name === 'second' ? 200 : 0, y: 0, width: 100, height: 100 },
    visible: name !== 'hidden', ...(name === 'hidden' ? { reason: 'not-visible' } : {}) })
  const create = (name: string, id: number, parent: Frame | null): Frame => ({ processId: 1, frameTreeNodeId: id,
    frameToken: name, url: `courseware-editor://app/${name}.html`, detached: false, isDestroyed: () => false,
    parent, frames: [], framesInSubtree: [], async executeJavaScript(script: string) {
      if (script === '({width:innerWidth,height:innerHeight})') return { width: 640, height: 480 }
      const posted = /\.postMessage\(("[^"]+")/.exec(script)
      if (posted) { owners.set(JSON.parse(posted[1]!), name); requested.push(name); return undefined }
      const read = /^window\[("[^"]+")\]$/.exec(script)
      if (read) {
        const owner = owners.get(JSON.parse(read[1]!))!
        if (owner === 'first') await firstPending
        return geometry(owner)
      }
      if (script.includes('"type":"observe"')) {
        current.order.push(`dom:${name}`)
        return { url: this.url, title: name, readyState: 'complete', pageIndex: 0, pageCount: 1,
          viewport: { width: 640, height: 480 }, structure: [name], diagnostics: [], elements: [] }
      }
      return undefined
    } })
  const root = create('root', 1, null), first = create('first', 2, root), hidden = create('hidden', 3, root), second = create('second', 4, root)
  hidden.frames = [create('hidden-inner', 5, hidden)]
  root.frames = [first, hidden, second]
  root.framesInSubtree = [root, first, hidden, ...hidden.frames, second]
  current.contents = { mainFrame: root, isDestroyed: () => false }
  const context: PublishedActionAutomationContext = { kind: 'published', runId: 'run', webContentsId: 1,
    frameProcessId: 1, frameToken: 'root', url: root.url,
    identity: { documentId: 'doc', epoch: 'epoch', revision: 1, projectId: 'project', locationId: 'page', stateId: null, viewGeneration: 'view' } }
  const observation = new HtmlActionDesktopPort().observe(context, 'root')
  try {
    // The first sibling is deliberately pending: a serial traversal cannot
    // start the second sibling's read until this assertion has already failed.
    await vi.waitFor(() => expect(requested.slice(0, 3)).toEqual(['first', 'hidden', 'second']))
    releaseFirst()
    const observed = await observation
    expect(observed.structure).toEqual(['root', 'first', 'second'])
    expect(observed.observationScope?.frames.map(frame => frame.frameId)).toEqual([1, 2, 4, 3])
    expect(observed.observationScope?.frames.at(-1)).toMatchObject({ frameId: 3, status: 'not-visible' })
    expect(requested).not.toContain('hidden-inner')
    expect(current.order).toEqual(['paint', 'dom:root', 'dom:first', 'dom:second'])
  } finally { releaseFirst(); await observation.catch(() => {}) }
})
