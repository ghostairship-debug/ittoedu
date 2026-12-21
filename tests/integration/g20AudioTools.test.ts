// @vitest-environment node
import { readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { insertGlxFile } from '../../src/main/workbench/glx/GlxInsert'
import { exportGlxOriginal } from '../../src/main/workbench/glx/GlxDelivery'
import { programSession } from '../helpers/glxProgramSession'
import { wavFixture } from '../helpers/glxMediaResources'

const original = '<p>Opening cue</p>'
async function audioPage() {
  const h = await programSession({ 'index.html': original })
  const wav = wavFixture()
  const file = join(h.root, 'opening.wav')
  await writeFile(file, wav)
  await insertGlxFile(h.owner, file, { pageId: 'start', epoch: h.epoch, baseRevision: h.session.revision })
  const sound = h.snapshot().canvas.blocks[0]!
  await unlink(file)
  return { ...h, sound, wav, fileName: file }
}

it('keeps the page’s audio reference and its complete original when its standalone block is removed', async () => {
  const h = await audioPage()
  const html = '<audio controls loop muted src="' + h.sound.path + '"></audio>'
  await h.file('patch', { path: 'index.html', oldText: original, newText: html })
  const before = h.owner.read()
  expect(await h.project([{ op: 'block.remove', blockId: h.sound.id }])).toMatchObject({ kind: 'read' })
  expect(h.owner.read().undoDepth).toBe(before.undoDepth + 1)
  const saved = await h.save()
  expect(saved.canvas.blocks).toEqual([])
  expect(saved.files['index.html']).toBe(html)
  expect(saved.manifest.media).toEqual([h.sound.path])
  await exportGlxOriginal(h.owner, h.owner.read(), h.sound.path, h.fileName)
  expect(await readFile(h.fileName)).toEqual(Buffer.from(h.wav))
  expect((await h.history('undo')).canvas.blocks).toEqual([h.sound])
  expect((await h.history('undo')).files['index.html']).toBe(original)
})

it('keeps audio and layout intact after invalid joint edits and refuses writes from a read-only grant', async () => {
  const h = await audioPage()
  const initial = h.owner.read()
  expect(await h.project([
    { op: 'block.remove', blockId: h.sound.id },
    { op: 'block.place', block: { ...h.sound, id: 'forged', path: 'media/missing.wav' } },
  ])).toMatchObject({ kind: 'error' })
  const gateway = h.host.tools
  await gateway.beginRun({ runId: 'reader', actor: 'agent', documents: [{ documentId: h.documentId, writable: [] }],
    fileAccess: { permission: 'read-only', workspaceRoot: h.root } })
  try {
    expect(await gateway.execute('reader', 'remove', { name: 'project.edit', input: {
      operationId: 'remove', expectedRevision: initial.revision, operations: [{ op: 'block.remove', blockId: h.sound.id }],
    } })).toMatchObject({ kind: 'error' })
  } finally { await gateway.stop('reader') }
  const current = h.owner.read()
  expect(current.model).toEqual(initial.model)
  expect(current.revision).toBe(initial.revision)
  expect(current.undoDepth).toBe(initial.undoDepth)
})

it('imports different bytes with the same audio filename without replacing any existing recording', async () => {
  const h = await audioPage()
  const changed = h.wav.slice()
  changed[44] = 77
  await writeFile(h.fileName, changed)
  await insertGlxFile(h.owner, h.fileName, { pageId: 'start', epoch: h.epoch, baseRevision: h.session.revision })
  const { canvas, manifest } = await h.save()
  const existing = h.owner.read()
  expect(canvas.blocks).toHaveLength(2)
  expect(new Set(manifest.media).size).toBe(2)
  for (const [index, bytes] of [h.wav, changed].entries()) {
    const extracted = join(h.root, index + '.wav')
    await exportGlxOriginal(h.owner, existing, canvas.blocks[index]!.path, extracted)
    expect(await readFile(extracted)).toEqual(Buffer.from(bytes))
  }
  expect((await h.history('undo')).manifest.media).toEqual([h.sound.path])
})
