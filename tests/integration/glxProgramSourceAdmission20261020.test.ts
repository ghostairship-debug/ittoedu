// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { expect, it, vi } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { addGlxPage, importGlxOriginal, insertGlxOriginal } from '../../src/main/workbench/glx/GlxInsert'
import { resolveSource } from '../../src/main/workbench/workspaceLinks'
import { applyPageDraftStyle } from '../../src/shared/html/pageDraftStyle'
import { htmlDocumentKind } from '../../src/shared/html/documentKind'
import { block, page, programSession } from '../helpers/glxProgramSession'
import { launchTestChromium } from '../helpers/launchTestChromium'

vi.mock('electron', () => ({ app: {} }))

it('imports the current draft, module closure and media into a standalone program through undo and cold reopen', async () => {
  const h = await programSession({})
  const filename = join(h.root, 'app.html')
  const html = '<!doctype html><link rel="stylesheet" href="app.css"><main>当前稿</main>'
    + '<audio src="tone.mp3"></audio><script type="module" src="app.js"></script>'
  const saved = '<p>这是磁盘正文</p>'
  const css = 'main{color:rgb(24,48,72)}'
  const js = 'import {count} from "./state.js"; document.querySelector("main").onclick=e=>e.target.textContent=count.next()'
  await Promise.all([
    writeFile(filename, saved), writeFile(join(h.root, 'app.css'), css), writeFile(join(h.root, 'app.js'), js),
    writeFile(join(h.root, 'state.js'), 'export const count={value:0,next(){return ++this.value}}'),
    writeFile(join(h.root, 'tone.mp3'), Buffer.from('ID3音频原件')), writeFile(join(h.root, 'ignored.txt'), ' unrelated '),
  ])
  const opened = await h.host.open(filename)
  expect(await h.host.internalAPI.dispatch({ actor: 'human', operationId: randomUUID(), documentId: opened.documentId,
    epoch: opened.epoch, baseRevision: opened.revision, mutation: { type: 'command', command: { type: 'markdown.replace', source: html } } }))
    .toMatchObject({ status: 'applied' })
  const { documentId, epoch, model } = await importGlxOriginal(h.host, { documentId: opened.documentId, epoch: opened.epoch },
    async () => { throw Error('已打开的当前稿不应另选文件') })
  const imported = modelToProjectData(model)
  const path = imported.manifest.entry
  const member = (name: string) => posix.join(posix.dirname(path), name)
  expect(String(imported.files[path]).replace(/^\uFEFF/, '')).toBe(html)
  expect(imported.deck.pages).toMatchObject([{ path }])
  expect(imported.canvas.blocks).toEqual([])
  expect(imported.files[member('app.css')]).toBe(css)
  expect(imported.files[member('app.js')]).toBe(js)
  expect(imported.files[member('state.js')]).toContain('value:0')
  expect(imported.manifest.media).toEqual([member('tone.mp3')])
  expect(imported.files[member('ignored.txt')]).toBeUndefined()
  const owner = h.host.registry.get(documentId)
  const move = async (type: 'undo' | 'redo') => {
    expect(await owner.execute({ documentId, epoch, actor: 'human', operationId: randomUUID(),
      baseRevision: owner.read().revision, mutation: { type } })).toMatchObject({ status: 'applied' })
    return modelToProjectData(owner.read().model)
  }
  expect((await move('undo')).files[path]).toBeUndefined()
  expect((await move('redo')).files[member('app.js')]).toBe(js)
  const file = join(h.root, '独立稿.glx')
  await h.host.saveGlx(documentId, file)
  const cold = modelToProjectData(await readGlxModel(file, h.host.glx(documentId).key))
  expect(cold.files).toEqual(imported.files)
  expect(cold.manifest.media).toEqual([member('tone.mp3')])
  expect(await readFile(filename, 'utf8')).toBe(saved)
}, 20000)

it('places batch CSS before page styles while preserving authored fragment and document structure', () => {
  const local = '<style>h1{color:blue}</style><h1>Slide</h1>'
  const css = 'h1{color:red}h1::before{content:"</STYLE>"}'
  const style = '<style>h1{color:red}h1::before{content:"<\\/STYLE>"}</style>'
  expect(applyPageDraftStyle(local, css)).toBe(style + local)
  expect(htmlDocumentKind(applyPageDraftStyle(local, css))).toBe('fragment')
  const head = '<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8">'
  const body = '</head><body><script>const tag = "<head>"</script></body></html>'
  expect(applyPageDraftStyle(head + local.slice(0, local.indexOf('<h1>')) + body, css))
    .toBe(head + style + local.slice(0, local.indexOf('<h1>')) + body)
  expect(applyPageDraftStyle('{"kind":"objects","objects":[]}', css)).toBe('{"kind":"objects","objects":[]}')
})

it('cold opens CSS imports and image/font references relative to their own files without changing the original markup', async () => {
  const h = await programSession({ '首页.html': '<p>开场</p>' })
  const img = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><circle cx="6" cy="6" r="3"/></svg>'
  const css = '@font-face{font-family:Print;src:url(print.woff2)}main{color:#a11244;background-image:url(mark.svg)}'
  const html = applyPageDraftStyle('<!doctype html><main>Observe the spectrum</main><img src="art/mark.svg">', '@import "art/colors.css";')
  const folder = join(h.root, 'lesson')
  await mkdir(join(folder, 'art'), { recursive: true })
  const font = await readFile('node_modules/katex/dist/fonts/KaTeX_Main-Regular.woff2')
  await Promise.all([
    writeFile(join(folder, 'entry.html'), html), writeFile(join(folder, 'art', 'colors.css'), css),
    writeFile(join(folder, 'art', 'print.woff2'), font), writeFile(join(folder, 'art', 'mark.svg'), img),
  ])
  await addGlxPage(h.owner, { filename: join(folder, 'entry.html'), epoch: h.epoch, baseRevision: h.session.revision, pageId: 'start' }, h.host)
  const cold = await h.save()
  const path = cold.deck.pages[1].path
  expect(cold.files[path]).toBe(html)
  const member = (name: string) => posix.join(posix.dirname(path), 'art', name)
  expect(cold.files[member('mark.svg')]).toBe(img)
  expect(cold.files[member('print.woff2')]).toBeInstanceOf(Uint8Array)
  expect(cold.files[member('colors.css')]).toBe(css)
  const compiled = await compileDelivery(cold)
  expect(compiled.html).toContain('data:font/woff2')
  const browser = await launchTestChromium()
  try {
    const reader = await browser.newPage()
    await reader.setContent(compiled.html)
    const target = reader.frameLocator('iframe').nth(1)
    const main = target.locator('main')
    await main.waitFor({ state: 'attached', timeout: 3000 })
    expect(await main.evaluate(m => getComputedStyle(m).color)).toBe('rgb(161, 18, 68)')
    expect(await main.evaluate(m => getComputedStyle(m).backgroundImage)).toContain('data:image/svg+xml')
    expect(await target.locator('img').evaluate(img => (img as HTMLImageElement).naturalWidth)).toBe(12)
  } finally { await browser.close() }
}, 20000)

it('keeps the entry and all originals untouched after permission denial or a stale insertion', async () => {
  const h = await programSession({ '首页.html': '<p>开场</p>' })
  const path = '外来.html'
  await writeFile(join(h.root, path), '<h1>外来页</h1>')
  const initial = h.snapshot()
  const input = { epoch: h.epoch, baseRevision: h.session.revision, pageId: 'start' }
  await expect(insertGlxOriginal(h.host, h.owner, { path }, input, async () => { throw Error('未授权') })).rejects.toThrow('未授权')
  expect(h.snapshot()).toEqual(initial)
  await h.author('首页.html', '开场', '新开场')
  await expect(insertGlxOriginal(h.host, h.owner, { path }, input, name => resolveSource(h.root, name))).rejects.toThrow('工程已改变')
  expect(h.snapshot().files).toEqual({ '首页.html': '<p>新开场</p>' })
  expect(h.owner.read().undoDepth).toBe(1)
})

it('adds a page and its placed sources around a continuous program as a single ordered Session change', async () => {
  const h = await programSession({ 'app.html': '<button>主程序</button>', 'lesson.html': '<main>讲义</main>',
    'demo.html': '<script>document.title="演示"</script>', 'summary.md': '# 总结' })
  expect(await h.project([
    { op: 'page.add', page: page('lesson', 'lesson.html'), index: 0 },
    { op: 'block.place', block: block('demo', 'demo.html', 'lesson') },
    { op: 'page.add', page: page('summary', 'summary.md') },
    { op: 'page.move', pageId: 'summary', index: 1 },
  ])).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  const after = h.snapshot()
  expect(after.deck.pages.map(p => p.path)).toEqual(['lesson.html', 'summary.md', 'app.html'])
  expect(after.canvas.blocks).toMatchObject([{ id: 'demo', path: 'demo.html', pageId: 'lesson' }])
  expect(h.owner.read().undoDepth).toBe(1)
  expect((await h.history('undo')).deck.pages).toMatchObject([{ path: 'app.html' }])
  await h.history('redo')
  expect((await h.save()).deck).toEqual(after.deck)
})
