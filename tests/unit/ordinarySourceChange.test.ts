import { describe, expect, it } from 'vitest'
import { ordinarySourceChange } from '../../src/main/workbench/execution/ordinarySourceChange'

function apply(source: string, answer: string) {
  const edit = ordinarySourceChange(source, answer, 'pages/展览.html')
  return edit && source.slice(0, edit.from) + edit.text + source.slice(edit.to)
}

describe('ordinary JavaScript replacement', () => {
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
