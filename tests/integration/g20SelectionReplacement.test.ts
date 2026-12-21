// @vitest-environment node
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { createCurrentSelectionFixture } from '../helpers/g20CurrentSelectionFixture'
import { captureSelection, selectionReference } from '../../src/renderer/workbench/SelectionContextController'
import { sceneTarget } from '../helpers/g20NamedSelectionFixture'

const replace = (target: string) => ({ name: 'image.generate', input: { prompt: '新照片', application: { mode: 'replace', target } } })

it('replaces only the observed picture with a ready local result, preserving placement, state and camera links, replay, undo and cold save', async () => {
  const h = await createCurrentSelectionFixture()
  const before = h.snapshot(), target = await h.tools.issueTarget(h.runId, h.documentId, sceneTarget('picture', 'a'))
  const invoke = () => h.tools.execute(h.runId, 'replace', replace(target))
  const response = await invoke()
  expect(response, JSON.stringify(response)).toMatchObject({ kind: 'read', data: { status: 'ready', application: { status: 'applied' } } })
  const after = h.snapshot()
  const path = after.canvas.blocks[1].path
  expect(path).not.toBe('photo.png')
  expect(after.canvas).toEqual({ ...before.canvas, blocks: before.canvas.blocks.map(b => b.id === 'picture' ? { ...b, path } : b) })
  expect(after.files['page.html']).toBe(before.files['page.html'])
  expect(after.files['photo.png']).toEqual(before.files['photo.png'])
  expect((await sharp(h.bytes(path)).metadata()).width).toBe(18)
  expect(await invoke()).toMatchObject({ kind: 'read', data: { application: { status: 'applied' } } })
  expect(h.calls()).toBe(1)
  expect(h.owner.read().undoDepth).toBe(1)
  expect((await h.history('undo')).canvas).toEqual(before.canvas)
  expect((await h.history('redo')).canvas).toEqual(after.canvas)
  const reopened = await h.save()
  expect(reopened.canvas).toEqual(after.canvas)
  expect((await sharp(reopened.files[path] as Uint8Array).metadata()).width).toBe(18)
})

it('rejects invalid, foreign, readonly, wrong-block and stale requests before generating', async () => {
  const h = await createCurrentSelectionFixture()
  const issue = (id: string, readOnly = false) => h.tools.issueTarget(h.runId, h.documentId, sceneTarget(id), { readOnly })
  const target = await issue('picture'), before = h.snapshot()
  const foreign = await h.gateway()
  const reference = await h.tools.provideImage(foreign.runId, h.documentId, { bytes: h.image, filename: 'other.png', mimeType: 'image/png' })
  for (const source of ['not-ready', 'photo.png', reference]) {
    expect(await h.tool('image.edit', { ...replace(target).input, references: [source] })).toMatchObject({ kind: 'error' })
  }
  for (const handle of [await issue('picture', true), await issue('caption')]) {
    expect(await h.tools.execute(h.runId, randomUUID(), replace(handle))).toMatchObject({ kind: 'error' })
  }
  expect(h.snapshot()).toEqual(before)
  expect(h.owner.read().undoDepth).toBe(0)
  const current = h.snapshot()
  current.canvas.blocks[1].frame.x = 500
  await h.session.commit(current, h.session.revision)
  expect(await h.tools.execute(h.runId, randomUUID(), replace(target))).toMatchObject({ kind: 'error', code: 'target-conflict' })
  expect(h.calls()).toBe(0)
  expect(h.snapshot().canvas).toEqual(current.canvas)
})

it.each(['stop', 'frame'] as const)('does not apply a late image after %s', async reason => {
  let entered!: () => void, release!: () => void
  const started = new Promise<void>(resolve => { entered = resolve }), gate = new Promise<void>(resolve => { release = resolve })
  const h = await createCurrentSelectionFixture(async () => { entered(); await gate })
  const target = await h.tools.issueTarget(h.runId, h.documentId, sceneTarget('picture'))
  const pending = h.tools.execute(h.runId, 'late', replace(target))
  await Promise.race([started, pending.then(result => { throw Error(JSON.stringify(result)) })])
  let stopped: Promise<unknown> | undefined
  try {
    if (reason === 'stop') stopped = Promise.resolve(h.tools.stop(h.runId))
    else {
      const current = h.snapshot()
      current.canvas.blocks[1].frame.w = 320
      await h.session.commit(current, h.session.revision)
    }
  } finally { release() }
  const result = await pending
  await stopped
  if (result.kind === 'read') expect(result.data).not.toMatchObject({ application: { status: 'applied' } })
  expect(h.calls()).toBe(1)
  expect(h.snapshot().canvas.blocks[1]).toMatchObject({ path: 'photo.png', frame: { w: reason === 'frame' ? 320 : 150 } })
  expect(h.owner.read().undoDepth).toBe(reason === 'frame' ? 1 : 0)
})

it('changes a heading in place without altering neighbors, navigation or resources and restores it in one undo', async () => {
  const h = await createCurrentSelectionFixture()
  const before = h.snapshot(), path = 'caption.html'
  const read = await h.tool('file.read', { source: 'project', path })
  if (read.kind !== 'read') throw Error(JSON.stringify(read))
  expect(await h.tool('file.patch', { source: 'project', path, expectedVersion: (read.data as { version: string }).version,
    oldText: '<h2>原有标题</h2>', newText: '<h2>先预测再比较</h2>' })).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  const after = h.snapshot()
  expect(after.canvas).toEqual(before.canvas)
  expect(after.deck).toEqual(before.deck)
  expect(after.files).toEqual({ ...before.files, [path]: '<h2>先预测再比较</h2><p>先看图</p>' })
  expect(h.owner.read().undoDepth).toBe(1)
  expect((await h.history('undo')).files).toEqual(before.files)
})

it('keeps a restricted image grant separate from adjacent text and pictures and applies only to the selected block', async () => {
  const h = await createCurrentSelectionFixture(), { documentId, tools } = h
  const snapshot = h.owner.read(), picture = sceneTarget('picture')
  const capture = captureSelection(snapshot, [picture], '所选图片')
  const reference = selectionReference(capture, true, true)
  const runId = 'image-only'
  await tools.beginRun({ runId, actor: 'agent', documents: [reference], fileAccess: { workspaceRoot: h.root, permission: 'workspace' } })
  try {
    const issue = (id: string) => tools.issueTarget(runId, documentId, sceneTarget(id))
    const replace = async (id: string) => tools.execute(runId, id, { name: 'image.generate',
      input: { prompt: '替换图片', application: { mode: 'replace', target: await issue(id) } } })
    expect(await tools.issueWritableTargetWithinGrant(runId, documentId, sceneTarget('caption'))).toBeNull()
    expect(await replace('sibling')).toMatchObject({ kind: 'error', code: 'not-authorized' })
    expect(await replace('picture')).toMatchObject({ kind: 'read', data: { application: { status: 'applied' } } })
    const after = h.snapshot()
    expect(after.canvas.blocks[1].path).not.toBe('photo.png')
    expect(after.canvas.blocks[2].path).toBe('photo.png')
    expect(h.calls()).toBe(1)
  } finally { await tools.stop(runId) }
})
