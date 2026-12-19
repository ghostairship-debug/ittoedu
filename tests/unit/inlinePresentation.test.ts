import { expect, it } from 'vitest'
import { workflowTaskIdentity } from '../../src/core/tools/WorkflowIntent'
import { inlineProgramStart, resolveWorkflowDefinition, workflowInputSchema } from '../../src/core/tools/WorkflowTools'
import { createWorkflow, resolveWorkflowInput } from '../../src/main/workbench/execution/workflowGraph'
import { bindPresentationNavigation, pageFromHtml } from '../../src/shared/html/presentationScriptPages'

const create = '讲演/雨量.glx'
const start = (html: string | string[]) => ({ action: 'start', program: { create, html, finish: true } })
const graph = (html: string | string[]) => createWorkflow(resolveWorkflowDefinition(start(html))!).definition.nodes

it('uses one host batch for independent HTML pages including an interactive middle page, then saves that project', () => {
  const html = ['<h1>雨量</h1>', '<button>增加</button><script>const x = { "$ref": "one" }</script>', '<h2>小结</h2>']
  expect(inlineProgramStart.parse(start(html))).toEqual(workflowInputSchema.parse(start(html)))
  const id = workflowTaskIdentity(create), nodes = graph(html)
  expect(nodes.map(node => node.id)).toEqual([id + ':create-slides', id + ':slides', id + ':save-slides'])
  const [creation, assembly, save] = nodes
  expect(creation).toMatchObject({ kind: 'tool', call: { name: 'file.create', input: { name: '雨量.glx', path: '讲演' } } })
  const output = (node: string) => node === creation!.id ? { kind: 'read', data: {
    target: 'opened', course: { surfaces: [{ path: 'pages/空白页.json' }] },
  } } : undefined
  if (assembly?.kind !== 'tool' || save?.kind !== 'tool') throw Error('Expected host operations')
  expect(assembly.call.name).toBe('project.apply')
  expect(resolveWorkflowInput(assembly.call.input, output)).toEqual({ project: 'opened', path: 'pages', intent: 'surface.add',
    firstPage: 'pages/空白页.json', pages: html.map(content => ({ kind: 'slide', content })) })
  expect(save).toMatchObject({ needs: [assembly.id], call: { name: 'file.save' } })
  expect(resolveWorkflowInput(save.call.input, output)).toEqual({ target: 'opened' })
  expect(graph([html[0]!])[1]).toMatchObject({ call: { input: { intent: 'surface.add' } } })
  for (const invalid of [[], ['  '], ['<h1>雨量</h1>', '']]) expect(inlineProgramStart.safeParse(start(invalid)).success).toBe(false)
})

it('keeps the authored shell, responsive styles, nested sections and media on each independent slide', () => {
  const open = '<!doctype html><html><head><style>@media(max-width:600px){h1{font-size:2rem}}</style></head><body><div class="reveal"><main class="slides">'
  const close = '</main></div></body></html>'
  const first = '<section><h1>封面</h1><section>同一页内部区域</section></section>'
  const shared = '<style>img{max-width:100%}</style>'
  const last = '<section><h1>图例</h1><img src="水量.png"><svg><path id="dot"/><use href="#dot"/></svg></section>'
  expect(graph(open + first + shared + last + close)[1]).toMatchObject({ call: { input: { intent: 'surface.add', pages: [
    { content: open + first + shared + close }, { content: open + shared + last + close },
  ] } } })
  expect(graph('<style>article{break-after:page;display:grid}</style><article>开场</article><article>收束</article>')[1])
    .toMatchObject({ call: { input: { intent: 'surface.add' } } })
})

it('names the four rain lesson pages from the leading styled title rather than a later card or exercise', () => {
  const pages = [
    ['一场雨去了哪里？', ''],
    ['水循环：两步看懂', '<article class="card"><h2>蒸发 → 凝结</h2></article>'],
    ['小测：水洼变小的水去了哪？', '<div class="prompt"><h2>晴天时，校园水洼逐渐变小，主要是因为水……</h2></div>'],
    ['追踪一滴雨', '<article class="sheet"><h2>观察记录　日期：________　天气：________</h2></article>'],
  ] as const
  for (const [index, [title, detail]] of pages.entries()) {
    const html = `<main class="slide"><div class="tag">七年级</div><div class="title">${title}</div><section>${detail}</section></main>`
    expect(pageFromHtml(html, '', index, pages.length, [], 'inline').title).toBe(title)
  }
  const html = '<div class="card title">局部小标题</div><h1>雨 &amp; <em>雪</em></h1>'
  expect(pageFromHtml(html, '', 0, 1, [], 'inline').title).toBe('雨 & 雪')
  expect(pageFromHtml(html, '自定名称', 0, 1, [], 'inline').title).toBe('自定名称')
  expect(pageFromHtml('<div class="subtitle">副题</div><div class="title"></div><h2>记录</h2>', '', 0, 1, [], 'inline').title).toBe('记录')
})

it('uses the document title for a page without a heading and binds its reveal and destination after page allocation', () => {
  const html = '<title>雨 &amp; 雪</title><p aria-label="雪量" data-guoling-reveal="显色">10 毫米</p><button data-guoling-nav="page-2">看详情</button>'
  const page = pageFromHtml(html, '', 0, 2, [], 'inline')
  expect(page).toMatchObject({ title: '雨 & 雪', reveals: [{ title: '显色', show: ['雪量'] }] })
  expect(bindPresentationNavigation(page, ['first', 'second'])).toContain('data-guoling-nav="scene.go" data-guoling-page-id="second"')
})

it.each([
  '<article class="slide">开场</article><article class="slide">收束</article>',
  '<style>@media print{article{break-before:page}}.appendix article{break-after:page}</style><article>甲</article><article>乙</article>',
  '<main class="slides"><section>左栏</section><section>右栏</section></main>',
  '<main style="display:flex"><section><h1>左栏</h1></section><section><h1>右栏</h1></section></main>',
  '<style>@media(min-width:500px){main.slides{display:grid;grid-template-columns:1fr 1fr}}</style><main class="slides"><section><h1>左</h1></section><section><h1>右</h1></section></main>',
  '<main><section>左栏</section><section>右栏</section></main>',
  '<main class="slides"><section>左栏</section><section>右栏</section></main><script>document.querySelectorAll("section")</script>',
  '<div class="slide"><button onclick="other.hidden=false">下一段</button></div><div class="slide" id="other">结果</div>',
  '<main class="slides"><section><a href="#detail">查看</a></section><section id="detail">说明</section></main>',
  '<main class="slides"><section><label for="opt">选择</label></section><section><input type="checkbox" id="opt"></section></main>',
  '<main class="slides"><section><svg><defs><linearGradient id="paint"/></defs></svg></section><section><svg><rect fill="url(#paint)"/></svg></section></main>',
  '<style>.slide:nth-child(2){color:green}</style><div class="slide">甲</div><div class="slide">乙</div>',
  '<main class="slides"><section>第一栏</section><section hidden>侧栏</section></main>',
  '<aside>目录</aside><main class="slides"><section>甲</section><section>乙</section></main>',
])('leaves continuous or interdependent content in one program (%#)', html => {
  expect(graph(html)[1]).toMatchObject({ call: { input: { intent: 'program.set', content: html } } })
})
