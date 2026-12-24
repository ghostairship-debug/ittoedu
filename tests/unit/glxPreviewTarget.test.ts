// @vitest-environment node
import type { BrowserWindow } from 'electron'
import { copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { applyProjectEditToSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { glxPreviewHtmlResponse, glxPreviewResponse, registerGlxPreview } from '../../src/main/workbench/glx/GlxPreviewProtocol'
import { glxPreviewSandbox, temporaryGlxStorage } from '../../src/shared/html/v2/glxPreviewSandbox'
import { glxOfficeSession } from '../helpers/glxOfficeSession'
import { block, page } from '../helpers/glxProgramSession'

vi.mock('electron', () => ({ app: {}, dialog: {} }))

it('同组页面共用一个预览，移除首张后继续使用原程序的本地试用记录', async () => {
  const keys = ['sea', 'sun', 'moon']
  const pages = keys.map((key, index) => ({ ...page(key, 'story.html'), view: { group: 'sea', kind: 'slide', index, key } }))
  const h = await glxOfficeSession({
    'story.html': '<main>' + keys.map(k => `<section class="slide" id="${k}"><h2>${k}</h2></section>`).join('') +
      '</main><script>void localStorage.length</script>',
    '.guoling/deck.json': JSON.stringify({ pages, toc: [{ pageIds: keys }] }),
  })
  const preview = async (pageId: string, editing = true) => {
    const url = await operateGlx(h.host, { webContents: { id: 72 } } as BrowserWindow, {
      type: 'preview', pageId, editing, documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision,
    })
    if (typeof url !== 'string') throw Error('预览未返回地址')
    return url
  }
  const first = await preview('sun')
  expect(await preview('sea')).toBe(first)
  expect(await preview('moon')).toBe(first)
  expect(glxPreviewSandbox(first)).toContain('allow-same-origin')
  const trial = await preview('moon', false)
  expect(trial).not.toBe(first)
  expect(new URL(trial).host).toBe(new URL(first).host)
  await applyProjectEditToSession(h.owner, { operationId: 'drop-first', expectedRevision: h.session.revision,
    operations: [{ op: 'page.remove', pageId: 'sea' }] }, { actor: 'human' })
  const next = await preview('moon')
  expect(glxPreviewResponse(new Request(first))).toBeUndefined()
  expect(new URL(next).host).toBe(new URL(first).host)
  expect(await preview('sun')).toBe(next)
  await expect(preview('sea')).rejects.toThrow('不在当前页面')
})

it('热改文字时原来的帧仍可读大图，换图和关闭后撤销旧图，试用与编辑各自隔离', async () => {
  const image = Buffer.alloc(100_000, 7)
  const html = '<img src="pic.png"><img src="pic.png"><p>甲</p>'
  const h = await glxOfficeSession({ 'index.html': html, 'pic.png': image })
  const read = (url: string) => glxPreviewResponse(new Request(url))
  const preview = async (editing = true) => {
    const url = await operateGlx(h.host, { webContents: { id: 74 } } as BrowserWindow, {
      type: 'preview', pageId: 'start', editing, documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision,
    })
    if (typeof url !== 'string') throw Error('预览未返回地址')
    const body = await read(url)!.text()
    const sources = Array.from(body.matchAll(/<img[^>]*crossorigin="anonymous" src="([^"]+)"/g), m => m[1])
    expect(sources).toHaveLength(2)
    expect(sources[0]).toMatch(/^courseware-preview:/)
    expect(sources[1]).toBe(sources[0])
    expect(body).not.toContain(image.toString('base64'))
    return { url, src: sources[0] }
  }
  const a = await preview()
  expect((await read(a.src)!.arrayBuffer()).byteLength).toBe(image.length)
  expect(read(a.src + '?x')).toBeUndefined()
  expect((await preview(false)).src).not.toBe(a.src)
  const changed = h.snapshot()
  changed.files['index.html'] = html.replace('甲', '乙')
  await h.session.commit(changed, h.session.revision)
  expect(read(a.url)).toBeUndefined()
  expect(read(a.src)?.headers.get('Content-Type')).toBe('image/png')
  expect((await preview()).src).toBe(a.src)
  const replacement = h.snapshot()
  replacement.files['pic.png'] = Buffer.alloc(image.length, 8)
  await h.session.commit(replacement, h.session.revision)
  const b = await preview()
  expect(b.src).not.toBe(a.src)
  expect(read(a.src)).toBeUndefined()
  const saved = await h.save()
  expect(saved.files['index.html']).toBe(changed.files['index.html'])
  expect(read(b.src)?.status).toBe(200)
  await h.host.operate({ type: 'close', documentId: h.documentId })
  expect(read(b.src)).toBeUndefined()
})

it('原生存储按本机文件和放置隔离，内容更新仅轮换访问地址，观察窗口无权使用', async () => {
  const html = '<script>localStorage.getItem("draft")</script>'
  const h = await glxOfficeSession({'index.html':html})
  const view = {webContentsId:71,path:'index.html',pageId:'start'}
  const read = (url:string) => glxPreviewResponse(new Request(url))
  const origin = (url:string) => new URL(url).host
  const plain = registerGlxPreview(h.owner,view,'<p>阅读</p>')
  expect(glxPreviewSandbox(plain)).toBe('allow-scripts')
  const draft = registerGlxPreview(h.owner,view,html)
  expect(temporaryGlxStorage(draft)).toBe(true)
  expect(glxPreviewSandbox(draft)).toBe('allow-scripts allow-same-origin')
  expect(read(draft)?.headers.get('Content-Security-Policy')).toContain('sandbox ' + glxPreviewSandbox(draft))
  expect(read(draft)?.headers.get('Content-Security-Policy')).toContain("form-action 'none'")
  expect(glxPreviewHtmlResponse(html,'GET').headers.get('Content-Security-Policy')).not.toContain('allow-same-origin')
  for (const url of ['about:srcdoc',draft.replace('courseware-preview:', 'courseware-editor:'),
    draft.replace('courseware-preview:', 'https:'),draft.replace('/file/', '/file/../file/'),draft+'?edited'])
    expect(glxPreviewSandbox(url)).toBe('allow-scripts')
  const path = join(h.root,'a.glx'), copy = join(h.root,'b.glx')
  await h.host.saveGlx(h.documentId,path)
  const after = registerGlxPreview(h.owner,view,html+'<p>变化</p>')
  expect(after).not.toBe(draft)
  expect(origin(after)).toBe(origin(draft))
  expect(read(draft)).toBeUndefined()
  await h.host.operate({type:'close',documentId:h.documentId})
  expect(read(after)).toBeUndefined()
  const open = async (path:string) => h.host.registry.get((await h.host.open(path)).documentId)
  const source = await open(path)
  const entry = registerGlxPreview(source,view,html)
  expect(temporaryGlxStorage(entry)).toBe(false)
  expect(origin(entry)).not.toBe(origin(draft))
  const other = registerGlxPreview(source,{...view,blockId:'second'},'<script>indexedDB.open("tasks")</script>')
  expect(glxPreviewSandbox(other)).toBe('allow-scripts allow-same-origin')
  expect(origin(other)).not.toBe(origin(entry))
  await copyFile(path,copy)
  expect(origin(registerGlxPreview(await open(copy),view,html))).not.toBe(origin(entry))
  await h.host.operate({type:'close',documentId:source.documentId})
  const reopened = registerGlxPreview(await open(path),view,'<script>sessionStorage.clear()</script>')
  expect(origin(reopened)).toBe(origin(entry))
  expect(reopened).not.toBe(entry)
  expect(read(entry)).toBeUndefined()
})

it('keeps the page, a placed original and unplaced files distinct through desktop preview, edit and undo', async () => {
  const h = await glxOfficeSession({
    'A.html': '<p>背景页</p>', 'B.html': '<p>共享原件</p>', 'C.html': '<p>未放置</p>',
    '.guoling/deck.json': JSON.stringify({
      pages: [{ ...page('start', 'A.html'), nextPageId: 'other' }, page('other', 'B.html')],
      toc: [{ pageIds: ['start', 'other'] }],
    }),
    '.guoling/canvas.json': JSON.stringify({ blocks: [block('shared', 'B.html')], cameras: [], states: [] }),
  })
  const window = { webContents: { id: 71 } } as BrowserWindow
  const scope = () => ({ documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision })
  async function preview(path?: string, blockId?: string, pageId = 'start') {
    const url = await operateGlx(h.host, window, { ...scope(), type: 'preview', pageId, path, blockId, editing: true })
    if (typeof url !== 'string') throw Error('预览未返回地址')
    return url
  }
  const response = (url: string) => glxPreviewResponse(new Request(url))
  const a = await preview(), b = await preview('B.html'), c = await preview('C.html')
  const placed = await preview('B.html', 'shared')
  expect(await preview('A.html')).toBe(a)
  expect(await preview(undefined, 'shared')).toBe(placed)
  expect(await response(a)?.text()).toContain('背景页')
  const direct = await response(b)?.text()
  expect(direct).toContain('共享原件')
  expect(direct).not.toMatch(/\.jump\s*=/)
  expect(await response(placed)?.text()).toMatch(/\.jump\s*=/)
  expect(await response(c)?.text()).toContain('未放置')
  await expect(preview('missing.html')).rejects.toThrow('没有该预览原件')
  await expect(preview('C.html', 'shared')).rejects.toThrow('放置不一致')
  await expect(preview('B.html', 'shared', 'other')).rejects.toThrow('不在当前页面')
  expect(h.session.revision).toBe(h.initial.revision)

  await operateGlx(h.host, window, { ...scope(), type: 'source', path: 'C.html', source: '<p>已修改</p>' })
  expect(response(c)).toBeUndefined()
  expect(await preview()).toBe(a)
  const updated = await preview('C.html')
  expect(await response(updated)?.text()).toContain('已修改')
  await h.history('undo')
  expect(response(updated)).toBeUndefined()
  expect(await response(await preview('C.html'))?.text()).toContain('未放置')
  expect(h.snapshot().canvas.blocks.map(b => b.path)).toEqual(['B.html'])
})
