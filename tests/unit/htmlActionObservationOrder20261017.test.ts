// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest'
import { JSDOM } from 'jsdom'
import { htmlActionScript, type HtmlPageState } from '../../src/main/workbench/observation/HtmlActionPageScript'
import type { PublishedActionAutomationContext } from '../../src/main/workbench/observation/HtmlActionDesktopPort'

const current = vi.hoisted(() => ({ painted: false, order: [] as string[], contents: undefined as unknown }))
vi.mock('electron', () => ({ webContents: { fromId: () => current.contents } }))
vi.mock('../../src/main/workbench/observation/captureFramePaint', () => ({
  async waitForCaptureFramePaint() { current.order.push('paint'); current.painted = true },
}))
import { HtmlActionDesktopPort } from '../../src/main/workbench/observation/HtmlActionDesktopPort'

beforeEach(() => { current.painted = false; current.order = [] })

it.each(['hide', 'replace', 'hover', 'miss', 'cover', 'drag', 'drag-move', 'drag-time', 'frame', 'deep'] as const)(
  'checks the observed button at press time after pointerenter (%s)', async mode => {
    const depth = mode === 'deep' ? 65 : 0
    const { window } = new JSDOM('<button id="lower">底层</button>' + '<div>'.repeat(depth)
      + '<button id="upper">上层</button>' + '</div>'.repeat(depth), { runScripts: 'outside-only' })
    try {
      const upper = window.document.getElementById('upper')!, lower = window.document.getElementById('lower')!
      let covered = false, x = 10, y = 12, frameX = 0, recheckedAt = 0
      window.Element.prototype.getBoundingClientRect = () => new window.DOMRect(x, y, 100, 40)
      window.document.elementFromPoint = () => upper.hidden || covered ? lower : window.document.getElementById('upper')
      upper.addEventListener('pointerenter', () => {
        if (mode === 'hide' || mode === 'drag') upper.hidden = true
        if (mode === 'replace') upper.replaceWith(upper.cloneNode(true))
        if (mode === 'cover') covered = true
        if (mode === 'hover') y -= 2 // :hover { transform: translateY(-2px) }
        if (mode === 'miss') x += 110
        if (mode === 'drag-move') x += 10 // The old point still falls inside, but the path has shifted.
        if (mode === 'frame') frameX = 150
      })
      const clicks: string[] = [], events: string[] = []
      window.document.addEventListener('click', event => clicks.push((event.target as Element).id))
      Object.assign(window, { __COURSEWARE_OBSERVATION_READ__: () => ({}) })
      const state = window.eval(htmlActionScript({ type: 'observe' })) as HtmlPageState
      const { path, fingerprint } = state.elements.find(e => e.label === '上层')!
      const frame = { processId: 1, frameToken: 'root', url: 'courseware-editor://app/main.html', detached: false,
        isDestroyed: () => false, executeJavaScript: async (script: string) => {
          if (mode === 'drag-time' && events.length === 1) recheckedAt = performance.now()
          if (script.startsWith('window["__htmlOwner_')) return { x: frameX, y: 0, scaleX: 1, scaleY: 1,
            viewportWidth: 300, viewportHeight: 150, clip: { x: frameX, y: 0, width: 300, height: 150 }, visible: true }
          if (!script.includes('__htmlOwner_')) return window.eval(script)
        } }
      if (mode === 'frame') Object.assign(frame, { frames: [{ ...frame, frameToken: 'child', parent: frame, frames: [] }] })
      const presses: number[][] = []
      current.contents = { mainFrame: frame, isDestroyed: () => false, on: vi.fn(), off: vi.fn(),
        beginFrameSubscription: vi.fn(), endFrameSubscription: vi.fn(),
        debugger: { isAttached: () => true, sendCommand: async (_method: string, event: { type: string; x: number; y: number }) => {
          events.push(event.type)
          if (event.type === 'mousePressed') presses.push([event.x, event.y])
          const target = window.document.elementFromPoint(event.x, event.y) as HTMLElement
          if (event.type === 'mouseMoved') target.dispatchEvent(new window.Event('pointerenter'))
          if (event.type === 'mouseReleased') target.click()
        } } }
      const context: PublishedActionAutomationContext = { kind: 'published', runId: 'run', webContentsId: 1,
        frameProcessId: 1, frameToken: 'root', url: frame.url,
        identity: { documentId: 'doc', epoch: 'epoch', revision: 1, projectId: 'project', locationId: 'page' } }
      const result = await new HtmlActionDesktopPort().act(context, 'root', { type: 'click', path, fingerprint,
        ...(mode === 'frame' && { frameToken: 'child', frameProcessId: 1 }),
        gesture: mode.startsWith('drag') ? { action: 'drag', path: [{ x: 30, y: 20 }, { x: 80, y: 20 }], durationMs: 50 } : undefined,
      }, undefined, { visual: false })
      if (mode === 'drag-time') {
        expect(recheckedAt).toBeGreaterThan(0)
        expect(result.motion!.startedAt).toBeGreaterThanOrEqual(recheckedAt)
        expect(presses).toEqual([[30, 20]])
        expect(events.at(-1)).toBe('mouseReleased')
      } else if (mode === 'deep' || mode === 'hover') {
        if (mode === 'deep') expect(path.length).toBeGreaterThan(64)
        expect(result).toMatchObject({ applied: true, trustedInputDispatched: true, rect: { x, y } })
        expect(presses).toEqual([[60, 32]])
        expect(events).toEqual(['mouseMoved', 'mousePressed', 'mouseReleased'])
        expect(clicks).toEqual(['upper'])
      } else {
        expect(result).toMatchObject({ applied: false, trustedInputDispatched: false })
        expect(events).toEqual(['mouseMoved'])
        expect(clicks).toEqual([])
      }
    } finally { window.close() }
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
