// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { readFile, writeFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { compileDelivery } from '../../src/core/delivery'
import { ReaderSources } from '../../src/core/delivery/html'
import { insertGlxFile } from '../../src/main/workbench/glx/GlxInsert'
import { createGlxMediaExport } from '../../src/main/workbench/media/glxMedia'
import { block, glxProjectGateway } from '../helpers/glxProjectGateway'

vi.mock('electron', () => ({ app: {} }))

it('keeps an audio reference relative to the edited original and exports only one copy for both uses', async () => {
  const h = await glxProjectGateway()
  const html = '<h1>初稿</h1><audio src="track.wav" controls></audio>'
  const path = join(h.root, 'player.html')
  const samples = Buffer.alloc(800, 128)
  const header = Buffer.from('524946464403000057415645666d74201000000001000100401f0000401f0000010008006461746120030000', 'hex')
  const recording = Buffer.concat([header, samples])
  await writeFile(path, html)
  await writeFile(join(h.root, 'track.wav'), recording)
  await insertGlxFile(h.owner, path, { epoch: h.epoch, baseRevision: h.session.revision, pageId: 'start' })
  const original = h.snapshot().canvas.blocks[0]
  const audio = posix.join(posix.dirname(original.path), 'track.wav')
  const before = await h.readSource(original.path)
  expect(before.content).toBe(html)
  expect(h.owner.readMediaRef(audio)?.mime).toBe('audio/wav')
  expect(await h.patch(original.path, { expectedVersion: before.version, oldText: '初稿', newText: '重听' }))
    .toMatchObject({ kind: 'read', data: { status: 'applied' } })
  await h.change([{ op: 'block.duplicate', blockId: original.id, newBlockId: 'copy', copyPath: posix.join(posix.dirname(original.path), 'copy.html') }])
  const saved = await h.save()
  expect(saved.manifest.media).toEqual([audio])
  for (const b of saved.canvas.blocks) expect(saved.files[b.path]).toBe(html.replace('初稿', '重听'))
  const media = createGlxMediaExport(h.owner, h.owner.read())
  const reader = await compileDelivery(saved, { media: media.media })
  expect(reader.html).not.toContain('track.wav')
  expect(reader.html.match(/media-[a-f0-9-]+\/1\.wav/g)).toHaveLength(2)
  const exported = await media.write(h.root)
  expect(exported).toHaveLength(1)
  expect(await readFile(exported[0])).toEqual(recording)
})

const illustration = (fill: string) => '<svg xmlns="http://www.w3.org/2000/svg"><circle r="7" fill="' + fill + '"/></svg>'
const card = '<img src="./figure.svg">'
const files = { 'left/card.html': card, 'right/card.html': card,
  'left/figure.svg': illustration('red'), 'right/figure.svg': illustration('blue') }

it('resolves same-named images separately in two nested originals and the offline reader', async () => {
  const h = await glxProjectGateway(files)
  await h.change(['left', 'right'].map((name, i) =>
    ({ op: 'block.place', block: block(name, name + '/card.html', 'start', 20 + i * 350) })))
  const project = await h.save()
  const sources = new ReaderSources(project)
  const { html } = await compileDelivery(project)
  for (const side of ['left', 'right'] as const) {
    const path = side + '/card.html'
    const url = sources.assetUrl(path, './figure.svg')
    expect(url).toBe('data:image/svg+xml;base64,' + Buffer.from(files[`${side}/figure.svg`]).toString('base64'))
    expect(html).toContain(url)
    expect((await h.readSource(path)).content).toBe(card)
  }
  expect(Object.keys(project.files).filter(p => p.endsWith('.svg'))).toHaveLength(2)
})

it('retains a missing relative dependency and diagnoses it without borrowing a same-name asset from another block', async () => {
  const h = await glxProjectGateway({ 'left/card.html': card, 'right/figure.svg': illustration('blue') })
  await h.change([{ op: 'block.place', block: block('left', 'left/card.html') }])
  const before = h.snapshot()
  await expect(compileDelivery(await h.save())).rejects.toThrow(/missing-source: left\/figure.svg/)
  expect(h.snapshot()).toEqual(before)
  expect((await h.readSource('left/card.html')).content).toBe(card)
  expect(await h.tool('file.write', { source: 'project', mode: 'create', path: 'left/figure.svg', content: illustration('red') }))
    .toMatchObject({ kind: 'read', data: { status: 'applied' } })
  const delivered = await compileDelivery(h.snapshot())
  expect(delivered.html).toContain(Buffer.from(illustration('red')).toString('base64'))
  expect(delivered.html).not.toContain(Buffer.from(illustration('blue')).toString('base64'))
})

it('resolves author references against their own directory and forbids an alias from replacing another original', async () => {
  const h = await glxProjectGateway(files)
  const source = await h.readSource('./RIGHT/Card.html')
  expect(source.path).toBe('right/card.html')
  expect(await h.write('RIGHT/CARD.HTML', '<img src="../left/figure.svg">', source.version))
    .toMatchObject({ kind: 'read', data: { path: 'right/card.html' } })
  const project = h.snapshot()
  expect(project.files['left/card.html']).toBe(card)
  const reader = new ReaderSources(project)
  expect(reader.path(source.path, '../left/figure.svg')).toBe('left/figure.svg')
  expect(reader.path(source.path, './figure.svg')).toBe('right/figure.svg')
  expect(await h.tool('file.write', { source: 'project', mode: 'create', path: 'LEFT/FIGURE.SVG', content: '越权' }))
    .toMatchObject({ kind: 'error', code: 'already-exists' })
  expect(h.snapshot()).toEqual(project)
})
