// @vitest-environment node
import { JSDOM } from 'jsdom'
import { launchTestChromium } from '../../helpers/launchTestChromium'
import { expect, it } from 'vitest'
import { compileDelivery, safeTransformOptions } from '../../../src/core/delivery'
import { previewNavigation } from '../../../src/core/delivery/navigation'
import { resolveGlxNavigation } from '../../../src/renderer/glx/glxNavigation'
import {
  buildToc, parseProject, parseProjectDocuments, serializeProjectDocuments, type ProjectData,
} from '../../../src/core/v2/guolingProject'
import {
  chapterOperations, ProjectEditSession, projectEditInputSchema, type ProjectEditInput,
} from '../../../src/core/v2/projectEdit'

type Operations = ProjectEditInput['operations']
const size = { width: 1024, height: 768 }
const frame = { x: 80, y: 48, w: 128, h: 96, z: 1 }
const viewport = { x: 20, y: 30, w: 256, h: 192 }
const layout: Operations = [
  { op: 'block.place', block: { id: 'card', pageId: 'b', path: 'card.html', frame } },
  { op: 'camera.add', camera: { id: 'card-view', pageId: 'b', name: '看卡片', blockId: 'card' } },
  { op: 'camera.add', camera: { id: 'overview', pageId: 'a', name: '起点', viewport } },
  { op: 'camera.update', cameraId: 'overview', index: 0, patch: { name: '总览' } },
  { op: 'state.add', state: { id: 'open', pageId: 'b', name: '展开', visibleBlockIds: ['card'] } },
  { op: 'state.add', state: { id: 'closed', pageId: 'b', name: '收起', initial: true, visibleBlockIds: [] } },
]

function project(): ProjectData {
  const pages = ['a', 'b', 'c', 'd', 'e'].map((id, i) => ({
    id, path: id + '.html', title: '页 ' + id, ...size,
    chapterPath: [['上', '导读'], ['上', '示例'], ['上', '示例'], ['下', '练习'], ['下', '总结']][i],
  }))
  return parseProject({
    manifest: { schemaVersion: 2, projectId: 'reader', title: '读者导航', entry: 'a.html' },
    deck: { pages, toc: buildToc(pages) }, canvas: { blocks: [], cameras: [], states: [] }, bindings: { links: [] },
    files: { ...Object.fromEntries(pages.map(p => [p.path, '<h1>' + p.title + '</h1>'])),
      'card.html': '<button>唯一的卡片原件</button>', 'last.html': '结语' },
  })
}

function edit(session: ProjectEditSession, operations: Operations) {
  return session.edit({ operationId: 'edit-' + session.revision, expectedRevision: session.revision, operations })
}

it('以一批 page 操作搬整棵子树，改名、解散、聚合、跨章移动后清除空章，各步一次撤销', () => {
  const session = new ProjectEditSession(project())
  const snapshots: ProjectData[] = []
  function change(action: Parameters<typeof chapterOperations>[1], order: string) {
    const before = session.snapshot()
    snapshots.push(before)
    edit(session, chapterOperations(before.deck, action))
    const { deck } = session.snapshot()
    expect(deck.pages.map(p => p.id).join('')).toBe(order)
    expect(deck.toc).toEqual(buildToc(deck.pages))
    return deck.toc
  }
  expect(() => chapterOperations(project().deck, { type: 'move', at: [0], parent: [0, 1], index: 0 })).toThrow()
  const moved = change({ type: 'move', at: [0], parent: [1], index: 1 }, 'dabce')
  expect(moved).toEqual([{ chapter: '下', pageIds: [], children: [
    { chapter: '练习', pageIds: ['d'] },
    { chapter: '上', pageIds: [], children: [
      { chapter: '导读', pageIds: ['a'] }, { chapter: '示例', pageIds: ['b', 'c'] },
    ] },
    { chapter: '总结', pageIds: ['e'] },
  ] }])
  expect(change({ type: 'rename', at: [0, 1], name: '附录' }, 'dabce')[0].children?.[1].chapter).toBe('附录')
  const children = change({ type: 'remove', at: [0, 1] }, 'dabce')[0].children!
  expect(children.map(c => c.chapter)).toEqual(['练习', '导读', '示例', '总结'])
  expect(change({ type: 'add', path: ['合卷'], pageIds: ['e', 'd'] }, 'edabc')[0])
    .toMatchObject({ chapter: '合卷', pageIds: ['e', 'd'] })
  snapshots.push(session.snapshot())
  edit(session, [{ op: 'page.move', pageId: 'a', index: 0, chapterPath: ['合卷'] }])
  expect(session.snapshot().deck.toc).toEqual([
    { chapter: '合卷', pageIds: ['a', 'e', 'd'] },
    { chapter: '下', pageIds: [], children: [{ chapter: '示例', pageIds: ['b', 'c'] }] },
  ])
  for (const snapshot of snapshots.reverse()) {
    expect(session.undo()).toBe(true)
    expect(session.snapshot()).toEqual(snapshot)
  }
  expect(session.undoDepth).toBe(0)
})

it('复制独立页重定位块、命名状态和两种镜头，删除联动清理，重复提交不多写一次', () => {
  const session = new ProjectEditSession(project())
  const operations: Operations = [
    ...layout,
    { op: 'page.add', page: { id: 'end', title: '结语', path: 'last.html', ...size } },
    { op: 'page.update', pageId: 'b', patch: { nextPageId: 'end' } },
    { op: 'camera.add', camera: { id: 'region', pageId: 'b', name: '区域', viewport } },
    { op: 'page.duplicate', pageId: 'b', newPageId: 'copy', path: 'copy.html' },
  ]
  const request = { operationId: 'batch', expectedRevision: 0, operations }
  const receipt = session.edit(request)
  expect(session.edit(request)).toEqual(receipt)
  expect(session.undoDepth).toBe(1)
  const copy = session.snapshot()
  expect(copy.deck.pages[2]).toMatchObject({ id: 'copy', path: 'copy.html', nextPageId: 'end' })
  expect(copy.files['copy.html']).toBe(copy.files['b.html'])
  expect(copy.canvas.cameras.filter(c => c.pageId === 'copy')).toMatchObject([
    { id: 'copy:card-view', blockId: 'copy:card' }, { id: 'copy:region', viewport },
  ])
  expect(copy.canvas.states.find(s => s.id === 'copy:open')?.visibleBlockIds).toEqual(['copy:card'])
  const metadata = serializeProjectDocuments(copy)
  expect(Object.values(metadata).join('')).not.toMatch(/<h1>|唯一的卡片原件|domTextOverrides/)
  expect(parseProjectDocuments(metadata, copy.files)).toEqual(copy)
  edit(session, [
    { op: 'block.remove', blockId: 'card' }, { op: 'page.remove', pageId: 'copy' },
    { op: 'page.remove', pageId: 'end' },
  ])
  const cleaned = session.snapshot()
  expect(cleaned.deck.pages[1].nextPageId).toBeUndefined()
  expect(cleaned.canvas.blocks).toEqual([])
  expect(cleaned.canvas.cameras.map(c => c.id)).toEqual(['overview', 'region'])
  expect(cleaned.canvas.states.map(s => s.visibleBlockIds)).toEqual([[], []])
  expect(session.undo()).toBe(true)
  expect(session.snapshot()).toEqual(copy)
  expect(session.undo()).toBe(true)
  expect(session.snapshot()).toEqual(project())
})

it('直属页和子章混排只产生一个父章，同名分段按目录位置独立改名', () => {
  const session = new ProjectEditSession(project())
  edit(session, [
    { op: 'page.update', pageId: 'b', patch: { chapterPath: ['上'] } },
    { op: 'page.update', pageId: 'c', patch: { chapterPath: ['上', '导读'] } },
  ])
  const { deck } = session.snapshot()
  expect(deck.toc).toHaveLength(2)
  expect(deck.toc[0].children).toEqual([
    { chapter: '导读', pageIds: ['a'] }, { pageIds: ['b'] }, { chapter: '导读', pageIds: ['c'] },
  ])
  const rename = chapterOperations(deck, { type: 'rename', at: [0, 2], name: '回看' })
  edit(session, rename)
  expect(session.snapshot().deck.toc[0].children?.map(c => c.chapter)).toEqual(['导读', undefined, '回看'])
})

it('同批替换唯一页更新入口，跨目录复制继续运行原目录的脚本，撤销恢复原件', async () => {
  const data = project()
  const page = { ...data.deck.pages[0], path: 'pages/a.html' }
  data.deck = { pages: [page], toc: buildToc([page]) }
  data.manifest.entry = page.path
  data.files[page.path] = '<!doctype html><html><head><script src="local.js"></script></head><body>一</body></html>'
  data.files['pages/local.js'] = 'window.originLabel = "原目录"'
  data.files['local.js'] = 'window.originLabel = "同名错误"'
  const session = new ProjectEditSession(data)
  edit(session, [{ op: 'page.remove', pageId: 'a' },
    { op: 'page.add', page: { id: 'new', title: '新入口', path: 'last.html', ...size } }])
  expect(session.snapshot().manifest.entry).toBe('last.html')
  session.undo()
  edit(session, [{ op: 'page.duplicate', pageId: 'a', newPageId: 'copy', path: 'copy.html' }])
  const { window } = await openReader(session.snapshot())
  try {
    expect(window.document.querySelector('[data-page="copy"] iframe')).toBeNull()
    window.reader.go('copy')
    const copy = window.document.querySelector<HTMLIFrameElement>('[data-page="copy"] iframe')!
    const doc = new window.DOMParser().parseFromString(copy.srcdoc, 'text/html')
    expect(doc.querySelector('base[href]')).toBeNull()
    const src = doc.querySelector('script[src]')!.getAttribute('src')!
    const script = decodeURIComponent(src.slice(src.indexOf(',') + 1))
    window.eval(script)
    expect(window.originLabel).toBe('原目录')
  } finally { window.close() }
  expect(session.undo()).toBe(true)
  expect(session.snapshot()).toEqual(data)
})

it('错误目标、双初态、非法镜头及网页内部状态机不会部分提交，过时的调序不能覆盖人工决定', () => {
  const session = new ProjectEditSession(project())
  edit(session, layout)
  const before = session.snapshot()
  const invalid: Operations = [
    { op: 'camera.update', cameraId: 'overview', patch: { blockId: 'card' } },
    { op: 'camera.update', cameraId: 'card-view', patch: { viewport, blockId: 'card' } },
    { op: 'camera.add', camera: { id: 'empty', name: '空', pageId: 'a' } },
    { op: 'state.update', stateId: 'open', patch: { initial: true } },
    { op: 'state.add', state: { id: 'other', name: '串页', pageId: 'a', visibleBlockIds: ['card'] } },
    { op: 'page.update', pageId: 'b', patch: { nextPageId: 'missing' } },
  ]
  for (const op of invalid) {
    expect(() => edit(session, [{ op: 'page.duplicate', pageId: 'a', newPageId: 'tmp', path: 'tmp.html' }, op])).toThrow()
    expect(session.snapshot()).toEqual(before)
    expect(session.revision).toBe(1)
  }
  expect(projectEditInputSchema.safeParse({ expectedRevision: 1, operationId: 'invalid', operations: [
    { op: 'state.update', stateId: 'open', patch: { stateMachine: { animation: 'fly' } } },
  ] }).success).toBe(false)
  edit(session, [{ op: 'page.move', pageId: 'a', index: 2 }])
  expect(() => session.edit({ operationId: 'late', expectedRevision: 1, operations:
    chapterOperations(before.deck, { type: 'move', at: [0], parent: [], index: 1 }) })).toThrow('conflict')
})

async function openReader(data: ProjectData) {
  const result = await compileDelivery(data)
  expect(result.profile).toBe('safe')
  expect(safeTransformOptions).not.toHaveProperty('mangleProps')
  expect(result.html).not.toMatch(/domTextOverrides|source-guoling\.|src[\\/]player|\.guoling[\\/]|\btrial\b|\bworkbook\b/)
  const { window } = new JSDOM(result.html, { runScripts: 'dangerously' })
  const get = (selector: string) => window.document.querySelector<HTMLElement>(selector)!
  return { window, get, click: (selector: string) => get(selector).click(), active: () => get('section[data-page]:not([hidden])') }
}

it('读者上一页和下一页走新顺序，固定跳转仍直达原目标，嵌套目录按实际页序跳转', async () => {
  const session = new ProjectEditSession(project())
  edit(session, [
    { op: 'page.update', pageId: 'a', patch: { nextPageId: 'e' } },
    { op: 'page.move', pageId: 'c', index: 1 },
  ])
  const { window, click, active } = await openReader(session.snapshot())
  try {
    expect(active().dataset.page).toBe('a')
    click('#next')
    expect(active().dataset.page).toBe('c')
    click('#back')
    click('#jump')
    expect(active().dataset.page).toBe('e')
    expect([...window.document.querySelectorAll<HTMLElement>('#toc [data-jump]')].map(b => b.dataset.jump))
      .toEqual(['a', 'c', 'b', 'd', 'e'])
    click('#toc summary')
    click('#toc [data-jump="b"]')
    expect(active().dataset.page).toBe('b')
    window.reader.previous()
    expect(active().dataset.page).toBe('c')
  } finally { window.close() }
})

it('作者自带导航时不加自动按钮，仍按新页序和固定 ID 提供两种调用', async () => {
  const data = project()
  data.deck.navigation = 'authored'
  data.deck.showToc = false
  data.deck.pages[0].nextPageId = 'e'
  const { window, get, active } = await openReader(data)
  try {
    expect(get('nav')).toBeNull()
    window.reader.next()
    expect(active().dataset.page).toBe('b')
    window.reader.previous()
    window.reader.jump()
    expect(active().dataset.page).toBe('e')
  } finally { window.close() }
})

it('读者按序跨页漫游，镜头按视口与块的真实矩形居中，命名状态只改变可见块', async () => {
  const session = new ProjectEditSession(project())
  edit(session, layout)
  const { window, get, click, active } = await openReader(session.snapshot())
  try {
    const card = get('[data-block="card"]')
    expect(card.hidden).toBe(true)
    window.reader.go('b')
    click('[data-state="open"]')
    expect(active().dataset.state).toBe('open')
    expect(card.hidden).toBe(false)
    window.reader.go('a')
    click('#nextCamera')
    expect(active().dataset.camera).toBe('overview')
    expect(active().style.transform.replaceAll(' ', '')).toBe('translate(-80px,-120px)scale(4)')
    click('#nextCamera')
    expect(active().dataset.page).toBe('b')
    expect(active().dataset.camera).toBe('card-view')
    expect(active().style.transform.replaceAll(' ', '')).toBe('translate(-640px,-384px)scale(8)')
    window.dispatchEvent(new window.Event('resize'))
    expect(active().style.transform).toContain('scale(8)')
    click('#previousCamera')
    expect(active().dataset.camera).toBe('overview')
    window.reader.camera('card-view')
    click('[data-state="closed"]')
    expect(card.hidden).toBe(true)
    expect(active().dataset.camera).toBeUndefined()
    expect(active().style.transform).toContain('scale(1)')
  } finally { window.close() }
})

it('无命名状态时，复制页预览与导出按显式跳转的目标页解析镜头', async () => {
  const data = project()
  data.files['b.html'] = '<button data-camera="detail">本页镜头</button>' +
    '<button data-jump="b" data-camera="detail">原页镜头</button>'
  const session = new ProjectEditSession(data)
  edit(session, [
    { op: 'camera.add', camera: { id: 'detail', pageId: 'b', name: '详情', viewport: { x: 0, y: 0, w: size.width, h: size.height } } },
    { op: 'page.duplicate', pageId: 'b', newPageId: 'copy', path: 'copy.html' },
  ])
  const copy = session.snapshot()
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true, viewport: size })
    page.setDefaultTimeout(3000)
    await page.setContent((await compileDelivery(copy)).html)
    await page.evaluate(() => Reflect.get(window, 'reader').go('copy'))
    const buttons = page.frameLocator('[data-page="copy"] iframe')
    const active = page.locator('section:not([hidden])')
    await buttons.getByText('本页镜头').click()
    expect(await active.getAttribute('data-camera')).toBe('copy:detail')
    await buttons.getByText('原页镜头').click()
    expect(await active.getAttribute('data-page')).toBe('b')
    expect(await active.getAttribute('data-camera')).toBe('detail')

    await page.setContent('<iframe sandbox="allow-scripts"></iframe>')
    await page.locator('iframe').evaluate((frame: HTMLIFrameElement, source) => {
      window.onmessage = event => { if (event.source === frame.contentWindow) document.title = event.data.cameraId }
      frame.srcdoc = source
    }, copy.files['copy.html'] + '<script>' + previewNavigation(copy, 'copy') + '</script>')
    for (const [label, pageId, cameraId] of [['本页镜头', 'copy', 'copy:detail'], ['原页镜头', 'b', 'detail']]) {
      await page.evaluate(() => { document.title = '' })
      await page.frameLocator('iframe').getByText(label).click()
      await page.waitForFunction(() => !!document.title)
      expect(resolveGlxNavigation(copy, 'copy', undefined, { cameraId: await page.title() })).toMatchObject({ pageId, cameraId })
    }
  } finally { await browser.close() }
}, 15_000)

it('删除显式初态后启用首个剩余状态，页内普通 data-state 不被读者导航拦截', async () => {
  const session = new ProjectEditSession(project())
  edit(session, layout)
  edit(session, [
    { op: 'state.remove', stateId: 'closed' },
    { op: 'state.update', stateId: 'open', patch: { visibleBlockIds: [] } },
  ])
  const { window, get } = await openReader(session.snapshot())
  try {
    expect(get('[data-page="b"]').dataset.state).toBe('open')
    expect(get('[data-block="card"]').hidden).toBe(true)
    const frame = window.document.querySelector('iframe')!
    frame.dispatchEvent(new window.Event('load'))
    const local = frame.contentDocument!.createElement('button')
    frame.contentDocument!.body.append(local)
    const click = () => local.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }))
    local.dataset.state = 'expanded'
    expect(click()).toBe(true)
    expect(get('[data-page="a"]').hidden).toBe(false)
    local.dataset.state = 'open'
    expect(click()).toBe(false)
    expect(get('[data-page="b"]').hidden).toBe(false)
  } finally { window.close() }
  expect(session.undo()).toBe(true)
  expect(session.snapshot().canvas.states.find(s => s.initial)?.id).toBe('closed')
})

it('普通单页无壳，单章不带目录和未用运行代码；显式启用目录或单页坐标镜头时仍能使用', async () => {
  const data = project()
  data.deck.pages = data.deck.pages.slice(1, 3)
  data.deck.pages.forEach(p => { p.chapterPath = ['唯一章节'] })
  data.deck.toc = buildToc(data.deck.pages)
  data.manifest.entry = 'b.html'
  const unused = /\btoc\b|data-camera|data-state|\.camera\b|\.state\b|nextCamera|\btrial\b|\bworkbook\b/i
  expect((await compileDelivery(data)).html).not.toMatch(unused)
  data.deck.pages.pop()
  data.deck.toc = buildToc(data.deck.pages)
  const plain = (await compileDelivery(data)).html
  expect(plain).not.toMatch(/iframe|<script|window\.reader/)
  const session = new ProjectEditSession(data)
  edit(session, [
    { op: 'page.update', pageId: 'b', patch: {}, showToc: true },
    { op: 'camera.add', camera: { id: 'region', pageId: 'b', name: '局部', viewport } },
  ])
  const { window, get, active } = await openReader(session.snapshot())
  try {
    expect(get('#toc [data-jump="b"]').textContent).toContain('页 b')
    window.reader.camera('region')
    expect(active().dataset.camera).toBe('region')
    expect(window.reader.state).toBeUndefined()
  } finally { window.close() }
})

it('编译属性不残留源路径、原 srcdoc 或编辑值，响应式图片和嵌页一起离线交付', async () => {
  const data = project()
  data.deck.pages = [data.deck.pages[0]]
  data.deck.toc = buildToc(data.deck.pages)
  data.deck.showToc = false
  data.files['a.html'] = `<article data-guoling-source = 'private/author.html' data-guoling-editor=secret id="kept">
    <picture><source srcset="dot.svg 1x, other.svg 2x"><img src=dot.svg alt="实图"></picture>
    <div style="background:url('dot.svg#small')"></div>
    <iframe srcdoc="&lt;!--private comment--&gt;&lt;p&gt;内容&lt;/p&gt;" src="unused.html"></iframe>
    <iframe src='child/index.html'></iframe></article>`
  data.files['dot.svg'] = '<svg id="small"/>'
  data.files['other.svg'] = '<svg id="large"/>'
  data.files['child/index.html'] = '<img src="icon.svg">'
  data.files['child/icon.svg'] = '<svg id="inner"/>'
  const { html } = await compileDelivery(data)
  expect(html).not.toMatch(/private|secret|\.html|\.svg|data-guoling|["']=["']/)
  const { window } = new JSDOM(html)
  try {
    const root = window.document.querySelector('#kept')!
    expect(root.getAttributeNames()).toEqual(['id'])
    expect(root.querySelector('img')!.getAttributeNames()).toEqual(['src', 'alt'])
    expect(root.querySelector('source')!.srcset).toMatch(/^data:image\/svg\+xml;base64,\S+ 1x, data:\S+ 2x$/)
    expect(root.querySelector('div')!.getAttribute('style')).toContain('#small')
    const frames = root.querySelectorAll('iframe')
    expect(frames[0].srcdoc).toBe('<p>内容</p>')
    expect(frames[1].srcdoc).toContain(Buffer.from(data.files['child/icon.svg']).toString('base64'))
  } finally { window.close() }
})

it('读者导出先将旧手改写入可证的源位置，再去掉作者记录，未能物化时保留原稿并报错', async () => {
  const records = { a: { kind: 'text', binding: { kind: 'dom', baseline: '原稿',
    path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0, attributes: { id: 'x' } }] }, overrides: { text: '手改' } } }
  const page = '<body><p id="x">原稿</p></body>' +
    '<script type="application/json" id="cw-html-authoring-records">' + JSON.stringify({ version: 1, records }) + '</script>'
  expect((await compileDelivery(page)).html).toBe('<body><p id="x">手改</p></body>')
  await expect(compileDelivery(page.replace('>原稿<', '>其他改动<'))).rejects.toThrow()
})

it('离线实点：跨目录提取保持原依赖，复制页及共享模块内的状态和镜头只控制本页', async () => {
  const data = project()
  const start = data.deck.pages[1]
  start.path = 'pages/b.html'
  const fragment = '<script src="local.js"></script><button data-state="closed">收起</button>'
  const header = '<base href="./assets/"><button data-state="open">展开</button>' +
    '<button onclick="reader.camera(\'card-view\')">镜头</button>'
  data.files[start.path] = header + fragment
  data.files['pages/assets/local.js'] = 'window.answer=42'
  data.files['modules/local.js'] = 'window.answer=7'
  const session = new ProjectEditSession(data)
  const modulePath = 'modules/quiz.html'
  session.edit({
    operationId: 'share', expectedRevision: 0,
    fileMutations: [{ fromPageId: 'b', modulePath, start: header.length, end: header.length + fragment.length }],
    operations: [
      ...layout,
      ...['a', 'b'].map(pageId => ({ op: 'block.place' as const, block: {
        id: pageId + '-quiz', pageId, path: modulePath, frame: { ...frame, x: 240 },
      } })),
      { op: 'state.update', stateId: 'open', patch: { visibleBlockIds: ['card', 'b-quiz'] } },
      { op: 'page.duplicate', pageId: 'b', newPageId: 'copy', path: 'copy.html' },
    ],
  })
  const copy = session.snapshot()
  const reopened = parseProjectDocuments(serializeProjectDocuments(copy), copy.files)
  const { html } = await compileDelivery(reopened)
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true, viewport: size })
    page.setDefaultTimeout(3000)
    await page.setContent(html)
    await page.locator('#next').click()
    await page.locator('#next').click()
    const active = page.locator('section:not([hidden])')
    const main = active.frameLocator(':scope > iframe')
    await main.locator('[data-state=open]').click()
    expect(await active.getAttribute('data-state')).toBe('copy:open')
    await main.locator('[onclick]').click()
    expect(await active.getAttribute('data-camera')).toBe('copy:card-view')
    await page.locator('#overview').click()
    const quiz = active.frameLocator('[data-block="copy:b-quiz"] iframe')
    expect(await quiz.locator('button').evaluate(() => Reflect.get(window, 'answer'))).toBe(42)
    await quiz.locator('button').click()
    expect(await active.getAttribute('data-state')).toBe('copy:closed')
    expect(await active.getAttribute('data-page')).toBe('copy')
    expect(await page.locator('[data-page=b]').getAttribute('data-state')).toBe('closed')
  } finally { await browser.close() }
}, 15_000)

it('内联事件剥离真正的注释，保留原生作用域、正则、字符串、词法间隔和自动分号', async () => {
  const source = '<!doctype html><body><script>window.data={visibleBlockIds:8};function readKey(key){return Reflect.get(data,key)}</script>' +
    '<button onclick="/*private-note*/this.textContent=event.type+readKey(\'visibleBlockIds\')+\'// &copy=keep\';' +
    'this.title=/a\\/b/.test(\'a/b\')?\'/*literal*/\':\'\'; // remove-this&#10;return/**/false" ' +
    'onmouseup="return /*line-break&#10;*/false">test</button></body>'
  const safe = await compileDelivery(source)
  const enhanced = await compileDelivery(source, { profile: 'enhanced', selfCheck: async () => ({ errors: [], interactionsReady: true }) })
  expect(enhanced.profile).toBe('enhanced')
  expect(enhanced.html).not.toMatch(/private-note|remove-this|line-break/)
  const { window } = new JSDOM(enhanced.html, { runScripts: 'dangerously' })
  try {
    const scripts = window.document.scripts
    expect(safe.html).toContain(scripts[0].outerHTML)
    expect(scripts[1].textContent?.match(/addEventListener/g)).toHaveLength(1)
    expect(scripts[1].textContent?.match(/contentDocument/g)).toHaveLength(1)
    const button = window.document.querySelector('button')!
    const fire = (type: string) => button.dispatchEvent(new window.Event(type, { cancelable: true, bubbles: true }))
    expect(fire('click')).toBe(false)
    expect(button.textContent).toBe('click8// &copy=keep')
    expect(button.title).toBe('/*literal*/')
    expect(fire('mouseup')).toBe(true)
    expect(fire('copy')).toBe(false)
  } finally { window.close() }
})

it('增强档仅压缩内部导航数据，保留公开镜头状态接口和同一份安全回退稿', async () => {
  const session = new ProjectEditSession(project())
  edit(session, layout)
  const data = session.snapshot()
  const safe = await compileDelivery(data)
  expect(safe.html).toContain('visibleBlockIds')
  let checked = ''
  const enhanced = await compileDelivery(data, { profile: 'enhanced', protection: { preventCopy: false }, selfCheck: async html => {
    checked = html
    const { window } = new JSDOM(html, { runScripts: 'dangerously' })
    try {
      const block = window.document.querySelector<HTMLElement>('[data-block="card"]')!
      const wasHidden = block.hidden
      window.reader.state('open')
      window.reader.camera('card-view')
      const focused = !block.hidden && block.parentElement!.dataset.camera === 'card-view'
      window.reader.state('closed')
      return { errors: [], interactionsReady: wasHidden === true && focused && block.hidden === true }
    } finally { window.close() }
  } })
  expect(enhanced.profile, enhanced.diagnostics.join(' ')).toBe('enhanced')
  expect(enhanced.html).toBe(checked)
  expect(checked).not.toMatch(/visibleBlockIds|blockId|selectstart/)
  const failed = await compileDelivery(data, { profile: 'enhanced',
    selfCheck: async () => ({ errors: ['加载失败'], interactionsReady: false }) })
  expect(failed.profile).toBe('safe')
  expect(failed.html).toBe(safe.html)
  expect(failed.diagnostics.join(' ')).toContain('加载失败')
})
