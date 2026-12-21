// @vitest-environment node
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import { expect, it } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { createGlxBytes, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { parseProjectDocuments, serializeProjectDocuments } from '../../src/core/v2/guolingProject'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { prepareGlxReader } from '../../src/main/workbench/glx/GlxDelivery'
import { insertGlxFile } from '../../src/main/workbench/glx/GlxInsert'
import { createGlxPreview } from '../../src/main/workbench/glx/GlxPreview'
import { glxPreviewResponse } from '../../src/main/workbench/glx/GlxPreviewProtocol'
import { wavFixture } from '../helpers/glxMediaResources'
import { glxOfficeSession, projectModel } from '../helpers/glxOfficeSession'
import { block, page } from '../helpers/glxProjectGateway'

// These fixed IDs belong to the fixture. A new project gets its own identity
// and key, and a cold read must preserve the author's data and relationships.
const files = {
  'index.html': '<!doctype html><h1>封面</h1><a href="lesson.html">下一页</a>',
  'lesson.html': '<!doctype html><h1>活动</h1><button onclick="reader.state(\'answer\')">查看答案</button>',
  'reading.md': '# 阅读材料\n\n输入法选字与合成 👩‍🔬\n\n- 记录\n- 总结',
  'lab.html': '<!doctype html><button onclick="this.textContent=+this.textContent+1">0</button><noscript>实验说明</noscript>',
  'private.txt': '作者备忘，只保留在工程',
}
function baseline() {
  const base = projectModel(files)
  const session = new ProjectEditSession(modelToProjectData(base))
  session.edit({ operationId: 'author', expectedRevision: 0, operations: [
    { op: 'page.add', page: { ...page('lesson'), title: '活动', chapterPath: ['第一章', '实验'] } },
    { op: 'page.add', page: { ...page('reading', '阅读', 'reading.md'), chapterPath: ['第一章', '总结'] } },
    { op: 'page.update', pageId: 'start', patch: { nextPageId: 'reading' }, showToc: true },
    { op: 'block.place', block: block('counter', 'lab.html', 'lesson') },
    { op: 'block.place', block: block('duplicate', 'lab.html', 'reading', 320) },
    { op: 'camera.add', camera: { id: 'detail', pageId: 'lesson', name: '实验台', blockId: 'counter' } },
    { op: 'camera.add', camera: { id: 'wide', pageId: 'lesson', name: '全景', viewport: { x: 0, y: 0, w: 1280, h: 720 } } },
    { op: 'state.add', state: { id: 'question', pageId: 'lesson', name: '提问', initial: true, visibleBlockIds: [] } },
    { op: 'state.add', state: { id: 'answer', pageId: 'lesson', name: '揭晓', visibleBlockIds: ['counter'] } },
  ] })
  return projectDataToGlxModel(session.snapshot(), base)
}

it('preserves the four GLX relationships and all standard originals through independent encrypted saves', async () => {
  const model = baseline()
  const original = modelToProjectData(model)
  expect(original.files).toEqual(files)
  const documents = serializeProjectDocuments(original)
  expect(Object.keys(documents).sort()).toEqual(['bindings', 'canvas', 'deck', 'manifest'].map(key => '.guoling/' + key + '.json'))
  expect(Object.values(documents).join('')).not.toMatch(/<button|作者备忘|合成/)
  const first = await readGlxModel(await createGlxBytes(model))
  const second = await readGlxModel(await createGlxBytes(first))
  for (const reopened of [first, second]) {
    const data = modelToProjectData(reopened)
    expect(data).toEqual(original)
    expect(parseProjectDocuments(documents, data.files)).toEqual(data)
    expect(data.deck.pages.map(p => p.id)).toEqual(['start', 'lesson', 'reading'])
    expect(data.deck.pages[0].nextPageId).toBe('reading')
    expect(data.deck.toc[1]).toEqual({ chapter: '第一章', pageIds: [], children: [
      { chapter: '实验', pageIds: ['lesson'] }, { chapter: '总结', pageIds: ['reading'] },
    ] })
  }
})

it('preserves the two shared placements, local states and both camera targets in the offline reader', async () => {
  const data = modelToProjectData(await readGlxModel(await createGlxBytes(baseline())))
  expect(data.canvas.blocks.map(b => b.path)).toEqual(['lab.html', 'lab.html'])
  expect(data.canvas.states.map(s => s.visibleBlockIds)).toEqual([[], ['counter']])
  expect(data.canvas.cameras).toMatchObject([{ blockId: 'counter' }, { viewport: { w: 1280, h: 720 } }])
  const { html, profile, diagnostics } = await compileDelivery(data)
  expect(profile).toBe('safe')
  expect(diagnostics).toEqual([])
  expect(html.match(/<section hidden data-page=/g)).toHaveLength(3)
  expect(html.match(/data-block="(?:duplicate|counter)"/g)).toHaveLength(2)
  expect(html).toContain('实验说明')
  expect(html).toContain('输入法选字与合成')
  expect(html).not.toMatch(/作者备忘|private\.txt|\.guoling\/|glx\.edit|glx-media:/)
})

it.each(['camera', 'state'])('rejects a cross-page %s reference without changing a valid author project', async kind => {
  const data = modelToProjectData(baseline())
  const documents = serializeProjectDocuments(data)
  const path = '.guoling/canvas.json'
  const canvas = structuredClone(data.canvas)
  if (kind === 'camera') canvas.cameras[0].blockId = 'duplicate'
  else canvas.states[0].visibleBlockIds = ['duplicate']
  expect(() => parseProjectDocuments({ ...documents, [path]: JSON.stringify(canvas) }, data.files))
    .toThrow('wrong-' + kind + '-page')
  expect(parseProjectDocuments(documents, data.files)).toEqual(data)
})

it('keeps the streamed original through a save and includes its actual bytes only in the offline media package', async () => {
  const h = await glxOfficeSession(files)
  const wav = wavFixture(), source = join(h.root, '声音.wav')
  await writeFile(source, wav)
  await insertGlxFile(h.owner, source, { epoch: h.epoch, baseRevision: 0, pageId: 'start' })
  const [audio] = h.snapshot().canvas.blocks
  const options = { pageId: 'start', blockId: audio.id, webContentsId: 43, renderOffice: async () => '' }
  const before = await createGlxPreview(h.owner, h.owner.read(), options)
  const audioHtml = await glxPreviewResponse(new Request(before))!.text()
  expect(audioHtml).toContain('<audio')
  expect(audioHtml).toContain('glx-media://stream/')
  const reopened = await h.save()
  expect(reopened.manifest.media).toEqual([audio.path])
  expect(reopened.files).not.toHaveProperty(audio.path)
  expect(await createGlxPreview(h.owner, h.owner.read(), options)).toBe(before)
  const reader = await prepareGlxReader(h.owner, h.owner.read(), {})
  const chunks: Uint8Array[] = []
  for await (const chunk of reader.archive()) chunks.push(chunk)
  const archive = unzipSync(Buffer.concat(chunks))
  const media = Object.keys(archive).filter(path => path !== 'index.html')
  expect(media).toHaveLength(1)
  expect(archive[media[0]]).toEqual(wav)
  expect(strFromU8(archive['index.html'])).toContain(media[0])
  expect(strFromU8(archive['index.html'])).not.toMatch(/作者备忘|glx-media:|\.guoling\//)
})
