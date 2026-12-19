import { describe, expect, it } from 'vitest'
import { ordinarySourceChanges } from '../../src/main/workbench/execution/ordinarySourceChange'

function ordinarySourceChange(...args: Parameters<typeof ordinarySourceChanges>) {
  const edits = ordinarySourceChanges(...args)
  return edits?.length === 1 ? edits[0] : undefined
}

function apply(source: string, answer: string) {
  const edit = ordinarySourceChange(source, answer, 'pages/展览.html')
  return edit && source.slice(0, edit.from) + edit.text + source.slice(edit.to)
}

describe('ordinary JavaScript replacement', () => {
  it('locates data leaves by declaration and property, preserving hand edits and unrelated equal values', () => {
    const source = '<script>const offer={name:"手改的书名", fee:{base:12 /*单价*/,extra:12}}, units=2;</script>'
    expect(apply(source, 'const offer={fee:{base:17}}, units=3'))
      .toBe(source.replace('base:12', 'base:17').replace('units=2', 'units=3'))
    expect(apply(source, 'const offer={fee:{base:17,unknown:1}}')).toBeUndefined()
    expect(apply(source + '<script>function init(){let units=3}</script>', 'const units=4')).toBeUndefined()
    expect(apply(source, 'const offer={fee:{base:"17"}}')).toBeUndefined()
  })

  it('maps multiple declarations without demanding a fence or a file label', () => {
    const member = { path: 'src/fee.js', text: 'export function fee(){return 15}', script: true }
    const page = '<script>function unit(){return "元"}\n// 手改\nlet n=2; function seats(){return n}</script>'
    const changes = ordinarySourceChanges(page,
      'function seats(){return n+1}\nfunction fee(){return 22}\nfunction unit(){return "元/人"}', 'a.html', undefined, [member])
    expect(changes).toHaveLength(2)
    const [entry, fee] = changes!
    expect(page.slice(0, entry.from) + entry.text + page.slice(entry.to))
      .toBe(page.replace('元', '元/人').replace('return n', 'return n+1'))
    expect(fee).toMatchObject({ member, from: 7, to: member.text.length, text: 'function fee(){return 22}' })
  })

  it('respects a supplied path even on a single block and rejects a competing destination', () => {
    const members = ['one.js', 'two.js'].map(path => ({ path, text: 'const run = () => 1', script: true }))
    const answer = '~~~js\nconst run = () => 2\n~~~'
    const locate = (reply: string) => ordinarySourceChanges('', reply, 'page.html', undefined, members)
    expect(locate(answer)).toBeUndefined()
    expect(locate('### `two.js`\n' + answer)).toMatchObject([{ member: members[1], text: '() => 2' }])
    expect(locate('### one.js\n' + answer.replace('~~~js', '~~~two.js'))).toBeUndefined()
    expect(locate('~~~other.js\nconst run = () => 2\n~~~')).toBeUndefined()
  })

  it('applies an ordinary multi-file diff only where the old lines match', () => {
    const file = { path: 'b.js', text: 'let n=10\r\n', script: true }
    const delta = (name: string, old: string, next: string) =>
      `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -1 +1 @@\n-${old}\n+${next}`
    const patch = delta('a.html', '<b>1</b>', '<b>2</b>') + '\n' + delta(file.path, 'let n=10', 'let n=20')
    const receive = (input: string) => ordinarySourceChanges('<b>1</b>', input, 'a.html', undefined, [file])
    expect(receive(patch)).toMatchObject([{ text: '<b>2</b>' }, { member: file, text: 'let n=20\r\n' }])
    expect(receive(patch.replace('n=10', 'n=0'))).toBeUndefined()
  })

  it('edits a nested function at its source span, leaving markup, examples and neighbouring code alone', () => {
    const before = 'function shift(n) { return /[}]/.test(n) ? 0 : n }'
    const after = 'function shift(n) {\n  return n + 2\n}'
    const source = [
      '<button style="left: 171px">人工改名</button>',
      '<script type="application/json">' + JSON.stringify(before) + '</script>',
      '<script>(() => { const hint = ' + JSON.stringify(before) + ';',
      '  /* retain */ ' + before + ' // retained',
      '  button.onclick = () => shift(2); })()</script>',
    ].join('\r\n')
    expect(apply(source, '```js\n' + after + '\n```'))
      .toBe(source.replace('/* retain */ ' + before, '/* retain */ ' + after.replaceAll('\n', '\r\n')))
  })

  it('keeps module exports and sibling bindings when replacing just an arrow', () => {
    const source = '<script type="module">export let a = 1, scale = x => x + 1, b = 2;</script>'
    expect(apply(source, 'const scale = (x) => x * 3;')).toBe(source.replace('x => x + 1', '(x) => x * 3'))
  })

  it('declines ambiguous, illustrative, truncated and unrelated answers', () => {
    const source = '<script>function play() { return 1 }</script>'
    const code = 'function play() { return 2 }'
    expect(apply(source, code)).toBe(source.replace('return 1', 'return 2'))
    expect(apply(source + '<script>(() => { const play = () => 2 })()</script>', code)).toBeUndefined()
    for (const answer of [
      '下面是教学示例\n```js\n' + code + '\n```',
      '```js\n' + code + '\n```\n```js\n' + code + '\n```',
      '```js\n' + code, code + '; play()', 'function play() {', 'function other() {}',
      'function play() { return "</script>" }', 'function play() { return 1 }',
    ]) expect(apply(source, answer)).toBeUndefined()
  })
})

describe('ordinary HTML fragments', () => {
  it('finds the same unique element with or without surrounding explanation, without taking a competing destination', () => {
    const page = '<main><h1>南街</h1><footer id="end">入口</footer></main>'
    const part = '<h1>北街</h1>'
    for (const fragment of [part, '~~~html\n' + part + '\n~~~']) {
      expect(apply(page, fragment)).toBe(page.replace('南街', '北街'))
      expect(apply(page, '新的标题如下。\n' + fragment + '\n说明保留。')).toBe(page.replace('南街', '北街'))
      expect(apply(page, '示例：\n' + fragment)).toBeUndefined()
      expect(apply(page + '<h1>别处</h1>', fragment)).toBeUndefined()
    }
    const from = page.indexOf('南街')
    expect(ordinarySourceChange(page, '<footer id="end">北街</footer>', 'page.html', { from, to: from + 2 })).toBeUndefined()
    expect(apply(page, part + '\n或\n<h1>东街</h1>')).toBeUndefined()
    const zones = '<h1 data-zone="west">甲</h1><h1 data-zone="east">乙</h1>'
    const start = zones.indexOf('甲')
    expect(ordinarySourceChange(zones, '<h1 data-zone="east">丙</h1>', 'page.html', { from: start, to: start + 1 })).toBeUndefined()
    expect(apply(page, 'other.html\n' + part)).toBeUndefined()
  })

  it('edits just the text between two complete source tags from the submitted revision', () => {
    const source = '<article><p class="lead">门前集合</p><p>门前集合</p></article>'
    const answer = '<p class="lead">在灯塔前集合</p>'
    const from = source.indexOf('门前集合')
    expect(ordinarySourceChange(source, answer, 'map.html')).toEqual({ from, to: from + 4, text: '在灯塔前集合' })
    expect(apply(source + source, answer)).toBeUndefined()
    expect(apply(source.replace('门前集合', '<b>门前</b>集合'), answer)).toBeUndefined()
    expect(apply(source.replace('class', 'lang="zh" class'), answer)).toBeUndefined()
    expect(apply(source, '<p>集合</p>')).toBeUndefined()
    expect(apply(source, '<p class="lead"><button>集合</button></p>')).toBeUndefined()
    expect(apply(source, '<p class="lead">门前集合</p>')).toBeUndefined()
    expect(apply('<script>let sample=\'' + source + '\'</script>', answer)).toBeUndefined()
    expect(apply('<script type="module">start()</script>', '<script type="module">next()</script>')).toBeUndefined()
  })

  it('edits an identified element while retaining its other native and authored attributes', () => {
    const source = '<button id="take" onclick="add()">领取</button><button>领取</button>'
    const answer = '<button id="take" style="font-size:24px">加入</button>'
    expect(apply(source, answer)).toBe('<button onclick="add()" id="take" style="font-size:24px">加入</button><button>领取</button>')
    expect(apply(source + source, answer)).toBeUndefined()
    expect(apply(source, '<a id="take">直接领取</a>')).toBeUndefined()
    expect(apply(source, '<button>加入</button>')).toBeUndefined()
    expect(apply(source, answer + '<p>注</p>')).toBeUndefined()
  })

  it('maps a selected field to only its enclosing element and keeps the binding after a style edit', () => {
    const source = '<p>同名</p><p data-cw-author-key="k" class="lead">同名</p>'
    const from = source.lastIndexOf('同名')
    const edit = ordinarySourceChange(source, '<p style="font-size:2em">夜场</p>', 'page.html', { from, to: from + 2 })
    expect(edit).toEqual({ from: source.indexOf('<p '), to: source.length,
      text: '<p data-cw-author-key="k" class="lead" style="font-size:2em">夜场</p>' })
    expect(ordinarySourceChange(source, '<p>误改</p>', 'page.html', { from, to: from + 1 })).toBeUndefined()
  })
})

describe('unified edits to the sent page', () => {
  const header = '--- a/pages/展览.html\n+++ b/pages/展览.html\n'

  it('combines ordered hunks using exact source lines and retains mixed line endings and the last line', () => {
    const source = '<body>\r\n<p>展览</p>\r\n\n<p>展览</p>\r\n</body>'
    const diff = 'diff --git a/pages/展览.html b/pages/展览.html\nindex 79e3a..fed12 100644\n' + header
      + '@@ -1,2 +1,3 @@\n <body>\n+<nav></nav>\n <p>展览</p>\n'
      + '@@ -4,2 +5,2 @@ 展览\n-<p>展览</p>\n+<p>展期</p>\n </body>\n\\ No newline at end of file'
    expect(apply(source, '~~~diff\n' + diff + '\n~~~'))
      .toBe('<body>\r\n<nav></nav>\r\n<p>展览</p>\r\n\n<p>展期</p>\r\n</body>')
  })

  it('keeps original line endings for a raw answer, even when an EOF annotation is omitted', () => {
    const diff = header + '@@ -1 +1 @@\n-a\n+b\n'
    expect(apply('a', diff)).toBe('b')
    expect(apply('a\r\n', diff)).toBe('b\r\n')
    expect(apply('a\r\n', diff + '\\ No newline at end of file')).toBe('b')
    expect(apply('a\n\n', header + '@@ -1,2 +1,2 @@\n-a\n+b\n \n')).toBe('b\n\n')
  })

  it('never applies just a prefix when file, context, hunk counts or the rest of a reply disagree', () => {
    const diff = header + '@@ -1 +1 @@\n-a\n+b\n'
    for (const answer of [
      diff.replaceAll('pages/', 'other/'), diff.replace('b/pages/展览', 'b/pages/灯光'),
      diff.replace('-a', '-b'), diff.replace('-1 +1', '-2 +2'), diff.replace('+1', '+1,2'),
      diff + '@@ -2 +2 @@\n-x\n+y', diff + diff, diff + 'more explanation',
    ]) expect(apply('a\nc\n', answer)).toBeUndefined()
  })
})
