// @vitest-environment node
import { expect, it } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { programSession } from '../helpers/glxProgramSession'
import { launchTestChromium } from '../helpers/launchTestChromium'

const path = 'index.html'
const html = '<!doctype html><style>h1{color:red}</style><h1>原程序</h1><button>开始</button>'
  + '<script>let count=0; document.querySelector("button").onclick=e=>e.target.textContent=String(++count)</script>'

it('authors, edits and reopens one continuous HTML program on the same GLX entry', async () => {
  const h = await programSession({ [path]: '<!doctype html>' })
  const { version } = await h.file('read', { path })
  await h.file('write', { path, mode: 'replace', content: html, expectedVersion: version })
  expect(h.owner.read().undoDepth).toBe(1)
  expect((await h.file('read', { path })).content).toContain('String(++count)')
  const edits = [
    { oldText: '原程序', newText: '新程序' }, { oldText: 'color:red', newText: 'color:blue' },
    { oldText: 'count=0', newText: 'count=4' },
  ]
  for (const edit of edits) await h.file('patch', { path, ...edit })
  expect(h.owner.read().undoDepth).toBe(4)
  expect((await h.history('undo')).files[path]).toContain('count=0')
  const after = await h.history('redo')
  const opened = await h.save()
  expect(opened.manifest.entry).toBe(path)
  expect(opened.deck.pages).toMatchObject([{ id: 'start', path }])
  expect(opened.canvas.blocks).toEqual([])
  expect(opened.files[path]).toBe(after.files[path])
  const browser = await launchTestChromium()
  try {
    const reader = await browser.newPage()
    await reader.setContent((await compileDelivery(opened)).html)
    expect(reader.frames()).toHaveLength(1)
    expect(await reader.locator('h1').textContent()).toBe('新程序')
    expect(await reader.locator('h1').evaluate(el => getComputedStyle(el).color)).toBe('rgb(0, 0, 255)')
    await reader.locator('button').click()
    expect(await reader.locator('button').textContent()).toBe('5')
  } finally { await browser.close() }
}, 20000)

it('leaves the authored entry and history unchanged when a replacement is invalid', async () => {
  const h = await programSession({ [path]: html })
  const initial = h.snapshot()
  const { version } = await h.file('read', { path })
  for (const content of ['<html>\0', '<html>\ud83d']) {
    expect(await h.raw('write', { path, mode: 'replace', content, expectedVersion: version }))
      .toMatchObject({ kind: 'error', code: 'invalid-source' })
  }
  expect(await h.raw('write', { path, mode: 'create', content: '错写' })).toMatchObject({ kind: 'error', code: 'already-exists' })
  expect(h.snapshot()).toEqual(initial)
  expect(h.owner.read().undoDepth).toBe(0)
})

it('edits children of a nested article in the source without replacing the outer program', async () => {
  const body = '<article><h2>标题</h2><section><p>旧段落</p></section></article>'
  const parent = html.replace('<h1>原程序</h1>', body)
  const h = await programSession({ [path]: parent })
  const { matches: [target] } = await h.file('grep', { path, query: '旧段落' })
  await h.file('patch', { path, range: target.range, oldText: '旧段落', newText: '新段落' })
  expect((await h.save()).files[path]).toBe(parent.replace('旧段落', '新段落'))
  expect((await h.history('undo')).files[path]).toBe(parent)
})
