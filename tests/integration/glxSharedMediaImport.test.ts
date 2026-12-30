// @vitest-environment node
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { expect, it, vi } from 'vitest'
import { ReaderSources } from '../../src/core/delivery/html'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { insertGlxMaterials } from '../../src/main/workbench/glx/GlxInsert'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { wavFixture } from '../helpers/glxMediaResources'
import { glxOfficeSession } from '../helpers/glxOfficeSession'

vi.mock('electron', () => ({ app: {} }))

it.runIf(process.platform === 'win32')('同页大小写不同的同一视频只入库一次，另一网页仍有独立原件', async () => {
  const draft = await glxOfficeSession({ 'start.html': '<h1>观察记录</h1>' })
  const first = join(draft.root, 'one.html'), second = join(draft.root, 'two.html')
  const video = '<video controls src="./motion.webm"></video>'
  const both = video + '<video controls src="./MOTION.webm#t=1"></video>'
  await writeFile(join(draft.root, 'motion.webm'), await readFile('tests/fixtures/r18CommonTasks/materials/motion.webm'))
  await writeFile(first, both)
  await writeFile(second, video)
  const skipped: string[] = []
  await insertGlxMaterials(draft.owner, [first, second], { epoch: draft.epoch, baseRevision: draft.session.revision,
    pageId: 'start', libraryOnly: true }, draft.host, skipped)
  expect(skipped).toEqual([])
  const project = draft.snapshot()
  expect(project.manifest.media).toHaveLength(2)
  const one = Object.keys(project.files).find(file => file.endsWith('/one.html'))!
  const two = Object.keys(project.files).find(file => file.endsWith('/two.html'))!
  expect(project.files[one]).toBe(both)
  const reader = new ReaderSources(project, file => draft.owner.readMediaRef(file)!.storageRef)
  const original = reader.assetUrl(one, './motion.webm')
  expect(reader.assetUrl(one, './MOTION.webm#t=1')).toBe(original + '#t=1')
  expect(reader.assetUrl(two, './motion.webm')).not.toBe(original)
})

it.each([
  { title: '网页与引用的视频一起入库', libraryOnly: true, filename: 'motion.webm', tag: 'video' },
  { title: '两份共用同一音频的网页一起拖入画布', libraryOnly: false, filename: 'shared.wav', tag: 'audio' },
])('$title，一次撤销重做后移走外部文件，保存冷开仍可读取两处媒体', async ({ libraryOnly, filename, tag }) => {
  const draft = await glxOfficeSession({ 'start.html': '<h1>观察记录</h1>' })
  const bytes = libraryOnly ? await readFile('tests/fixtures/r18CommonTasks/materials/motion.webm') : wavFixture()
  const media = join(draft.root, filename), first = join(draft.root, 'begin.html'), last = join(draft.root, 'end.html')
  const element = `<${tag} controls src="./${filename}"></${tag}>`
  await writeFile(media, bytes)
  await writeFile(first, '<h1>开始</h1>' + element)
  if (!libraryOnly) await writeFile(last, '<h1>结束</h1>' + element)
  const files = [first, libraryOnly ? media : last], skipped: string[] = []
  const baseRevision = draft.session.revision
  await insertGlxMaterials(draft.owner, files, { epoch: draft.epoch, baseRevision, pageId: 'start', libraryOnly,
    ...(!libraryOnly && { point: { x: 480, y: 300 } }) }, draft.host, skipped)
  expect(skipped).toEqual([])
  expect(draft.session.revision).toBe(baseRevision + 1)
  expect((await draft.history('undo')).manifest.media ?? []).toHaveLength(0)
  await draft.history('redo')
  for (const file of new Set([...files, media])) await rm(file)
  const target = join(draft.root, '观察记录.glx')
  await draft.host.saveGlx(draft.documentId, target)
  await closeTestDocuments(draft.host)
  const cold = new DocumentHostService(join(draft.root, 'reopened'))
  try {
    const opened = await cold.open(target), project = modelToProjectData(opened.model)
    const pages = Object.keys(project.files).filter(path => path.startsWith('web/') && path.endsWith('.html'))
    expect(pages).toHaveLength(libraryOnly ? 1 : 2)
    expect(project.canvas.blocks.map(block => block.path).sort()).toEqual(libraryOnly ? [] : pages.sort())
    const paths = pages.map(page => {
      expect(project.files[page]).toContain(element)
      return posix.join(posix.dirname(page), filename)
    })
    if (libraryOnly) paths.push('media/' + filename)
    expect(project.manifest.media?.slice().sort()).toEqual(paths.sort())
    for (const path of paths) {
      const ref = opened.model.resources.glx!.media[path]!
      const content = await cold.glx(opened.documentId).container!.readEntry(ref.storageRef)
      expect(Buffer.from(content)).toEqual(Buffer.from(bytes))
    }
  } finally { await closeTestDocuments(cold) }
}, 20_000)
