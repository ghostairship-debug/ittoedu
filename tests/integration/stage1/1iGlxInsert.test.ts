// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, onTestFinished, vi } from 'vitest'
import { compileDelivery } from '../../../src/core/delivery'
import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import type { ProjectEditInput } from '../../../src/core/v2/projectEdit'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { exportGlxOriginal } from '../../../src/main/workbench/glx/GlxDelivery'
import { addGlxPage, insertGlxFile } from '../../../src/main/workbench/glx/GlxInsert'
import { renderGlxSource } from '../../../src/main/workbench/glx/GlxPreview'
import { applyProjectEditToSession, createGlxProjectSession, modelToProjectData } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { createGlxMediaExport } from '../../../src/main/workbench/media/glxMedia'
import { blankOfficeContent } from '../../../src/main/workbench/office/blankOfficeContent'
import { applyOfficeContent, inspectOfficeContent } from '../../../src/main/workbench/office/OfficeContentService'
import { closeTestDocuments } from '../../helpers/closeTestDocuments'
import { wavFixture } from '../../helpers/glxMediaResources'
import { launchTestChromium } from '../../helpers/launchTestChromium'

vi.mock('electron', () => ({ app: {} }))

const material = (name: string) => path.resolve('tests/fixtures/r18CommonTasks/materials', name)

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-insert-'))
  const host = new DocumentHostService(path.join(root, 'host'))
  const cold = new DocumentHostService(path.join(root, 'cold'))
  onTestFinished(async () => {
    await closeTestDocuments(host)
    await closeTestDocuments(cold)
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
  })
  const canvas = { blocks: [], cameras: [], states: [
    { id: 'opening', name: '开场', pageId: 'start', initial: true, visibleBlockIds: [] },
  ] }
  const draft = await host.createGlx(createGlxModel({ title: '课题', canvas: { width: 900, height: 600 },
    files: { '.guoling/canvas.json': Buffer.from(JSON.stringify(canvas)) } }))
  const { documentId, epoch } = draft
  const session = host.registry.get(documentId)
  const target = () => ({ epoch, pageId: 'start', baseRevision: session.readIdentity().revision })
  const data = () => modelToProjectData(session.read().model)
  const undo = () => session.execute({ documentId, epoch, actor: 'human', operationId: randomUUID(),
    baseRevision: session.readIdentity().revision, mutation: { type: 'undo' } })
  const reopen = async () => {
    const file = path.join(root, '作品.glx')
    await host.saveGlx(documentId, file)
    await host.operate({ type: 'close', documentId })
    const snapshot = await cold.open(file)
    return { project: modelToProjectData(snapshot.model), snapshot, live: cold.registry.get(snapshot.documentId) }
  }
  return { root, session, target, data, undo, reopen }
}

it('imports a GLX background as one undoable asset change without creating a placement', async () => {
  const { session, target, data, undo, reopen } = await fixture()
  const image = material('parabola-blue.svg')
  await expect(insertGlxFile(session, material('motion.webm'), { ...target(), background: 'page' })).rejects.toThrow('请选择图片')
  await insertGlxFile(session, image, { ...target(), background: 'deck' })
  const first = data().deck.background!.image!
  expect(data().files[first]).toBeDefined()
  await insertGlxFile(session, image, { ...target(), background: 'page' })
  const second = data().deck.pages[0].background!.image!
  expect(second).not.toBe(first)
  await undo()
  expect(data().files[second]).toBeUndefined()
  const { project } = await reopen()
  expect(project.deck.pages[0].background).toBeUndefined()
  expect(project.deck.background?.image).toBe(first)
  expect(project.files[first]).toBeDefined()
  expect(project.canvas.blocks).toHaveLength(0)
})

it('places editable Office originals and images, keeping names distinct and each insertion undoable', async () => {
  const { root, session, target, data, undo, reopen } = await fixture()
  const formats = ['xlsx', 'docx', 'pptx'] as const
  for (const format of formats) {
    const file = path.join(root, '原件.' + format)
    await fs.writeFile(file, (await applyOfficeContent(undefined, blankOfficeContent(format))).bytes)
    await insertGlxFile(session, file, target())
    await fs.unlink(file)
  }
  const stale = target()
  const image = material('parabola-blue.svg')
  await insertGlxFile(session, image, target())
  await expect(insertGlxFile(session, image, stale)).rejects.toThrow(/已改变/)
  await insertGlxFile(session, image, target())
  const { blocks, states } = data().canvas
  expect(new Set(blocks.map(b => b.path)).size).toBe(5)
  expect(states[0].visibleBlockIds).toEqual(blocks.map(b => b.id))
  expect(session.read().undoDepth).toBe(5)
  await undo()
  const { project } = await reopen()
  expect(project.canvas.blocks).toEqual(blocks.slice(0, 4))
  expect(project.files[blocks[4].path]).toBeUndefined()
  expect(project.canvas.states[0].visibleBlockIds).toEqual(blocks.slice(0, 4).map(b => b.id))
  expect(project.files[blocks[3].path]).toContain('<svg')
  for (const [i, format] of formats.entries()) {
    const bytes = project.files[blocks[i].path] as Uint8Array
    expect(inspectOfficeContent(bytes, format).format).toBe(format)
  }
})

it('inserts blank and imported pages after the selected page and captures local dependencies for both a page and a block', async () => {
  const { root, session, data, target, undo, reopen } = await fixture()
  const filename = path.join(root, '卡片.html')
  const original = '<link rel="stylesheet" href="./styles/main.css"><video src="clip.webm" controls></video>'
  await fs.writeFile(filename, original)
  await fs.mkdir(path.join(root, 'styles'))
  await fs.writeFile(path.join(root, 'styles/main.css'), 'body{background:url(../figure.svg)}')
  await fs.copyFile(material('parabola-blue.svg'), path.join(root, 'figure.svg'))
  await fs.copyFile(material('motion.webm'), path.join(root, 'clip.webm'))
  await addGlxPage(session, target())
  const blank = data().deck.pages[1]
  expect(data().files[blank.path]).toContain('<!doctype html>')
  await addGlxPage(session, { ...target(), filename })
  const pages = data().deck.pages
  expect(pages.map(p => p.id)).toEqual(['start', pages[1].id, blank.id])
  expect(pages[1]).toMatchObject({ title: '卡片', width: 900, height: 600 })
  await insertGlxFile(session, filename, target())
  expect(data().manifest.media).toHaveLength(2)
  await undo()
  expect(data().canvas.blocks).toEqual([])
  expect(data().manifest.media).toHaveLength(1)
  await insertGlxFile(session, filename, target())
  for (const name of ['卡片.html', 'styles/main.css', 'figure.svg', 'clip.webm']) await fs.unlink(path.join(root, name))
  const { project, live, snapshot } = await reopen()
  const sources = [project.deck.pages[1].path, project.canvas.blocks[0].path]
  expect(sources[0]).not.toBe(sources[1])
  for (const entry of sources) {
    const dir = path.posix.dirname(entry)
    expect(project.files[entry]).toBe(original)
    expect(project.files[dir + '/styles/main.css']).toContain('../figure.svg')
    expect(project.files[dir + '/figure.svg']).toContain('<svg')
    expect(project.files[dir + '/clip.webm']).toBeUndefined()
    expect(live.readMediaRef(dir + '/clip.webm')?.mime).toBe('video/webm')
  }
  const media = createGlxMediaExport(live, snapshot)
  const reader = await compileDelivery(project, { media: media.media })
  expect(reader.html).not.toContain('clip.webm')
  expect(await media.write(root)).toHaveLength(2)
})

it('attaches a WebVTT original to the selected media in one undo step, without adding a second block', async () => {
  const { root, session, target, data, undo, reopen } = await fixture()
  const file = path.join(root, '字幕.vtt')
  await fs.writeFile(file, 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n开场\n')
  await insertGlxFile(session, material('motion.webm'), target())
  await expect(insertGlxFile(session, file, target())).rejects.toThrow(/音视频/)
  const blockId = data().canvas.blocks[0].id
  await insertGlxFile(session, file, { ...target(), blockId })
  const track = data().canvas.blocks[0].captions!
  expect(data().files[track]).toContain('开场')
  expect(session.read().undoDepth).toBe(2)
  await undo()
  expect(data().files[track]).toBeUndefined()
  expect(data().canvas.blocks[0].captions).toBeUndefined()
  await insertGlxFile(session, file, { ...target(), blockId })
  const expectedRevision = target().baseRevision
  const current = data()
  current.files[track] = String(current.files[track]).replace('开场', '手改字幕')
  await createGlxProjectSession(session, { actor: 'human' }).commit(current, expectedRevision)
  await expect(applyProjectEditToSession(session, { operationId: randomUUID(), expectedRevision,
    operations: [{ op: 'block.remove', blockId }] })).rejects.toThrow(/conflict/)
  const { project, snapshot, live } = await reopen()
  expect(project.files[track]).toContain('手改字幕')
  expect(project.canvas.blocks).toHaveLength(1)
  expect(project.canvas.blocks[0]).toMatchObject({ id: blockId, captions: track })
  const reader = await compileDelivery(project, { media: createGlxMediaExport(live, snapshot).media })
  expect(reader.html).toContain('data:text/vtt')
})

it('全局音视频可在适用页添加字幕，锁定和排除页不改原件，本页新放置单独排层', async () => {
  const { root, session, target, data } = await fixture()
  const file = path.join(root, '字幕.vtt')
  await fs.writeFile(file, 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n回顾\n')
  await insertGlxFile(session, material('motion.webm'), target())
  await addGlxPage(session, target())
  const blockId = data().canvas.blocks[0].id
  const pageId = data().deck.pages[1].id
  const scope = () => ({ ...target(), pageId, blockId })
  const change = (locked: boolean, exclude = false) => applyProjectEditToSession(session, {
    operationId: randomUUID(), expectedRevision: target().baseRevision, operations: [
      { op: 'block.update', blockId, patch: { locked, global: exclude
        ? { layer: 'front', mode: 'except', pageIds: [pageId] } : { layer: 'front', mode: 'all' } } },
    ],
  }, { actor: 'human' })
  await change(true)
  await expect(insertGlxFile(session, file, scope())).rejects.toThrow(/解锁/)
  await change(false, true)
  await expect(insertGlxFile(session, file, scope())).rejects.toThrow(/本页/)
  expect(data().canvas.blocks[0].captions).toBeUndefined()
  await change(false)
  await insertGlxFile(session, file, scope())
  await insertGlxFile(session, material('parabola-blue.svg'), target())
  const project = data()
  expect(project.files[project.canvas.blocks[0].captions!]).toContain('回顾')
  expect(project.canvas.blocks[1].frame.z).toBe(1)
})

it('trims in place, undoes geometry and cuts, then plays the same range and original cues in preview and offline', async () => {
  const { root, session, target, data, undo, reopen } = await fixture()
  const edit = (...operations: ProjectEditInput['operations']) => applyProjectEditToSession(session, {
    operationId: randomUUID(), expectedRevision: target().baseRevision, operations,
  }, { actor: 'human' })
  const wav = path.join(root, '解说.wav'), captions = path.join(root, '解说.vtt')
  await fs.writeFile(wav, wavFixture())
  await fs.writeFile(captions, 'WEBVTT\n\n00:00:00.300 --> 00:00:00.700\n原片中段\n')
  await insertGlxFile(session, material('motion.webm'), target())
  const [video] = data().canvas.blocks
  await insertGlxFile(session, captions, { ...target(), blockId: video.id })
  await insertGlxFile(session, wav, target())
  const audio = data().canvas.blocks[1]
  const refs = session.read().model.resources.glx!.media
  const clip = { start: .4, end: .8 }
  await expect(edit({ op: 'block.trim', blockId: video.id, clip: { start: .8, end: .4 } })).rejects.toThrow()
  await edit({ op: 'block.trim', blockId: video.id, clip }, { op: 'block.trim', blockId: audio.id, clip })
  await edit({ op: 'block.resize', blockId: video.id, w: 320, h: 180 })
  await undo()
  expect(data().canvas.blocks[0]).toMatchObject({ frame: video.frame, clip })
  await edit({ op: 'block.trim', blockId: video.id, clip: null })
  expect(data().canvas.blocks[0].clip).toBeUndefined()
  await undo()
  expect(data().canvas.blocks[0].clip).toEqual(clip)
  expect(session.read().model.resources.glx!.media).toEqual(refs)
  const { project, snapshot, live } = await reopen()
  expect(project.canvas.blocks.map(b => b.clip)).toEqual([clip, clip])
  const media = createGlxMediaExport(live, snapshot)
  const reader = await compileDelivery(project, { media: media.media })
  expect(await media.write(root)).toHaveLength(2)
  const file = path.join(root, '读者.html')
  await fs.writeFile(file, reader.html)
  const preview = await renderGlxSource(project, video.path, { blockId: video.id,
    renderOffice: async () => '', mediaUrl: mediaPath => media.media(mediaPath).url })
  const view = path.join(root, '预览.html')
  await fs.writeFile(view, preview)
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    for (const filename of [view, file]) {
      await page.goto(pathToFileURL(filename).href)
      for (const player of await page.locator('audio,video').all()) {
        const clock = () => player.evaluate((el: HTMLMediaElement) => el.currentTime)
        await expect.poll(clock).toBeCloseTo(clip.start, 2)
        await player.evaluate((el: HTMLMediaElement) => { el.currentTime = 0 })
        await expect.poll(clock).toBeCloseTo(clip.start, 2)
        for (let turn = 0; turn < 2; turn++) {
          const resumed = await player.evaluate(async (el: HTMLMediaElement) => {
            await el.play()
            return el.currentTime
          })
          expect(resumed).toBeGreaterThanOrEqual(clip.start - .001)
          expect(resumed).toBeLessThan(clip.end)
          await expect.poll(() => player.evaluate((el: HTMLMediaElement) => el.paused)).toBe(true)
          expect(await clock()).toBeCloseTo(clip.end, 2)
        }
      }
      expect(await page.locator('video').evaluate((el: HTMLVideoElement) => el.textTracks[0].cues![0].startTime)).toBe(.3)
      expect(await page.locator('audio').count()).toBe(filename === file ? 1 : 0)
    }
  } finally { await browser.close() }
}, 30_000)

it('makes GBK and UTF-16 HTML editable while keeping the original bytes available after reopening', async () => {
  const { root, session, target, reopen } = await fixture()
  const gbk = Buffer.concat([Buffer.from('<meta charset=gbk><p>'), Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), Buffer.from('</p>')])
  const utf16 = Buffer.from('\uFEFF<h1>中文内容</h1>', 'utf16le')
  const page = path.join(root, '旧页面.html'), block = path.join(root, '旧片段.htm')
  await fs.writeFile(page, gbk)
  await fs.writeFile(block, utf16)
  await addGlxPage(session, { ...target(), filename: page })
  await insertGlxFile(session, block, target())
  const { project, snapshot, live } = await reopen()
  const paths = [project.deck.pages[1].path, project.canvas.blocks[0].path]
  for (const [i, name] of paths.entries()) {
    expect(project.files[name]).toContain('中文')
    const output = path.join(root, '取出' + i + '.html')
    await exportGlxOriginal(live, snapshot, name + '.bak', output)
    expect(await fs.readFile(output)).toEqual([gbk, utf16][i])
  }
  const reader = (await compileDelivery(project)).html
  // The reader stores the page markup inside JavaScript string literals.
  expect(reader.match(/中文|\\u4e2d\\u6587/gi)).toHaveLength(2)
})
