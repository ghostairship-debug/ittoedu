import { describe, expect, it } from 'vitest'
import { htmlReplyCandidates, mayContainHtmlReply, primaryHtmlReply } from '../../src/shared/html/htmlReplyCandidates'

it('auto-opens the main page but leaves examples and alternatives in the answer', () => {
  const button = '<button onclick="this.remove()">点我</button>'
  const full = '<!doctype html><html><body><h1>标题</h1>' + button + '</body></html>'
  const implicit = '<h1>标题</h1>' + button
  const fence = (source: string) => ['```html', source, '```'].join('\n')
  expect(primaryHtmlReply('请保存为 `index.html`。\n' + fence(full))).toBe(full)
  const explained = '文件里的 `<button>` 可以直接点击。\n' + fence(full) + '\n流程如下。\n```text\n开始 → 结束\n```'
  expect(primaryHtmlReply(explained)).toBe(full)
  expect(primaryHtmlReply('已经做好。例如点击按钮即可切换。参考 https://example.com\n' + fence(full))).toBe(full)
  expect(primaryHtmlReply(fence(implicit) + '\n```css\nbutton {}\n```')).toBe(implicit)
  expect(primaryHtmlReply(implicit)).toBe(implicit)
  expect(primaryHtmlReply(fence(full) + '\n另一个版本\n' + fence(implicit))).toBeUndefined()
  expect(primaryHtmlReply(fence(full).slice(0, -3))).toBeUndefined()
  for (const example of ['<!doctype html><h1>标题</h1>', '<!doctype html><style>h1{color:red}</style><h1>示例</h1>', full]) {
    const reply = '这就是最短示例。\n' + fence(example) + '\n它会显示一级标题。'
    expect(primaryHtmlReply(reply)).toBeUndefined()
    expect(htmlReplyCandidates(reply)).toHaveLength(1)
  }
})

describe('ordinary chat webpage suggestions', () => {
  it('keeps the complete source including line endings, inert script text and comments', () => {
    const source = '\uFEFF  <!DOCTYPE HTML>\r\n<!--注释-->\r\n<HTML lang="zh"><head><TITLE>  温度 &amp; 质量 </TITLE></head>'
      + '<body><h1>不替代页面标题</h1><script>const example = "</html><html><title>样例</title>"; throw Error()</script>'
      + '<textarea></html></textarea><p>🔥</p></body></HTML>\r\n'
    expect(htmlReplyCandidates(source)).toEqual([{ source, title: '温度 & 质量' }])
  })

  it('separates complete documents from surrounding prose and lists every version in order', () => {
    const first = '<!doctype html>\n<html><body><h2>先看 <em>A</em> &amp; B</h2></body></html>'
    const second = '<html><body><canvas></canvas></body></html>'
    expect(htmlReplyCandidates('两种做法，第一份如下。\n' + first + '\n第二份\n' + second + '\n可以任选。'))
      .toEqual([{ source: first, title: '先看 A & B' }, { source: second, title: '网页 2' }])
    expect(htmlReplyCandidates(first + second).map(candidate => candidate.source)).toEqual([first, second])
    expect(htmlReplyCandidates('从 `<html>` 开始，示例如下。\n' + first)).toEqual([{ source: first, title: '先看 A & B' }])
  })

  it('keeps scripts beside a complete body and preserves multiple implicit-shell documents', () => {
    const first = '<!doctype html><body><h2>动态示例</h2></body><script>run()</script>'
    const second = '<!doctype html><h1>静态示例</h1>'
    expect(htmlReplyCandidates(first + '\n' + second)).toEqual([
      { source: first, title: '动态示例' }, { source: second, title: '静态示例' },
    ])
  })

  it('handles independent examples, implicit HTML shells and non-HTML fences without converting Markdown', () => {
    const first = '<style>button{color:red}</style>\r\n<button>试算</button><script>let n=0</script>'
    const second = '<!doctype html><meta charset="utf-8"><h1>答案</h1>'
    const text = ['# 说明', '```html', first, '```', '~~~js', 'const example = "<html><body>示例</body></html>"', '~~~',
      '或用下面这个', '```', second, '```', '结束。'].join('\r\n')
    expect(htmlReplyCandidates(text)).toEqual([{ source: first, title: '网页 1' }, { source: second, title: '答案' }])
    expect(htmlReplyCandidates(first)).toEqual([{ source: first, title: '网页 1' }])
  })

  it.each([
    '', '# 说明\n\n**文字**', '用 `<html><body>内容</body></html>` 作为示例。',
    '<button>试试</button>', '```html\n<p>一句话</p>\n```', '<html><head><title>未完成</title></head><body>',
    '<!-- <html><p>忽略</p></html> -->', '<script>const s = "<html><p>忽略</p></html>"</script>',
    'const example = "<html><body>内容</body></html>"', '```tsx\n<html><body>{children}</body></html>\n```',
    'export default () => <main><h1>示例</h1></main>', '<main className="panel"><h1>{props.label}</h1></main>',
    '<App><Header /><main>内容</main></App>', '<!doctype html><meta charset="utf-8">',
    '<div><ProfileCard user="test" /></div>', '<note><to>Hello</to></note>',
    '## 说明\n<h1>标题</h1>\n<div>段落</div>\n上面是示例。', '```html\n<html><body>尚未提交</body></html>',
  ])('does not suggest isolated tags, prose, unfinished replies or program text (%s)', text => {
    expect(htmlReplyCandidates(text)).toEqual([])
  })

  it('can hint at an incomplete visible prefix without taking it as a completed page', () => {
    for (const partial of ['这是一份示例\n```HTML\n', '<!doctype html>', '<html lang="zh">', '<style>body {']) {
      expect(mayContainHtmlReply(partial)).toBe(true)
      expect(htmlReplyCandidates(partial)).toEqual([])
    }
    expect(mayContainHtmlReply('普通聊天回复')).toBe(false)
  })
})
