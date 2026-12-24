// @vitest-environment node
import { JSDOM } from 'jsdom'
import { act, cleanup, fireEvent, renderHook } from '@testing-library/react/pure'
import sharp from 'sharp'
import { expect, it, onTestFinished, vi } from 'vitest'
import { operateGlx } from '../../../src/main/workbench/glx/GlxDesktopService'
import { useGlxClipboard } from '../../../src/renderer/glx/useGlxClipboard'
import { useGlxImageDrop } from '../../../src/renderer/glx/useGlxImageDrop'
import { glxOfficeSession } from '../../helpers/glxOfficeSession'

vi.mock('electron', () => ({ app: {}, dialog: {} }))

it('画布粘贴纯文字或截图只放一次，能分别撤销、重做和重开，输入框和其他区域保留粘贴', async () => {
  const h = await glxOfficeSession({
    '文字-1.html': '<p>先前文字</p>',
    '.guoling/canvas.json': JSON.stringify({ blocks: [], cameras: [],
      states: [{ id: 'intro', pageId: 'start', name: '开场', visibleBlockIds: [] }] }),
  })
  const dom = new JSDOM('<div id="root"><div class="glx-surface-viewport" tabindex="0"><div class="glx-surface-page" data-page-id="start"></div><input></div></div><textarea></textarea>')
  const glx = vi.fn((data: unknown) => operateGlx(h.host, undefined!, data))
  Reflect.set(dom.window, 'desktopAPI', { glx })
  for (const key of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement'] as const)
    vi.stubGlobal(key, dom.window[key])
  onTestFinished(() => { cleanup(); dom.window.close(); vi.unstubAllGlobals() })
  const root = { current: document.querySelector<HTMLDivElement>('#root')! }
  const viewport = document.querySelector<HTMLElement>('.glx-surface-viewport')!
  const pending: Promise<unknown>[] = [], onError = vi.fn(), onSelect = vi.fn()
  const hook = renderHook(() => {
    const props = { active: true, root, pageId: 'start', stateId: 'intro', project: h.snapshot(), snapshot: h.owner.read(),
      track<T>(task: Promise<T>) { pending.push(task); return task }, receive: vi.fn(), onError, onSelect }
    useGlxImageDrop(props)
    useGlxClipboard({ ...props, selected: [], onTransfer: vi.fn() })
  })
  const text = '同一张纸，怎么搭桥更能承重？\n<说明> & <script>1</script>'
  const data = { files: [], types: ['text/plain'], getData: (type: string) => type === 'text/plain' ? text : '' }
  const png = await sharp({ create: { width: 50, height: 20, channels: 4, background: 'navy' } }).png().toBuffer()
  const image = { ...data, types: ['Files', 'text/plain'],
    files: [{ name: '截图.png', type: 'image/png', arrayBuffer: async () => Uint8Array.from(png).buffer }] }
  async function paste(target: HTMLElement, clipboardData: typeof data | typeof image) {
    target.focus()
    await act(async () => {
      fireEvent.paste(target, { clipboardData })
      while (pending.length) await Promise.all(pending.splice(0))
    })
    hook.rerender()
  }
  await paste(document.querySelector('input')!, data)
  await paste(document.querySelector('textarea')!, image)
  expect(glx).not.toHaveBeenCalled()
  const page = h.snapshot().deck.pages[0]
  const area = viewport.querySelector<HTMLElement>('.glx-surface-page')!
  area.getBoundingClientRect = () => new window.DOMRect(20, 10, page.width / 2, page.height / 2)
  const point = (type: string, x: number, y: number) => fireEvent(area,
    new window.MouseEvent(type, { clientX: x, clientY: y, bubbles: true, button: 0 }))
  point('pointerdown', 220, 160)
  point('pointermove', 300, 245)
  await paste(viewport, data)
  const first = h.snapshot()
  expect(first.canvas.blocks).toHaveLength(1)
  const block = first.canvas.blocks[0]
  expect(block.frame.x + block.frame.w / 2).toBeCloseTo(400)
  expect(block.frame.y + block.frame.h / 2).toBeCloseTo(300)
  const paragraph = JSDOM.fragment(String(first.files[block.path])).querySelector('p')!
  expect(paragraph.textContent).toBe(text)
  expect(paragraph.children).toHaveLength(0)
  expect(first.files['文字-1.html']).toBe('<p>先前文字</p>')
  expect(first.canvas.states[0].visibleBlockIds).toEqual([block.id])
  expect(onSelect).toHaveBeenCalledWith([block.id])
  await paste(viewport, image)
  expect(glx).toHaveBeenCalledTimes(2)
  const saved = await h.save()
  expect(saved.canvas.blocks).toHaveLength(2)
  expect(saved.files[block.path]).toBe(first.files[block.path])
  expect(saved.canvas.blocks[1]).toMatchObject({ name: '截图.png', frame: { x: 375, y: 290, w: 50, h: 20 } })
  expect(saved.files[saved.canvas.blocks[1].path]).toBeInstanceOf(Uint8Array)
  expect((await h.history('undo')).canvas).toEqual(first.canvas)
  const initial = await h.history('undo')
  expect(initial.canvas.blocks).toEqual([])
  expect(initial.files[block.path]).toBeUndefined()
  expect((await h.history('redo')).files[block.path]).toBe(first.files[block.path])
  expect(onError.mock.calls.flat().filter(Boolean)).toEqual([])
})
