import { expect, it } from 'vitest'
import { bindPresentationNavigation, parsePresentationScriptPages } from '../../src/shared/html/presentationScriptPages'

it('locates isolated script storage reads without dropping the choice or flagging visible lesson text', () => {
  const content = '<button>暂缓</button><script>const vote = localStorage.getItem("vote")</script>'
  const draft = parsePresentationScriptPages(['~~~html', '<code>sessionStorage.clear()</code>', '~~~', '# 初判', '~~~html', content, '~~~'].join('\n'))
  expect(draft.issues).toEqual([{ pageIndex: 1, code: 'isolated-page-storage', message: expect.stringMatching(/初判.*localStorage.*共享程序/) }])
  expect(draft.pages[1]?.content).toBe(content)
})

it('binds only authored navigation attributes in a newly adopted script, keeping the choice gate intact', () => {
  const script = `<script>
    const next = document.getElementById("continue");
    document.getElementById("choose").addEventListener("click", () => { next.disabled = false });
  </script>`
  const html = `<button data-guoling-nav=previous>回看</button><button id="continue" data-guoling-nav='next' disabled>继续</button>${script}`
  const draft = parsePresentationScriptPages(['~~~html', html, '~~~'].join('\n'))
  expect(draft.issues).toBeUndefined()
  expect(bindPresentationNavigation(draft.pages[0]!, ['cover'])).toBe(
    `<button onclick="window.reader?.previous?.();return false">回看</button><button id="continue" onclick="window.reader?.next?.();return false" disabled>继续</button>${script}`)
})

it('leaves custom handlers, unknown actions and nonexistent batch targets with their author', () => {
  const html = `<button data-guoling-nav="next" onclick="go()">自定义</button>
    <button id="back" data-guoling-nav="previous">局部返回</button>
    <script>const back = document.getElementById('back'); back.addEventListener('click', goBack)</script>
    <button data-guoling-nav="page-3">第三页</button>`
  const delegated = `<button data-guoling-nav="next">展开</button><script>
    document.addEventListener('click', e => { if (e.target.dataset.guolingNav === 'next') expand() })
  </script>`
  const draft = parsePresentationScriptPages(['~~~html', html, '~~~', '~~~html', delegated, '~~~'].join('\n'))
  expect(draft.issues).toEqual([{ pageIndex: 0, code: 'unsupported-page-navigation', message: expect.stringContaining('page-3') }])
  expect(draft.pages.map(page => bindPresentationNavigation(page, ['first', 'second']))).toEqual([html, delegated])
})

it('retains the locally handled action while binding its unrelated sibling', () => {
  const html = `<button data-guoling-nav="next">展开</button><button data-guoling-nav="previous">回看</button>
    <script>document.querySelector('[data-guoling-nav="next"]').addEventListener('click', expand)</script>`
  const { pages } = parsePresentationScriptPages(['~~~html', html, '~~~'].join('\n'))
  expect(bindPresentationNavigation(pages[0]!, ['current'])).toBe(html.replace('data-guoling-nav="previous"', 'onclick="window.reader?.previous?.();return false"'))
})

it.each([
  '',
  '<button data-guoling-nav="next" disabled>展开</button>',
  '<input type="hidden" data-guoling-nav="next">',
  '<section hidden><img data-guoling-nav="next"></section>',
  '<body data-guoling-nav="next"></body>',
  '<p data-guoling-reveal="问题"><span data-guoling-nav="next">展开</span></p>',
  '<a href="#detail"><img data-guoling-nav="next"></a>',
  '<a href="#detail" data-guoling-nav="next">目录</a>',
  '<img data-guoling-nav="next" onclick="go()">',
  '<img class="next" data-guoling-nav="next"><script>document.querySelector("img.next").addEventListener("click", go)</script>',
])('keeps content available when there is no independent forward trigger (%#)', control => {
  const source = control + '<p data-guoling-reveal="实验">温度计</p>'
  const { pages } = parsePresentationScriptPages(['~~~html', source, '~~~'].join('\n'))
  const messages: string[] = []
  expect(bindPresentationNavigation(pages[0]!, ['start'], message => messages.push(message))).toBe(source)
  expect(messages).toEqual([expect.stringMatching(/实验.*前进触发/)])
})

it('keeps a previous-only link functional without turning it into a reveal gate', () => {
  const source = '<span data-guoling-nav="previous">回看</span><p data-guoling-reveal="实验">温度计</p>'
  const { pages } = parsePresentationScriptPages(['~~~html', source, '~~~'].join('\n'))
  expect(bindPresentationNavigation(pages[0]!, ['start'])).toBe(
    '<span onclick="window.reader?.previous?.();return false">回看</span><p data-guoling-reveal="实验">温度计</p>')
})

it('does not add a second click to text in an authored destination', () => {
  const source = '<a href="#back"><span data-guoling-nav="next">更多</span></a>'
  const { pages } = parsePresentationScriptPages(['~~~html', source, '~~~'].join('\n'))
  expect(bindPresentationNavigation(pages[0]!, ['start'])).toBe(source)
})

it.each(['button', 'button.cta', '.cta'])('only reserves the first querySelector(%s) match even when it is an ordinary button', selector => {
  const own = '<button class="cta">说明</button>'
  const next = '<button class="cta" data-guoling-nav="next">继续</button>'
  const script = '<script>document.querySelector("' + selector + '").addEventListener("click", showHint)</script>'
  const { pages } = parsePresentationScriptPages(['~~~html', own + next + script, '~~~'].join('\n'))
  expect(bindPresentationNavigation(pages[0]!, ['start'])).toBe(
    own + '<button class="cta" onclick="window.reader?.next?.();return false">继续</button>' + script)
})

it('preserves each matching element of an author-owned querySelectorAll', () => {
  const html = '<button data-guoling-nav="previous">上一个</button><button data-guoling-nav="next">下一个</button>' +
    '<script>document.querySelectorAll("button").forEach(b => b.addEventListener("click", showHint))</script>'
  const { pages } = parsePresentationScriptPages(['~~~html', html, '~~~'].join('\n'))
  expect(bindPresentationNavigation(pages[0]!, ['start'])).toBe(html)
})

it('preserves clicks on compound button selectors without overriding a separately enabled next button', () => {
  const html = `<button class="more" data-guoling-nav="next">展开</button>
    <button id="close" class="action" data-guoling-nav="previous">收起</button>
    <button class="action continue" data-guoling-nav="next" disabled>继续</button>
    <script>
      const next = document.querySelector('button.continue');
      document.querySelector('button.more').addEventListener('click', () => { expand(); next.disabled = false });
      const closeButton = document.querySelector('button#close.action');
      closeButton.onclick = collapse;
    </script>`
  const { pages } = parsePresentationScriptPages(['~~~html', html, '~~~'].join('\n'))
  expect(bindPresentationNavigation(pages[0]!, ['first'])).toBe(html.replace('data-guoling-nav="next" disabled', 'onclick="window.reader?.next?.();return false" disabled'))
})

it('keeps authored markup and reports unsupported button actions on the affected page only', () => {
  const opening = '<button data-guoling-nav="step.next">进场</button>'
  const ending = '<button data-guoling-nav="step.goTo:1">目录</button><button data-guoling-nav="step.previous">上页</button><button data-guoling-nav="course.restart">重新开始</button>'
  const result = parsePresentationScriptPages(['~~~html', opening, '~~~', '# 终稿', '~~~html', ending, '~~~'].join('\n'))
  expect(result.pages.map(page => page.content)).toEqual([opening, ending])
  expect(result.issues).toEqual([{ pageIndex: 1, code: 'unsupported-page-navigation', message: expect.stringMatching(/终稿.*step\.goTo:1.*reader\.restart/) }])
})

it('adopts only top-level html and css fences and preserves the authored page content', () => {
  const html = '<section><img src="素材/水彩.jpg"><h1>屏幕标题</h1></section>'
  const result = parsePresentationScriptPages([
    '# 演讲', '', '~~~css', 'section { display: grid }', '~~~', '',
    '> ~~~html', '> <p>引述示例</p>', '> ~~~', '',
    '~~~text', '# 代码示例的标题', '~~~', '',
    '## 第一幕 · **回望**', '这里是给讲者的演示提示。', '',
    '````html', html, '`````', '',
    '~~~HTML', '<h2>水 &amp; <em>光</em></h2>', '~~~',
    '~~~html', '<img src="figure.svg">', '~~~', '私下为下一段做准备。',
  ].join('\r\n'))
  expect(result).toEqual({
    sharedCss: 'section { display: grid }', pages: [
      { kind: 'slide', title: '第一幕 · 回望', content: html },
      { kind: 'slide', title: '水 & 光', content: '<h2>水 &amp; <em>光</em></h2>' },
      { kind: 'slide', title: '第 3 页', content: '<img src="figure.svg">' },
    ],
  })
})

it('builds ordered native reveal steps only from explicit attributes on actual elements', () => {
  const html = `<!-- <p data-guoling-reveal="忽略"></p> -->
<p data-guoling-reveal="来源" aria-label="证据 A" title="次要名称">原文</p>
<img data-guoling-reveal="聚焦" alt="照片" src="图.png">
<p data-guoling-reveal="来源" title="证据 B">原文</p>
<script>const example = '<p data-guoling-reveal="示例">';</script>`
  expect(parsePresentationScriptPages(`~~~html\n${html}\n~~~`).pages[0]).toMatchObject({
    content: html, reveals: [{ title: '来源', show: ['证据 A', '证据 B'] }, { title: '聚焦', show: ['照片'] }],
  })
})

it.each([
  ['只有讲稿', /没有可采用的页面/],
  ['## 线索\n~~~~html\n<p>证据</p>\n~~~', /线索.*html 围栏未闭合/],
  ['~~~html\n<!-- 仅注解 -->\n~~~', /第 1 页.*没有页面内容/],
])('explains unusable script input at its source (%s)', (source, diagnostic) => {
  expect(() => parsePresentationScriptPages(source)).toThrow(diagnostic)
})

it('binds unnamed elements without requiring extra accessibility labels and reports empty step names', () => {
  const html = [
    '<p data-guoling-reveal="实验">正文</p>',
    '<p data-guoling-reveal aria-label="数据">正文</p>',
    '<p data-guoling-reveal="完成" aria-label="结论">完成</p>',
    '<!-- 尚未闭合',
  ].join('\n')
  const result = parsePresentationScriptPages(`~~~html\n${html}\n~~~`)
  expect(result.pages[0]).toMatchObject({ content: html, reveals: [
    { title: '实验', show: ['实验'] }, { title: '完成', show: ['结论'] },
  ] })
  expect(result.issues).toEqual([
    { pageIndex: 0, message: expect.stringMatching(/第 1 页.*未闭合的注释/) },
    { pageIndex: 0, message: expect.stringMatching(/第 1 页.*步骤名/) },
  ])
})

it('reserves incomplete page positions and keeps speaker notes out of an unclosed final fence', () => {
  const script = [
    '## 第一幕', '~~~html', '<!-- 留空 -->', '~~~',
    '## 第二幕', '~~~html', '<p>完整的画面</p>', '~~~',
    '## 第三幕', '~~~html', '<p>未定</p>', '只供讲者：去取道具。',
  ].join('\n')
  expect(parsePresentationScriptPages(script)).toEqual({
    pages: [
      { kind: 'slide', title: '第一幕' },
      { kind: 'slide', title: '第二幕', content: '<p>完整的画面</p>' },
      { kind: 'slide', title: '第三幕' },
    ],
    issues: [
      { pageIndex: 0, message: expect.stringMatching(/第一幕.*没有页面内容/) },
      { pageIndex: 2, message: expect.stringMatching(/第三幕.*围栏未闭合/) },
    ],
  })
})

it('reports unterminated shared style at script level without consuming it', () => {
  const result = parsePresentationScriptPages('~~~html\n<p>画面</p>\n~~~\n~~~css\np {}\n讲者注记')
  expect(result.sharedCss).toBeUndefined()
  expect(result.pages[0]?.content).toBe('<p>画面</p>')
  expect(result.issues).toEqual([{ message: expect.stringMatching(/css 围栏未闭合/) }])
})
