// @vitest-environment node
import type { BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { glxPreviewResponse } from '../../src/main/workbench/glx/GlxPreviewProtocol'
import { glxOfficeSession } from '../helpers/glxOfficeSession'
import { block, page } from '../helpers/glxProgramSession'

vi.mock('electron', () => ({ app: {}, dialog: {} }))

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
  expect(direct).not.toContain('.jump=')
  expect(await response(placed)?.text()).toContain('.jump=')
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
