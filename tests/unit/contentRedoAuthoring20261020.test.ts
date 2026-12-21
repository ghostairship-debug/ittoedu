// @vitest-environment node
import { promises as fs } from 'node:fs'
import { expect, it } from 'vitest'
import { reconcileHtmlRewrite } from '../../src/shared/html/htmlRewrite'
import type { ComponentAuthorRecord } from '../../src/shared/html/preview/contracts'
import { replayScriptBytes } from '../../src/shared/html/v2/organizeRemapVerify'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'
import { legacyHtml } from '../helpers/legacyHtml'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'

const html = (body: string) => `<!doctype html><html><head></head><body>${body}</body></html>`
const image = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="12"><rect width="100%" height="100%" fill="red"/></svg>'

it('keeps a human picture replacement through a rewrite and edits only that file when both images began identical', async () => {
  const source = html('<img id="photo" src="left/photo.svg"><img id="peer" src="left/photo.svg"><p>Before</p>')
  const current: ComponentAuthorRecord = { kind: 'image', binding: { kind: 'dom',
    path: [{ tag: 'body', index: 1 }, { tag: 'img', index: 0, attributes: { id: 'photo' } }], baseline: 'left/photo.svg' },
    overrides: { src: 'right/photo.svg', geometry: { translateX: 12 }, style: { opacity: '0.8' } } }
  const rewritten = reconcileHtmlRewrite(legacyHtml(source, { current }), source.replace('Before', 'After')).source
  const f = await htmlGlxFixture(rewritten)
  for (const dir of ['left', 'right']) {
    await fs.mkdir(f.file(dir))
    await fs.writeFile(f.file(dir + '/photo.svg'), image)
  }
  const opened = await f.desktop()
  const original = modelToProjectData(opened.model)
  const photos = Object.keys(original.files).filter(name => name.endsWith('/photo.svg'))
  expect(photos).toHaveLength(2)
  const left = photos.find(name => name.endsWith('/left/photo.svg'))!
  const right = photos.find(name => name.endsWith('/right/photo.svg'))!
  expect(original.files[left]).toBe(image)
  expect(original.files[right]).toBe(image)
  const edit = await f.edit(opened.documentId)
  const change = { oldText: 'width="16"', newText: 'width="24"' }
  expect(await edit('file.patch', { path: right, ...change })).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  const saved = await f.reopen(opened.documentId)
  expect(saved.files[left]).toBe(image)
  expect(saved.files[right]).toBe(image.replace(change.oldText, change.newText))
  expect(saved.files[saved.manifest.entry]).toBe(rewritten)
  expect(replayScriptBytes(rewritten)).toBe(0)
  const page = await f.offline(saved)
  expect(await page.locator('p').innerText()).toBe('After')
  expect(await page.locator('img').evaluateAll(nodes => nodes.map(img => ({
    width: (img as HTMLImageElement).naturalWidth, opacity: getComputedStyle(img).opacity, translate: getComputedStyle(img).translate,
  })))).toEqual([{ width: 24, opacity: '0.8', translate: '12px' }, { width: 16, opacity: '1', translate: 'none' }])
}, 30_000)

it('keeps the current text, styling and position when a returned draft carries a stale record under the same key', async () => {
  const source = html('<p id="text">Baseline</p><p id="peer">Baseline</p>')
  const current: ComponentAuthorRecord = { kind: 'text', binding: { kind: 'dom',
    path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0, attributes: { id: 'text' } }], textIndex: 0, baseline: 'Baseline' },
    overrides: { text: 'Current human text', style: { color: 'red', 'font-weight': '700' }, geometry: { translateX: 12, width: 210 } } }
  const before = legacyHtml(source, { current })
  const returned = legacyHtml(source, { current: { ...current, overrides: {
    text: 'Older source text', style: { color: 'blue' }, geometry: { translateX: 1, width: 120 },
  } } })
  const rewritten = reconcileHtmlRewrite(before, returned).source
  const f = await htmlGlxFixture(rewritten)
  const saved = await f.reopen((await f.desktop()).documentId)
  const entry = saved.files[saved.manifest.entry] as string
  expect(entry).toBe(rewritten)
  expect(entry).not.toMatch(/Older source text|cw-html-authoring-|data-cw-author-key/)
  expect(replayScriptBytes(entry)).toBe(0)
  const page = await f.offline(saved)
  const title = page.locator('#text')
  expect(await title.innerText()).toBe('Current human text')
  expect(await title.evaluate(node => {
    const { color, fontWeight, translate, width } = getComputedStyle(node)
    return { color, fontWeight, translate, width }
  })).toEqual({ color: 'rgb(255, 0, 0)', fontWeight: '700', translate: '12px', width: '210px' })
  expect(await page.locator('#peer').innerText()).toBe('Baseline')
  expect(await page.locator('#peer').getAttribute('style')).toBeNull()
}, 30_000)
