import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { readerNavigation } from '../../src/core/delivery/navigation'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { GlxLiveFrame } from '../../src/renderer/glx/GlxLiveFrame'
import { GlxPageRail } from '../../src/renderer/glx/GlxPageRail'
import { GlxSearch } from '../../src/renderer/glx/GlxSearch'
import { locateInnerPage, locateRequestedPage } from '../../src/renderer/glx/glxInnerPages'
import { searchSource } from '../../src/renderer/glx/glxSearchSource'
import type { RailEdit } from '../../src/renderer/glx/glxPageOperations'
import { glxEditorBridgeScript } from '../../src/shared/html/v2/glxEditorBridge'
import { applyProgramRouteEdit, inspectProgramRoutes } from '../../src/shared/html/programRoutes'
import { canPresentPages } from '../../src/core/v2/pageDemo'
import { independentHtmlPages } from '../../src/shared/html/independentHtmlSlides'
import { htmlPanelNavigation } from '../../src/shared/html/v2/htmlPanelNavigation'

afterEach(cleanup)

function open(source: string) {
  const path = 'index.html'
  const project = modelToProjectData(createGlxModel({ title: '原稿', files: { [path]: Buffer.from(source) } }))
  const pageId = project.deck.pages[0].id
  const session = new ProjectEditSession(project)
  const onEdit = vi.fn<RailEdit>(async (operations, changes) => {
    // Independent splitting supplies a separate file batch, asserted at the
    // callback boundary. Shared views are ordinary project operations.
    if (!changes) session.edit({ operationId: 'edit-' + session.revision, expectedRevision: session.revision, operations })
  })
  const onError = vi.fn(), onPage = vi.fn()
  function Rail() {
    const [current, select] = useState(pageId)
    const [snapshot, update] = useState(project)
    return <GlxPageRail project={snapshot} pageId={current} onError={onError} onAdd={async () => {}}
      onPage={id => { onPage(id); select(id) }}
      onEdit={async (...args) => { await onEdit(...args); update(session.snapshot()) }}
      onInnerPage={target => locateInnerPage(container, source, target, onError)} />
  }
  const { container } = render(<div className="glx-workspace">
    <div className="glx-page-session"><div className="glx-surface-page" data-page-id={pageId} data-source-path={path}><div className="glx-surface-original">
      <GlxLiveFrame {...{ path, pageId, project, source, onError }} url="about:blank" revision={0} active playing={false} />
    </div></div></div>
    <Rail />
  </div>)
  const frame = container.querySelector('iframe')!
  fireEvent.load(frame)
  // jsdom does not deliver real cross-frame messages. Relay only the transport,
  // keeping the actual editor bridge and the work's own script in another window.
  let content = source
  const setup = glxEditorBridgeScript(source, false, undefined, value => { content = value })
  const { window } = new JSDOM(content, { runScripts: 'dangerously' })
  window.eval(setup)
  const sent = vi.fn()
  vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation((data, options) => {
    // Reading the cursor to refresh the page highlight is not a navigation.
    if (data?.type !== 'glx.edit.page.current') sent(data)
    window.dispatchEvent(new window.MessageEvent('message', { data, source: window.parent, ports: options?.transfer as MessagePort[] }))
  })
  async function expand(count: number) {
    fireEvent.click(screen.getByTitle('页面选项'))
    fireEvent.click(screen.getByText('展开为 ' + count + ' 个页面'))
    await waitFor(() => expect(container.querySelectorAll('.glx-rail-page')).toHaveLength(count))
    expect(session.snapshot().files[path]).toBe(source)
    expect(onEdit).toHaveBeenCalledOnce()
    expect(screen.queryByTitle('本页内容')).toBeNull()
    expect(screen.queryByText('管理内页')).toBeNull()
    onEdit.mockClear()
  }
  return { window, sent, onEdit, onError, onPage, container, pageId, frame, project, session, expand }
}

it('uses the private menu and rendered list without advancing an answer or exposing a reader setter', async () => {
  const source = `<main></main><nav></nav><script>(() => {
    let pos=0; const hints=['甲','乙','丙'], tabs=['首幕','末幕'], shared=[{ x:'共用内容' }], cards=[{ name:'纸飞机' }]
    const panels=[() => shared.map(v => v.x).join(''),
      () => shared.map(v => v.x).join('') + cards.map(v => v.name).join('')]
    function move(n) { pos=n; draw() }
    function draw() {
      document.querySelector('main').innerHTML=panels[pos]()
      document.querySelector('nav').innerHTML=tabs.map((name,i)=>i===pos ? '<b>'+name+'</b>' : name).join('')
    }
    document.onkeydown=()=>move(pos+1)
    draw()
  })()</script>`
  const routes = inspectProgramRoutes(source)!
  expect(routes.pages.map(p => p.title)).toEqual(['首幕','末幕'])
  expect(canPresentPages(routes)).toBe(false)
  expect(applyProgramRouteEdit(source, { kind:'field', id:routes.pages[1].id, key:'label', value:'第二幕' }))
    .toBe(source.replace("'末幕'", '"第二幕"'))
  expect(inspectProgramRoutes(source.replace('pos=n;', 'pos=n+1;'))?.previewBinding).toBeUndefined()
  expect(inspectProgramRoutes(source.replace('panels[pos]()', 'hints[pos]'))?.previewBinding).toBeUndefined()
  const fields = searchSource('index.html', source, new Set()).fields
  expect(fields.find(f => f.value === '共用内容')?.innerPage).toBeUndefined()
  const field = fields.find(f => f.value === '纸飞机')!
  expect(field.innerPage).toEqual({ index:1 })
  const { window, onEdit, onError, container, pageId, session, expand } = open(source)
  try {
    expect(window.move).toBeUndefined()
    locateRequestedPage(container, pageId, 'index.html', source, field.innerPage!, onError)
    expect(window.document.querySelector('main')?.textContent).toBe('共用内容纸飞机')
    expect(onEdit).not.toHaveBeenCalled()
    await expand(2)
    for (const page of ['首幕', '末幕']) {
      fireEvent.click(screen.getByTitle(page))
      expect(screen.getByTitle(page)).toHaveAttribute('aria-current', 'page')
      expect(screen.getByTitle('复制页面')).toBeEnabled()
      expect(screen.getByTitle('删除页面')).toBeEnabled()
    }
    expect(onEdit).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTitle('复制页面'))
    await waitFor(() => expect(screen.getByTitle('末幕 副本')).toHaveAttribute('aria-current', 'page'))
    expect(onEdit).toHaveBeenCalledOnce()
    const result = session.snapshot()
    expect(Object.keys(result.files)).toEqual(['index.html'])
    const after = result.files['index.html'] as string
    expect(inspectProgramRoutes(after)?.pages.map(page => page.title)).toEqual(['首幕','末幕','末幕 副本'])
    expect(onError).not.toHaveBeenCalled()
  } finally { window.close() }
})

it('uses source positions for the matching section, including named regions and repeated text', async () => {
  const source = '<h1>序言</h1><section><h2>甲组</h2><p>再试</p></section><article aria-label="乙组"><p>再试</p></article>'
  const { window, sent, onEdit, onError, container, pageId } = open(source)
  try {
    const scroll = window.document.querySelector('article')!.scrollIntoView = vi.fn()
    const fields = searchSource('index.html', source, new Set()).fields.filter(field => field.value === '再试')
    expect(fields.map(f => f.innerPage)).toMatchObject([{ heading: { title: '甲组' } }, { heading: { title: '乙组' } }])
    locateRequestedPage(container, pageId, 'index.html', source, fields[1].innerPage!, onError)
    expect(scroll).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByTitle('本页内容'))
    fireEvent.click(screen.getByText('定位 · 乙组'))
    expect(scroll).toHaveBeenCalledTimes(2)
    expect(sent).toHaveBeenCalledTimes(2)
    expect(onEdit).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
  } finally { window.close() }
})

it.each(['independent', 'internal'])('locates a search hit in the actual %s program once after switching pages', async name => {
  const source = readFileSync('tests/fixtures/glx-v2/film/' + name + '.html', 'utf8')
  const { window, sent, onEdit, onError, container, pageId, frame, project } = open(source)
  try {
    render(<GlxSearch open project={project} pageId={pageId} revision={0} onEdit={vi.fn()} onClose={vi.fn()}
      onLocate={item => {
        expect(item.innerPage).toEqual({ index: 16 })
        locateRequestedPage(container, item.pageId!, item.path, source, item.innerPage!, onError)
      }} />)
    const value = name === 'independent' ? '亲子占比减少一个百分点' : '现场试算'
    fireEvent.change(screen.getByLabelText('查找工程内容'), { target: { value } })
    const host = container.querySelector<HTMLElement>('.glx-surface-page')!
    host.dataset.pageId = 'previous'
    fireEvent.click(screen.getAllByText('打开内页')[0])
    expect(sent).not.toHaveBeenCalled()
    host.dataset.pageId = pageId
    frame.dataset.editRevision = '3'
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1))
    expect(window.document.querySelector(name === 'independent' ? 'section.on #ratio' : 'section:not([hidden]) #p')).not.toBeNull()
    frame.dataset.editRevision = '4'
    await Promise.resolve()
    expect(sent).toHaveBeenCalledTimes(1)
    expect(onEdit).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
  } finally { window.close() }
})

it('搜索时只展开所选原生弹窗或折叠段落，离开预览恢复原状且不执行按钮', async () => {
  const source = '<details><summary>说明</summary><p>到齐</p></details><dialog id="hint"><p>到齐</p>' +
    '<button onclick="window.chosen=true">确认</button></dialog>'
  const { window, project, pageId, container, onEdit, onError } = open(source)
  try {
    window.HTMLElement.prototype.scrollIntoView = vi.fn()
    const dialog = window.document.querySelector('dialog')!, details = window.document.querySelector('details')!
    render(<GlxSearch open project={project} pageId={pageId} revision={0} onEdit={vi.fn()} onClose={vi.fn()}
      onLocate={item => locateRequestedPage(container, item.pageId!, item.path, source, item.innerPage!, onError)} />)
    fireEvent.change(screen.getByLabelText('查找工程内容'), { target: { value: '到齐' } })
    fireEvent.click(screen.getByText('查看弹窗'))
    expect(dialog.open).toBe(true)
    expect(details.open).toBe(false)
    fireEvent.click(screen.getByText('展开段落'))
    expect(dialog.open).toBe(false)
    expect(details.open).toBe(true)
    window.dispatchEvent(new window.MessageEvent('message', { source: window.parent,
      data: { type:'glx.edit.control', playing:true, editable:false } }))
    expect(details.open).toBe(false)
    expect(window.chosen).toBeUndefined()
    expect(onEdit).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
  } finally { window.close() }
})

it('follows the mounted tab state and scrolls its current rows without answering or playing anything', async () => {
  const { window, onEdit, onError } = open(`<nav role="tablist">
    <button role="tab" aria-selected="true">白天</button><button role="tab" aria-selected="false">夜晚</button>
    </nav><main></main><input id="answer"><script>
    let visits = 0, plays = 0
    const tabs = document.querySelectorAll('[role=tab]')
    function display(tab) {
      visits++
      tabs.forEach(t => t.setAttribute('aria-selected', String(tab === t)))
      document.querySelector('main').innerHTML = [1, 2].map(i =>
        '<article onclick="plays++"><button aria-label="' + tab.textContent + i + '">播</button></article>').join('')
    }
    tabs.forEach(tab => tab.onclick = () => setTimeout(() => display(tab), 60))
    display(tabs[0])
    </script>`)
  try {
    const answer = window.document.querySelector<HTMLInputElement>('#answer')!
    answer.value = '保留'
    fireEvent.click(await screen.findByTitle('本页内容'))
    const next = await screen.findByTitle('打开原页签 · 夜晚')
    expect(screen.getByTitle('打开原页签 · 白天')).toHaveAttribute('aria-current', 'page')
    fireEvent.click(next)
    const second = await screen.findByTitle('滚动至 · 夜晚2')
    expect(screen.queryByTitle('滚动至 · 白天2')).toBeNull()
    const scroll = window.document.querySelectorAll('article')[1]!.scrollIntoView = vi.fn()
    fireEvent.click(second)
    expect(scroll).toHaveBeenCalledOnce()
    fireEvent.click(next)
    expect(window.eval('visits')).toBe(2)
    expect(window.eval('plays')).toBe(0)
    expect(answer.value).toBe('保留')
    expect(onEdit).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
  } finally { window.close() }
})

it('never offers answer buttons, hidden branches or a form submission as a tab', () => {
  const doc = document.implementation.createHTMLDocument()
  doc.body.innerHTML = `<nav><button class="active">A</button><button>B</button></nav>
    <form><nav><button class="tab active">确认</button><button class="tab">提交</button></nav></form>
    <h1>作答</h1><section aria-hidden="true"><h2>答案</h2></section><h2 hidden>下一题</h2>`
  expect(htmlPanelNavigation(doc).read()).toEqual([{ kind: 'heading', title: '作答' }])
  doc.body.innerHTML = '<section class="active">A</section><section>B</section>'
  const choose = vi.fn()
  expect(htmlPanelNavigation(doc).turn('section', 1, 2, choose)).toBe(false)
  expect(choose).not.toHaveBeenCalled()
  doc.body.innerHTML = '<h2>背景页</h2><div role="dialog" aria-modal="true"><h2>当前活动</h2></div>'
  expect(htmlPanelNavigation(doc).read()).toEqual([{ kind: 'heading', title: '当前活动' }])
})

it('keeps shared state and verifies the resulting visible slide, including a silently refused turn', async () => {
  const source = `<section class="frame"><h2>起点</h2><input></section><section class="frame" hidden><h2>中途</h2></section>
    <section class="frame" hidden><h2>结尾</h2></section>
    <script>const slides = Array.from(document.querySelectorAll('section.frame'))
    let current = 0, turns = 0
    function turn(next) {
      turns++
      if (next === 2) return
      current = next
      slides.forEach((s,i) => { s.hidden = i !== next })
    }
    function more(){ turn(current + 1) }</script>`
  const { window, onEdit, onError } = open(source)
  try {
    const input = window.document.querySelector('input')!
    input.value = '原有进度'
    fireEvent.click(screen.getByTitle('本页内容'))
    fireEvent.click(screen.getByTitle('按原程序翻页 · 中途'))
    expect(window.document.querySelector('section:not([hidden]) h2')!.textContent).toBe('中途')
    fireEvent.click(screen.getByTitle('按原程序翻页 · 结尾'))
    await waitFor(() => expect(onError).toHaveBeenCalledOnce(), { timeout: 2000 })
    expect(window.eval('turns')).toBe(2)
    fireEvent.click(screen.getByTitle('按原程序翻页 · 起点'))
    expect(window.document.querySelector('section:not([hidden]) input')).toHaveValue('原有进度')
    expect(onEdit).not.toHaveBeenCalled()
  } finally { window.close() }
})

it.each([
  's.setAttribute("aria-hidden", String(i !== current))',
  's.style.display = i === current ? "grid" : "none"',
  's.classList.toggle("active", i === current)',
])('recognizes the actual script cursor and visibility mutation %s', change => {
  const source = `<section><h2>甲</h2></section><section><h2>乙</h2></section>
    <script>let current = 0
    function move(next) { current = next; document.querySelectorAll('section').forEach((s,i) => { ${change} }) }
    function advance(){ move(current + 1) }</script>`
  expect(inspectProgramRoutes(source)).toMatchObject({ previewFunction: 'move', previewSelector: 'section' })
  expect(inspectProgramRoutes(source.replace('move(current + 1)', 'move(1)'))).toBeUndefined()
  expect(independentHtmlPages(source)).toBeUndefined()
})

it('retains a common masthead and theme on printed chapters, keeping interdependent views intact', () => {
  const source = `<style>@media print{section{break-after:page}}</style>
    <header>共同标题</header><main><section><h2>雨</h2></section>
    <section id="mountain"><h2>山</h2></section></main><footer>共同页脚</footer>`
  const parts = independentHtmlPages(source)!
  expect(parts.map(p => p.title)).toEqual(['雨', '山'])
  expect(parts[1].html).not.toContain('<h2>雨')
  expect(parts[1].html).toContain('<header>共同标题</header>')
  expect(parts[0].html).toContain('<footer>共同页脚</footer>')
  expect(parts[1].html).toContain('@media print')
  expect(independentHtmlPages(source.replace('共同标题', '<a href="#mountain">山</a>'))).toBeUndefined()
  expect(independentHtmlPages(source.replace('共同页脚', '<audio controls>'))).toBeUndefined()
})

it('locates an interactive slide directly and moves it in its original program with one source edit', async () => {
  const source = readFileSync('tests/fixtures/glx-v2/film/independent.html', 'utf8')
  const { window, sent, onEdit, onError, onPage, expand, session } = open(source)
  try {
    fireEvent.click(screen.getByTitle('本页内容'))
    fireEvent.click(screen.getByTitle('按原程序翻页 · 下季亲子占多少？报个整数试试'))
    expect(window.document.querySelector('section.on')?.id).toBe('lab')
    expect(onPage).not.toHaveBeenCalled()
    expect(onEdit).not.toHaveBeenCalled()
    const input = window.document.querySelector<HTMLInputElement>('#ratio')!
    input.value = '40'
    input.dispatchEvent(new window.Event('input'))
    fireEvent.click(screen.getByTitle('按原程序翻页 · 空椅子坐满了吗？'))
    expect(input.value).toBe('40')
    await expand(22)
    const lab = session.snapshot().deck.pages[16]
    fireEvent.click(screen.getByTitle('下季亲子占多少？报个整数试试'))
    expect(onPage).toHaveBeenCalledExactlyOnceWith(lab.id)
    fireEvent.click(screen.getByTitle('上移页面'))
    await waitFor(() => expect(onEdit).toHaveBeenCalledTimes(1))
    expect(onEdit).toHaveBeenCalledWith([{ op: 'page.move', pageId: lab.id, index: 15 }])
    expect(session.snapshot().deck.pages[15]).toMatchObject({ id: lab.id, view: { index: 15 } })
    const next = session.snapshot().files['index.html'] as string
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
  const { window, sent, onEdit, onError, onPage, expand, session } = open(source)
  try {
    fireEvent.click(screen.getByTitle('本页内容'))
    fireEvent.click(screen.getByTitle('按原程序翻页 · 现场试算'))
    expect(window.document.querySelector('section:not([hidden]) #p')).not.toBeNull()
    await expand(22)
    const lab = session.snapshot().deck.pages[16]
    fireEvent.click(screen.getByTitle('现场试算'))
    expect(onPage).toHaveBeenCalledExactlyOnceWith(lab.id)
    fireEvent.click(screen.getByTitle('上移页面'))
    await waitFor(() => expect(onEdit).toHaveBeenCalledTimes(1))
    expect(onEdit).toHaveBeenCalledWith([{ op: 'page.move', pageId: lab.id, index: 15 }])
    expect(session.snapshot().deck.pages[15]).toMatchObject({ id: lab.id, view: { index: 15 } })
    const reopened = new JSDOM(session.snapshot().files['index.html'] as string, { runScripts: 'dangerously' })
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
    fireEvent.click(screen.getByTitle('本页内容'))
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
    fireEvent.click(screen.getByTitle('本页内容'))
    expect(screen.queryByText(/附录/)).toBeNull()
    expect(screen.getAllByTitle(/^按原程序翻页 · /)).toHaveLength(3)
    const button = screen.getByTitle('按原程序翻页 · 下篇')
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
  await waitFor(() => expect(screen.getByText('教师台')).toBeEnabled())
  fireEvent.click(screen.getByText('教师台'))
  fireEvent.click(screen.getByLabelText('默认收起'))
  fireEvent.click(screen.getByLabelText('全稿显示'))
  fireEvent.click(screen.getByLabelText(/^2 · /))
  fireEvent.change(screen.getByLabelText('教师台样式'),{target:{value:'blue'}})
  fireEvent.click(screen.getByText('应用'))
  await waitFor(()=>expect(session.snapshot().deck.teacher).toMatchObject({theme:'blue',collapsed:true,pages:[pageId]}))
  expect(session.snapshot().deck.navigation).toBe('authored')
})

it('scrolls to the original heading without invoking links, guessing a missing destination or writing the source', async () => {
  const { window, onEdit, onError } = open('<h1>行程</h1><h2>开场</h2><h2 id="walk"><a onclick="throw Error()">散步 &amp; 野餐</a></h2>')
  try {
    const node = window.document.getElementById('walk')!
    const scroll = node.scrollIntoView = vi.fn()
    const click = vi.spyOn(node.querySelector('a')!, 'click')
    fireEvent.click(screen.getByTitle('本页内容'))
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
