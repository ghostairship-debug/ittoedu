import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { readerNavigation } from '../../src/core/delivery/navigation'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { GlxLiveFrame } from '../../src/renderer/glx/GlxLiveFrame'
import { GlxPageRail } from '../../src/renderer/glx/GlxPageRail'
import { locateInnerPage } from '../../src/renderer/glx/glxInnerPages'
import type { RailEdit } from '../../src/renderer/glx/glxPageOperations'
import { glxEditorBridgeScript } from '../../src/shared/html/v2/glxEditorBridge'

afterEach(cleanup)

function open(source: string) {
  const path = 'index.html'
  const project = modelToProjectData(createGlxModel({ title: '原稿', files: { [path]: Buffer.from(source) } }))
  const pageId = project.deck.pages[0].id
  const onEdit = vi.fn<RailEdit>(async () => {}), onError = vi.fn(), onPage = vi.fn()
  const { container } = render(<>
    <div className="glx-page-session"><div className="glx-surface-page"><div className="glx-surface-original">
      <GlxLiveFrame {...{ path, pageId, project, source, onError }} url="about:blank" revision={0} active playing={false} />
    </div></div></div>
    <GlxPageRail {...{ project, pageId, onEdit, onError, onPage }} onAdd={async () => {}}
      onInnerPage={target => locateInnerPage(container, source, target, onError)} />
  </>)
  const frame = container.querySelector('iframe')!
  fireEvent.load(frame)
  // jsdom does not deliver real cross-frame messages. Relay only the transport,
  // keeping the actual editor bridge and the work's own script in another window.
  const { window } = new JSDOM(source, { runScripts: 'dangerously' })
  window.eval(glxEditorBridgeScript(source))
  const sent = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation((data, options) => {
    window.dispatchEvent(new window.MessageEvent('message', { data, source: window.parent, ports: options?.transfer as MessagePort[] }))
  })
  return { window, sent, onEdit, onError, onPage }
}

it('locates an interactive slide directly and moves it in its original program with one source edit', async () => {
  const source = readFileSync('tests/fixtures/glx-v2/film/independent.html', 'utf8')
  const { window, sent, onEdit, onError, onPage } = open(source)
  try {
    fireEvent.click(screen.getByTitle('按原程序翻页 · 下季亲子占多少？报个整数试试'))
    expect(window.document.querySelector('section.on')?.id).toBe('lab')
    expect(onPage).not.toHaveBeenCalled()
    expect(onEdit).not.toHaveBeenCalled()
    const input = window.document.querySelector<HTMLInputElement>('#ratio')!
    input.value = '40'
    input.dispatchEvent(new window.Event('input'))
    fireEvent.click(screen.getByTitle('按原程序翻页 · 空椅子坐满了吗？'))
    expect(input.value).toBe('40')
    fireEvent.click(screen.getByTitle('前移内页 · 下季亲子占多少？报个整数试试'))
    await waitFor(() => expect(onEdit).toHaveBeenCalledTimes(1))
    expect(onEdit).toHaveBeenCalledWith([], [{ path: 'index.html', before: source, after: expect.any(String) }])
    const next = onEdit.mock.calls[0][1]![0].after
    expect(next.indexOf('id="lab"')).toBeLessThan(next.indexOf('两群各半时，试算结果支持选 A'))
    const reopened = new JSDOM(next, { runScripts: 'dangerously' })
    try {
      reopened.window.eval('show(15)')
      expect(reopened.window.document.querySelector('section.on')?.id).toBe('lab')
      reopened.window.document.getElementById('plus')!.click()
      expect(reopened.window.document.querySelector<HTMLInputElement>('#ratio')?.value).toBe('51')
    } finally { reopened.window.close() }
    expect(sent).toHaveBeenCalledTimes(2)
    expect(onError).not.toHaveBeenCalled()
  } finally { window.close() }
})

it('uses a generated slide’s own renderer once and keeps its indexed event wiring when reordered', async () => {
  const source = readFileSync('tests/fixtures/glx-v2/film/internal.html', 'utf8')
  const { window, sent, onEdit, onError } = open(source)
  try {
    fireEvent.click(screen.getByTitle('按原程序翻页 · 现场试算'))
    expect(window.document.querySelector('section:not([hidden]) #p')).not.toBeNull()
    fireEvent.click(screen.getByTitle('前移内页 · 现场试算'))
    await waitFor(() => expect(onEdit).toHaveBeenCalledTimes(1))
    const reopened = new JSDOM(onEdit.mock.calls[0][1]![0].after, { runScripts: 'dangerously' })
    try {
      reopened.window.eval('show(15)')
      const input = reopened.window.document.querySelector<HTMLInputElement>('section:not([hidden]) #p')!
      input.value = '37'
      input.dispatchEvent(new reopened.window.Event('input'))
      expect(reopened.window.document.getElementById('rest')?.textContent).toContain('63')
    } finally { reopened.window.close() }
    expect(sent).toHaveBeenCalledTimes(1)
    expect(onError).not.toHaveBeenCalled()
  } finally { window.close() }
})

it('respects a refused turn without retrying it or using a page button to bypass it', async () => {
  const { window, sent, onEdit, onError } = open(`<button onclick="attempts++">下一页</button><main>入口</main>
    <script>const stops = [{id:'a',title:'入口'},{id:'b',title:'出口'}]
    let cursor = 0, unlocked = false, attempts = 0
    function move(i) {
      attempts++
      if (!unlocked) return false
      cursor = i
      document.querySelector('main').textContent = stops[cursor].title
    }
    function advance(){ move(cursor+1) }</script>`)
  try {
    fireEvent.click(screen.getByTitle('按原程序翻页 · 出口'))
    await waitFor(() => expect(onError).toHaveBeenCalledOnce())
    expect(window.document.querySelector('main')?.textContent).toBe('入口')
    expect(window.eval('attempts')).toBe(1)
    expect(sent).toHaveBeenCalledTimes(1)
    expect(onEdit).not.toHaveBeenCalled()
  } finally { window.close() }
})

it('projects Reveal leaf slides and requires the deck to resolve the same live element before changing slides', async () => {
  const { window, onEdit, onError } = open(`<div class="reveal"><div class="slides">
      <section>开场</section><section data-visibility="hidden"><h2>附录</h2></section>
      <section><section><h2>上篇</h2></section><section id="last" hidden><h2>下篇</h2></section></section>
    </div></div><script>window.Reveal = {initialize(){}}; Reveal.initialize()</script>`)
  try {
    const root = window.document.querySelector('.slides')!
    const first = root.firstElementChild!, last = root.querySelector('#last')!
    let current = first
    const slide = vi.fn(() => { current = last })
    const getSlide = vi.fn(() => first)
    Object.assign(window.Reveal, {
      isReady: () => true, getSlidesElement: () => root, getCurrentSlide: () => current,
      getIndices: () => ({ h: 1, v: 1 }), getSlide, slide,
    })
    expect(screen.queryByText(/附录/)).toBeNull()
    const button = screen.getByRole('button', { name: '3 · 下篇' })
    fireEvent.click(button)
    await waitFor(() => expect(onError).toHaveBeenCalledOnce())
    expect(slide).not.toHaveBeenCalled()
    getSlide.mockReturnValue(last)
    fireEvent.click(button)
    expect(slide).toHaveBeenCalledExactlyOnceWith(1, 1)
    fireEvent.click(button)
    expect(slide).toHaveBeenCalledOnce()
    expect(onEdit).not.toHaveBeenCalled()
  } finally { window.close() }
})

it('splits sections in an existing GLX in one edit, keeping the entry, source layout and relative URLs', async () => {
  const source = '<main><section><h2>天气</h2>晴天</section><section><h2>风力</h2><img src="wind.png"></section></main>'
  const { window, onEdit } = open(source)
  try {
    fireEvent.click(screen.getByTitle('页面选项'))
    fireEvent.click(screen.getByText(/按分节拆为 2 页/))
    await waitFor(() => expect(onEdit).toHaveBeenCalledTimes(1))
    const [ops, changes] = onEdit.mock.calls[0]!
    expect(ops).toMatchObject([
      { op: 'page.update', pageId: 'start', patch: { title: '天气' }, navigation: 'linear' },
      { op: 'page.add', index: 1, page: { title: '风力', path: 'page-2.html' } },
    ])
    expect(changes).toEqual([
      { path: 'index.html', before: source, after: '<main><section><h2>天气</h2>晴天</section></main>' },
      { path: 'page-2.html', after: '<main><section><h2>风力</h2><img src="wind.png"></section></main>' },
    ])
  } finally { window.close() }
})

it('does not cut away sections of a document embedded on another page', () => {
  const project = modelToProjectData(createGlxModel({ title: '展览', files: {
    'index.html': Buffer.from('<section><h2>A</h2></section><section><h2>B</h2></section>'),
    'viewer.html': Buffer.from('<iframe src="index.html"></iframe>'),
  } }))
  const first = project.deck.pages[0]!
  project.deck.pages.push({ ...first, id: 'viewer', path: 'viewer.html', title: '展览预览' })
  render(<GlxPageRail pageId={first.id} project={project} onEdit={vi.fn()} onPage={vi.fn()} onError={vi.fn()} onAdd={vi.fn()} />)
  fireEvent.click(screen.getAllByTitle('页面选项')[0]!)
  expect(screen.getByText(/原件共用 2 处/)).toBeVisible()
  expect(screen.queryByText(/按分节拆为/)).toBeNull()
})

it('keeps authored navigation by default and lets the author toggle reader turns in a multipage project', async () => {
  const session = new ProjectEditSession(modelToProjectData(createGlxModel({ title: '阅读', files: {
    'index.html': Buffer.from('<h1>起点</h1>'),
  } })))
  const pageId = session.snapshot().deck.pages[0].id
  const onEdit: RailEdit = async operations => {
    session.edit({ operationId: 'edit-' + session.revision, expectedRevision: session.revision, operations })
  }
  const rail = () => <GlxPageRail {...{ pageId, project: session.snapshot(), onEdit, onPage: vi.fn(), onError: vi.fn() }}
    onAdd={async () => {}} />
  const { rerender } = render(rail())
  fireEvent.click(screen.getByTitle('章节与页序'))
  expect(screen.queryByLabelText('读者翻页')).toBeNull()
  await onEdit([{ op: 'page.duplicate', pageId, newPageId: 'p2', path: 'next.html' }])
  rerender(rail())
  const controls = () => readerNavigation(session.snapshot(), ['起点', '终点']).controls
  expect(screen.getByLabelText('读者翻页')).not.toBeChecked()
  expect(controls()).not.toContain('下一页')
  fireEvent.click(screen.getByLabelText('读者翻页'))
  await waitFor(() => expect(screen.getByLabelText('读者翻页')).toBeEnabled())
  rerender(rail())
  expect(screen.getByLabelText('读者翻页')).toBeChecked()
  expect(controls()).toContain('上一页')
  expect(controls()).toContain('下一页')
  fireEvent.click(screen.getByLabelText('读者翻页'))
  await waitFor(() => expect(controls()).not.toContain('下一页'))
  expect(session.snapshot().deck.navigation).toBe('authored')
})

it('scrolls to the original heading without invoking links, guessing a missing destination or writing the source', async () => {
  const { window, onEdit, onError } = open('<h1>行程</h1><h2>开场</h2><h2 id="walk"><a onclick="throw Error()">散步 &amp; 野餐</a></h2>')
  try {
    const node = window.document.getElementById('walk')!
    const scroll = node.scrollIntoView = vi.fn()
    const click = vi.spyOn(node.querySelector('a')!, 'click')
    const button = screen.getByTitle('滚动至 · 散步 & 野餐')
    fireEvent.click(button)
    expect(scroll).toHaveBeenCalledTimes(1)
    node.remove()
    fireEvent.click(button)
    await waitFor(() => expect(onError).toHaveBeenCalledWith('当前画面没有显示这个标题。'))
    expect(click).not.toHaveBeenCalled()
    expect(onEdit).not.toHaveBeenCalled()
  } finally { window.close() }
})
