// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import Ajv2020 from 'ajv/dist/2020.js'
import { expect, it } from 'vitest'
import { ordinaryTools } from '../../src/core/tools/ordinaryTools'
import { pageCheckSteps, viewCheckInputSchema, type ViewCheckReceipt } from '../../src/core/tools/ViewActionTools'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { htmlActionModelMessage } from '../../src/main/workbench/observation/HtmlActionModelInput'
import type { HtmlActionObservation } from '../../src/main/workbench/observation/HtmlActionService'
import { runPreviewGesture } from '../../src/main/workbench/observation/previewGesture'
import { observationTextResult, retainCheckImages, retainedCheckImage } from '../../src/main/workbench/execution/observationModelInput'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

const hold = { action: 'holdKey', code: 'ArrowRight', durationMs: 350 } as const
const drag = { action: 'drag' as const, pointer: 'touch' as const, durationMs: 400, path: [{ x: 25, y: 20 }, { x: 150, y: 90 }] }
const target = { label: 'canvas' }

it('keeps the offered gestures executable without requiring authored controls or outcomes', () => {
  const ajv = new Ajv2020({ strict: false })
  const check = ajv.compile(ordinaryTools.find(t => t.name === 'view.check')!.inputSchema)
  const page = ajv.compile(pageCheckSteps)
  for (const [step, valid] of [[hold, true], [drag, true], [{ ...drag, path: [] }, false],
    [{ ...hold, withKey: 'Space' }, true], [{ ...drag, withTouch: { x: 190, y: 72 } }, true],
    [{ ...hold, withKey: 'Tab' }, false], [{ ...drag, withTouch: { x: 45, y: -3 } }, false],
    [{ ...hold, durationMs: -1 }, false], [{ ...hold, code: 'Tab' }, false]] as const) {
    const args = { steps: [{ ...step, target }] }
    expect(check(args)).toBe(valid)
    expect(page(args.steps)).toBe(valid)
    expect(viewCheckInputSchema.safeParse(args).success).toBe(valid)
  }
})

it.each([false, true])('samples once without requiring images or delaying keyup (late=%s)', async late => {
  const events: string[] = []
  const result = await runPreviewGesture(hold, new AbortController().signal, {
    check() {},
    async send(_, event) { events.push(String(event.type)) },
    async sample() { events.push('sample'); return late ? new Promise<string[]>(() => {}) : ['moving'] },
  })
  expect(events).toEqual(['keyDown', 'sample', 'keyUp'])
  expect(result.frames).toEqual([])
  expect(result.during?.text).toEqual(late ? undefined : ['moving'])
})

it.each([hold, drag])('releases one %s on interruption without resending it', async gesture => {
  const events: string[] = [], stop = new AbortController()
  const attempt = runPreviewGesture(gesture, stop.signal, {
    check() {},
    async send(_, event) { events.push(String(event.type)); stop.abort() },
  })
  await expect(attempt).rejects.toThrow()
  expect(events).toEqual(gesture.action === 'holdKey' ? ['keyDown', 'keyUp'] : ['touchStart', 'touchCancel'])
})

it('lifts both keys on cancellation even if releasing the second fails', async () => {
  const events: string[] = [], stop = new AbortController()
  const attempt = runPreviewGesture({ ...hold, withKey: 'Space' }, stop.signal, {
    check() {},
    async send(_, event) {
      events.push(event.type + ':' + event.code)
      if (event.code === 'Space' && event.type === 'keyDown') stop.abort()
      if (event.code === 'Space' && event.type === 'keyUp') throw new Error('lost frame')
    },
  })
  await expect(attempt).rejects.toThrow('lost frame')
  expect(events).toEqual(['keyDown:ArrowRight', 'keyDown:Space', 'keyUp:Space', 'keyUp:ArrowRight'])
})

it('holds the second finger still while dragging and ends both contacts', async () => {
  const touch = { x: 190, y: 72 }
  const events: { type: string; points: { x: number; y: number; id: number }[] }[] = []
  await runPreviewGesture({ ...drag, withTouch: touch }, new AbortController().signal, {
    check() {},
    async send(_, event) {
      events.push({ type: String(event.type), points: event.touchPoints as typeof events[number]['points'] })
    },
  })
  const start = events.findIndex(e => e.points.length === 2)
  expect(start).toBeGreaterThan(0)
  expect(events[start]?.type).toBe('touchStart')
  for (const e of events.slice(start, -1)) expect(e.points[1]).toEqual({ ...touch, id: 2 })
  expect(events.at(-2)?.points[0]).toEqual({ ...drag.path[1], id: 1 })
  expect(events.at(-1)).toEqual({ type: 'touchEnd', points: [] })
})

it.each(['same', 'changed', 'duplicate', 'read-only'] as const)('rechecks a scrolled field before dispatch (%s)', async mode => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'reveal-'))
  const host = new DocumentHostService(path.join(root, 'documents'))
  try {
    const session = await host.registry.open({ kind: 'file', path: path.join(root, 'index.html'), version: null, bindingVersion: 0 },
      async () => ({ kind: 'text', source: '<input type="number">', resources: { assets: {}, components: {} } }))
    const actions: unknown[] = []
    const identity = { ...session.readIdentity(), loadId: 'load-a' }
    const field = { handle: 'field-2', role: 'spinbutton', tag: 'input', editable: true, label: '估计值', value: '', text: '' }
    const view = { source: 'isolated-html-preview', identity, generation: 1, elements: [] }
    let scrolls = 0
    host.tools.configureHostServices({ htmlActions: {
      async execute(_, __, action) {
        if (action.name === 'html.observe') return view
        actions.push(action.input)
        return { ...view, generation: 3, elements: [{ ...field, value: '10' }],
          actionReceipt: { dispatch: 'dispatched', application: 'applied', observation: 'complete', goal: 'achieved' } }
      },
      async reveal(_, input) {
        scrolls++
        expect(input).toMatchObject({ action: 'input', generation: 1, loadId: 'load-a' })
        return { ...view, generation: 2, identity: mode === 'changed' ? { ...identity, revision: identity.revision + 1 } : identity,
          elements: mode === 'duplicate' ? [field, { ...field, role: 'textbox', handle: 'field-3' }] : [field] }
      },
      async readResource() { throw new Error('state only') },
    } })
    await host.tools.beginRun({ runId: 'reveal', actor: 'agent',
      documents: [{ documentId: session.documentId, writable: mode === 'read-only' ? [] : [{ kind: 'document' }] }],
      fileAccess: { workspaceRoot: root, permission: mode === 'read-only' ? 'read-only' : 'workspace' } })
    const doc = await host.tools.issueTarget('reveal', session.documentId, { kind: 'document' }, { readOnly: true })
    const call = { name: 'view.check', input: { target: doc, detail: 'state',
      steps: [{ action: 'input', value: '10', target: { label: '估计值', role: 'textbox' } }] } }
    const result = await host.tools.execute('reveal', 'check', call)
    await host.tools.execute('reveal', 'check', call)
    expect(scrolls).toBe(mode === 'read-only' ? 0 : 1)
    if (mode === 'same') {
      expect(result).toMatchObject({ kind: 'read', data: { check: { status: 'passed',
        steps: [{ changes: { appeared: ['10'], disappeared: [] } }] } } })
      expect(actions).toMatchObject([{ handle: 'field-2', value: '10' }])
    } else expect(actions).toEqual([])
  } finally {
    await closeTestDocuments(host)
    await rm(root, { recursive: true, force: true })
  }
})

it('delivers a time-ordered preview through the document gateway and keeps unverified motion separate from success', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-'))
  const host = new DocumentHostService(path.join(root, 'documents'))
  const bytes = (index: number) => Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, index)
  const image = (id: number) => ({ resourceId: 'f' + id, width: 100, height: 60, mimeType: 'image/png', byteLength: bytes(id).length })
  const motion = { durationMs: 350, frames: [0, 180, 420].map((atMs, i) => ({ atMs, image: image(i) })) }
  try {
    const session = await host.registry.open({ kind: 'file', path: path.join(root, 'index.html'), version: null, bindingVersion: 0 },
      async () => ({ kind: 'text', source: '<canvas></canvas>', resources: { assets: {}, components: {} } }))
    const actions: unknown[] = []
    host.tools.configureHostServices({ htmlActions: {
      async execute(_, document, action) {
        const view = { source: 'isolated-html-preview', identity: document, generation: 1, elements: [
          { handle: 'paint', tag: 'canvas', label: 'canvas', text: '', role: '', editable: false }] }
        if (action.name === 'html.observe') return view
        actions.push(action.input)
        if (!(action.input as { gesture?: unknown }).gesture)
          return { ...view, image: image(3), actionReceipt: { dispatch: 'dispatched', application: 'applied', observation: 'complete', goal: 'unverified' } }
        return { ...view, image: image(2), actionReceipt: {
          dispatch: 'dispatched', application: 'applied', observation: 'complete', goal: 'unverified', motion } }
      },
      async readResource(_, id) { return { mimeType: 'image/png', bytes: bytes(Number(id.slice(1))) } },
    } })
    await host.tools.beginRun({ runId: 'motion', actor: 'agent', documents: [{ documentId: session.documentId, writable: [{ kind: 'document' }] }],
      fileAccess: { workspaceRoot: root, permission: 'workspace' } })
    const doc = await host.tools.issueTarget('motion', session.documentId, { kind: 'document' })
    const call = { name: 'view.check', input: { target: doc, steps: [{ ...hold, target }] } }
    const result = await host.tools.execute('motion', 'hold', call)
    expect(result).toMatchObject({ kind: 'read', data: { check: { status: 'unverified', fault: 'dispatched_unverified' } } })
    await host.tools.execute('motion', 'hold', call)
    expect(actions).toEqual([{ handle: 'paint', gesture: hold }])
    const [last, ...frames] = await host.tools.prepareResultImages('motion', result)
    if (result.kind !== 'read' || !last) throw new Error('missing observation')
    const message = htmlActionModelMessage({ toolCallId: 'hold', target: '', toolName: 'view.check',
      bytes: last.bytes, motion: frames, observation: result.data as HtmlActionObservation })
    expect(message.content).toEqual([expect.objectContaining({ text: expect.stringContaining('0、180、420ms') }),
      ...[0, 1, 2].map(i => ({ type: 'image_url', image_url: { url: 'data:image/png;base64,' + Buffer.from(bytes(i)).toString('base64'),
        detail: i === 2 ? 'auto' : 'low' } }))])
    const batch = await host.tools.execute('motion', 'pause', { name: 'view.check', input: {
      target: doc, steps: [{ ...hold, target }, { action: 'click', target }] } })
    expect(batch).toMatchObject({ kind: 'read', images: [{ resourceId: 'f3' }] })
    const stored = await retainCheckImages(batch, id => host.tools.readObservationResource('motion', id))
    expect(observationTextResult(stored)).toEqual(batch)
    const check: ViewCheckReceipt = JSON.parse(JSON.stringify(stored)).data.check
    for (const i of [0, 1, 2]) expect(retainedCheckImage(check, 'f' + i)).toBe('data:image/png;base64,' + Buffer.from(bytes(i)).toString('base64'))
    expect(retainedCheckImage(check, 'f3')).toBeUndefined()
    const auto = await retainCheckImages(result, id => host.tools.readObservationResource('motion', id), true)
    expect(observationTextResult(auto)).toEqual(result)
    const automatic: ViewCheckReceipt = JSON.parse(JSON.stringify(auto)).data.check
    expect(retainedCheckImage(automatic, 'f1')).toBe(retainedCheckImage(check, 'f1'))
    expect(retainedCheckImage(automatic, 'f2')).toBe(retainedCheckImage(check, 'f2'))
  } finally {
    await closeTestDocuments(host)
    await rm(root, { recursive: true, force: true })
  }
})
