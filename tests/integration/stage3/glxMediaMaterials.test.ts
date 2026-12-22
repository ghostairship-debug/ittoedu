// @vitest-environment node
import { writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import { insertGlxFile, insertGlxMaterials } from '../../../src/main/workbench/glx/GlxInsert'
import { glxOfficeSession } from '../../helpers/glxOfficeSession'
import { wavFixture } from '../../helpers/glxMediaResources'

vi.mock('electron', () => ({ app: {} }))

it('imports a batch once, keeps originals for reuse and replaces only the chosen track through save and undo', async () => {
  const draft = await glxOfficeSession({ 'start.html': '<h1>视频</h1>' })
  const scope = () => ({ epoch: draft.epoch, pageId: 'start', baseRevision: draft.session.revision })
  const movie = resolve('tests/fixtures/r18CommonTasks/materials/motion.webm')
  const music = join(draft.root, '背景.wav'), vtt = join(draft.root, '音轨.vtt')
  await writeFile(music, wavFixture())
  await writeFile(vtt, 'WEBVTT\n\n00:00:00.300 --> 00:00:00.700\n原片中段\n')
  await insertGlxMaterials(draft.owner, [movie, music], { ...scope(), libraryOnly: true })
  expect(draft.snapshot().manifest.media).toHaveLength(2)
  expect(draft.snapshot().canvas.blocks).toHaveLength(0)
  await draft.history('undo')
  expect(draft.snapshot().manifest.media ?? []).toEqual([])
  const before = draft.session.revision
  await insertGlxMaterials(draft.owner, [movie, music], { ...scope(), point: { x: 480, y: 300 } })
  expect(draft.session.revision).toBe(before + 1)
  const [video, sound] = draft.snapshot().canvas.blocks
  expect(video.frame).toMatchObject({ x: 160, y: 120 })
  expect(sound.frame.x).toBe(video.frame.x + 24)
  await insertGlxFile(draft.owner, vtt, { ...scope(), blockId: video.id })
  const project = draft.snapshot()
  const track = project.canvas.blocks[0]
  track.clip = { start: .4, end: 1.4 }
  track.media = { volume: .4, playbackRate: 1.25, muted: true, loop: true, controls: false, fit: 'cover' }
  track.name = '讲解'
  await draft.session.commit(project, draft.session.revision)
  const replacement = () => insertGlxFile(draft.owner, music, { ...scope(), blockId: video.id, replaceMedia: true })
  await replacement()
  const after = draft.snapshot()
  expect(after.canvas.blocks[0].path).not.toBe(sound.path)
  expect(after.canvas.blocks[0]).toEqual({ ...track, path: 'media/背景-2.wav' })
  expect(after.canvas.blocks[1]).toEqual(sound)
  expect(after.manifest.media).toContain(video.path)
  await draft.history('undo')
  expect(draft.snapshot().canvas.blocks[0]).toEqual(track)
  await draft.history('redo')
  const cold = await draft.save()
  expect(cold.canvas.blocks).toEqual(after.canvas.blocks)
  expect(cold.files[track.captions!]).toContain('原片中段')
  expect(cold.manifest.media).toContain(video.path)
}, 20000)
