// @vitest-environment node
import { runInNewContext } from 'node:vm'
import { JSDOM } from 'jsdom'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { transformWithOxc } from 'vite'
import { describe, expect, it } from 'vitest'
import { bindListItem, type ListItemEdit, type ListSource } from '../../../src/shared/html/v2/listItemBinding'
import { editorHit, listFieldsAt } from '../../../src/renderer/glx/glxSourceEditing'

const a = "{ id: 'a', title: '同名', ink: 'red', rank: 3 }"
const b = "{ id: 'b', title: '同名', /* 保留 */ ink: 'red', rank: 1 }"
const c = "{ id: 'c', title: '丙', ink: 'green', rank: 2 }"
const d = "{ id: 'd', title: '同名', ink: 'red', rank: 4 }"
const updated = `{ id: 'b', title: "第二站", /* 保留 */ ink: "blue", rank: 1 }`
const rows = [a, b, c]
const selection = { array: 'items', key: 'b' }
const change = {
  text: { from: '同名', to: '第二站' },
  style: { color: { from: 'red', to: 'blue' } },
}
const template = '`<li data-id="${item.id}" style="color: ${item.ink};"><span>${item.title}</span></li>`'
const card = '<li key={item.id} style={{ color: item.ink }}>{item.title}</li>'

function domList(title: string, color: string, method = 'replaceChildren') {
  return `<h1>同名</h1><ul id="list"></ul><script>
    const items = [{slug:'a', label:"同名", tone:"red"}, {slug:'b', label:${title}, tone:${color}}]
    const nodes = items.map(row => {
      const el = document.createElement('li')
      el.dataset.slug = row.slug
      el.textContent = row.label
      el.style.color = row.tone
      return el
    })
    document.getElementById('list').${method}(...nodes)
  </script>`
}

function html(data = rows, order = 'items', body = template, params = 'item') {
  return `<!doctype html><h1>同名</h1><ul id="list"></ul>
<script>
  const unrelated = '同名'
  const items = [${data.join(',\r\n  ')}]
  document.querySelector('#list').innerHTML = ${order}.map((${params}) => ${body}).join('')
</script>`
}

function tsx(data = rows, element = card, params = 'item') {
  return `const unrelated = '同名'
const items = [${data.join(',\n  ')}] as const
export function Cards() {
  return <section>{items.map((${params}) => ${element})}</section>
}`
}

// Execute only the local component fixtures, including their real return path.
async function renderCards(source: string) {
  const { code } = await transformWithOxc(source, 'cards.tsx', { jsx: { runtime: 'classic' } })
  const Cards = runInNewContext(code.replace('export function', 'function') + '\nCards', { React })
  return renderToStaticMarkup(React.createElement(Cards))
}

function snapshot(source: string, kind: ListSource['kind'] = 'html'): ListSource {
  return { id: 'cards.' + kind, version: 1, kind, source }
}

function bind(doc: ListSource, edit: ListItemEdit = change, keyField = 'id') {
  const result = bindListItem(doc, selection, edit)
  expect(result).toMatchObject({ status: 'bound', level: 'L2', keyField })
  if (result.status === 'rejected') throw new Error(result.reason)
  return result
}

function apply(doc: ListSource, expected: string, edit: ListItemEdit = change, keyField = 'id') {
  const result = bind(doc, edit, keyField).apply(doc)
  expect(result).toMatchObject({ status: 'applied', level: 'L2' })
  if (result.status === 'rejected') throw new Error(result.reason)
  // Full-source equality covers siblings, comments, CRLF and unrelated literals.
  expect(result.source).toBe(expected)
  expect(result.source).not.toMatch(/domTextOverrides|cw-html-authoring-records|data-cw-author-key|data-gl-/i)
  return result.source
}

function render(source: string) {
  const dom = new JSDOM(source, { runScripts: 'dangerously' })
  try {
    const { document } = dom.window
    expect(document.querySelector('h1')?.textContent).toBe('同名')
    return [...document.querySelectorAll<HTMLElement>('#list > li')].map(element =>
      [element.dataset.id ?? element.dataset.slug, element.textContent, element.style.color])
  } finally {
    dom.window.close()
  }
}

function rejected(doc: ListSource, reason: RegExp, edit: ListItemEdit = change) {
  const result = bindListItem(doc, selection, edit)
  expect(result).toMatchObject({ status: 'rejected', level: 'L3', reason: expect.stringMatching(reason) })
  expect(result).not.toHaveProperty('apply')
  expect(result).not.toHaveProperty('source')
}

describe('GLX 列表点选 · 从预览命中回到源码', () => {
  // The frame reports the containing element and observed key, never an array
  // name, field name, source offset or the row's position.
  const step = { name: 'span', index: 0, id: '', className: '' }
  function pick(source: string, text = '同名', options: { host?: string; textIndex?: number; attribute?: string } = {}) {
    return listFieldsAt(source, editorHit.parse({
      type: 'glx.edit.hit', request: 1, text, path: [step], box: [step],
      list: { host: 'list', tag: 'li', attribute: 'id', key: 'b', textIndex: 0, ...options },
      display: 'inline', translate: 'none', inverse: [1, 0, 0, 1], rect: { x: 0, y: 0, width: 30, height: 15 },
    }))
  }
  it('改同名 b 的字、颜色，再上移 b、重选改字和还原顺序，不动 a', () => {
    const before = html()
    const renamed = pick(before)!.text!.replace('第二站')
    const styled = pick(renamed, '第二站')!.styles.get('color')!.replace('blue')
    expect(styled).toBe(html([a, updated, c]))
    const reordered = pick(styled, '第二站')!.up!()
    expect(reordered).toBe(html([updated, a, c]))
    const again = pick(reordered, '第二站')!.text!.replace('再出发')
    expect(render(again)).toEqual([['b', '再出发', 'blue'], ['a', '同名', 'red'], ['c', '丙', 'green']])
    expect(pick(again, '再出发')!.down!()).toBe(styled.replace('第二站', '再出发'))
  })
  it('正文追加独立图片不占用列表写入，但覆盖正文或列表本身就是正文时仍拒绝', () => {
    const append = 'document.body.append(document.createElement("img"))'
    const source = html().replace('</script>', append + '</script>')
    const selected = pick(source)!
    expect(render(selected.text!.replace('第二站'))[1]).toEqual(['b', '第二站', 'red'])
    expect(pick(source.replace(append, 'document.body.replaceChildren()'))).toBeUndefined()
    expect(pick(source.replace('<ul id="list"></ul>', '<body id="list">'))).toBeUndefined()
    expect(pick(source.replace(append, 'function render(document){' + append + '}'))).toBeUndefined()
  })
  it('同名容器插到原列表之前再覆盖时，不能让用户改到已经不显示的数组', () => {
    const source = html().replace('const unrelated', `const other = document.createElement('ul')
      other.id = 'list'
      document.body.prepend(other)
      const unrelated`).replace('</script>',
      `other.innerHTML = '<li data-id="b" style="color:red"><span>同名</span></li>'</script>`)
    expect(render(source.replace(b, updated))).toEqual([['b', '同名', 'red']])
    expect(pick(source)).toBeUndefined()
    rejected(snapshot(source), /唯一写入/)
  })
  it('追加脚本会替换列表内容时，不提供失效的改字或调序入口', () => {
    const source = html().replace('</script>', `const script = document.createElement('script')
      script.textContent = "document.querySelector('#list').innerHTML = '<li data-id=b style=color:red><span>同名</span></li>'"
      document.body.append(script)</script>`)
    expect(render(source.replace(b, updated))).toEqual([['b', '同名', 'red']])
    expect(pick(source)).toBeUndefined()
    rejected(snapshot(source), /唯一写入/)
  })
  it('拒绝重复键、错误容器、错误键属性和同一行前置的静态同名文字', () => {
    expect(pick(html([a, b, b]))).toBeUndefined()
    expect(pick(html(), '同名', { host: 'other' })).toBeUndefined()
    expect(pick(html(), '同名', { attribute: 'slug' })).toBeUndefined()
    const source = html(rows, 'items', template.replace('<span>', '<i>同名</i><span>'))
    expect(pick(source)?.text).toBeUndefined()
    expect(pick(source, '同名', { textIndex: 1 })!.text!.replace('第二站')).toContain('title: "第二站"')
  })
  it('按真实容器选择同键数组，允许排序时改字，但不假定源码顺序等于当前顺序', () => {
    const source = html(rows, 'items.sort((x,y) => x.rank - y.rank)').replace('</script>',
      'const other = [' + [a, b].join(',') + '];document.getElementById("other").innerHTML = other.map(item => ' + template + ').join("")</script>')
      .replace('<ul id="list">', '<ul id="other"></ul><ul id="list">')
    const selected = pick(source)!
    expect(selected.up).toBeUndefined()
    expect(selected.down).toBeUndefined()
    expect(render(selected.text!.replace('已选'))[0]).toEqual(['b', '已选', 'red'])
  })
  it('同一字段既是色卡文字又是样式时不把改字输入写进属性，独立字段仍可编辑', () => {
    const palette = html(rows, 'items', template.replace('item.title', 'item.ink'))
    const selected = pick(palette, 'red')!
    expect(selected.text).toBeUndefined()
    expect(selected.styles.size).toBe(0)
    rejected(snapshot(palette), /多处/, { text: { from: 'red', to: '主色 "蓝";' } })
    rejected(snapshot(palette), /多处/, { style: change.style })
    const twice = html(rows, 'items', template.replace('color:', 'border-color:${item.ink};color:'))
    expect(pick(twice)!.styles.size).toBe(0)
    rejected(snapshot(twice), /多处/, { style: change.style })
    expect(render(pick(twice)!.text!.replace('第二站'))[1]).toEqual(['b', '第二站', 'red'])
  })
  it('DOM 创建实例可单改样式，模板字段拒绝插入其他声明', () => {
    const dom = domList('"同名"', '"red"')
    const next = pick(dom, '同名', { attribute: 'slug' })!.styles.get('color')!.replace('blue')
    expect(render(next)).toEqual([['a', '同名', 'red'], ['b', '同名', 'blue']])
    expect(() => pick(html())!.styles.get('color')!.replace('red; opacity: 0')).toThrow(/样式|拼接/)
  })
})

describe('Stage 0A-1 · 按渲染业务键绑定源数组', () => {
  it('HTML 模板只改同名项 b，兄弟项、标题和无关常量均保持原样', () => {
    const original = html()
    const before = render(original)
    expect(before).toEqual([['a', '同名', 'red'], ['b', '同名', 'red'], ['c', '丙', 'green']])
    const source = apply(snapshot(original), html([a, updated, c]))
    expect(render(source)).toEqual([before[0], ['b', '第二站', 'blue'], before[2]])
  })

  it('DOM 创建时核对返回节点的 dataset、textContent 和 style，保留字符串语义', () => {
    const text = '"引号"\n</script> & 反斜杠\\'
    const output = apply(snapshot(domList('"同名"', '"red"')),
      domList('"\\"引号\\"\\n\\u003c/script> & 反斜杠\\\\"', '"blue"'),
      { ...change, text: { ...change.text, to: text } }, 'slug')
    expect(render(output)).toEqual([['a', '同名', 'red'], ['b', text, 'blue']])
  })

  it('TSX 从 key 和 style 对象追到同一个字面量，定位跨度只覆盖目标值', async () => {
    const doc = snapshot(tsx(), 'tsx')
    const { locations } = bind(doc)
    expect(locations.map(p => [p.field, doc.source.slice(p.start, p.end)]))
      .toEqual([['ink', "'red'"], ['title', "'同名'"]])
    const output = apply(doc, tsx([a, updated, c]))
    expect(await renderCards(output)).toBe('<section><li style="color:red">同名</li><li style="color:blue">第二站</li><li style="color:green">丙</li></section>')
  })

  it('JSX 的实际业务字段可为 code，字段名与渲染属性无须一致', () => {
    const make = (data: string[]) => `const items = [${data.join(',')}]
      const list = items.map(row => <li key={row.code} style={{color:row.ink}}>{row.title}</li>)
      export function Cards() { return <ul>{list}</ul> }`
      .replaceAll('id:', 'code:')
    apply(snapshot(make(rows), 'jsx'), make([a, updated, c]), change, 'code')
  })

  it('可分别改文字和颜色，附带的序号不参与选行', () => {
    const make = (target: string) => html([a, target, c], 'items', template.replace('<li ', '<li data-index="${i}" '), 'item, i')
    const textOnly = make(`{ id: 'b', title: "第二站", /* 保留 */ ink: 'red', rank: 1 }`)
    const first = apply(snapshot(make(b)), textOnly, { text: change.text })
    expect(render(first)[1]).toEqual(['b', '第二站', 'red'])
    const next = apply(snapshot(first), make(updated), { style: change.style })
    expect(render(next)[1]).toEqual(['b', '第二站', 'blue'])
  })

  it.each([
    { name: '交换', data: rows, order: [1, 0, 2] },
    { name: '头插', data: rows, order: [3, 0, 1, 2] },
    { name: '反转', data: [a, b, c, d], order: [3, 2, 1, 0] },
  ])('源码$name后在新版本再次按 b 改写，旧绑定失效', ({ data, order }) => {
    const first = snapshot(html(data))
    const previous = bind(first)
    const initial = previous.apply(first)
    expect(initial).toMatchObject({ source: html(data.map(row => row === b ? updated : row)) })
    const reordered = order.map(i => [a, updated, c, d][i])
    expect(reordered.indexOf(updated)).not.toBe(data.indexOf(b))
    const next = { ...first, version: 2, source: html(reordered) }
    expect(previous.apply(next)).toMatchObject({ status: 'rejected', level: 'L3', reason: /版本/ })
    const final = `{ id: 'b', title: "再出发", /* 保留 */ ink: "purple", rank: 1 }`
    const second = { text: { from: '第二站', to: '再出发' }, style: { color: { from: 'blue', to: 'purple' } } }
    const expected = order.map(i => [a, final, c, d][i])
    const output = apply(next, html(expected), second)
    expect(render(output)).toEqual(order.map(i => [
      ['a', '同名', 'red'], ['b', '再出发', 'purple'], ['c', '丙', 'green'], ['d', '同名', 'red'],
    ][i]))
    apply(snapshot(tsx(reordered), 'tsx'), tsx(expected), second)
  })

  it.each([
    { expression: '[...items].reverse()', ids: ['c', 'a', 'b'] },
    { expression: 'items.toReversed()', ids: ['c', 'a', 'b'] },
    { expression: '[...items].sort((x, y) => x.rank - y.rank)', ids: ['b', 'c', 'a'] },
    { expression: 'items.sort((x, y) => y.rank - x.rank)', ids: ['a', 'c', 'b'] },
  ])('真实脚本执行 $expression 后仍修改原业务项', ({ expression, ids }) => {
    const data = expression.includes('.sort(') ? rows : [b, a, c]
    const output = apply(snapshot(html(data, expression)), html(data.map(row => row === b ? updated : row), expression))
    const values: Record<string, string[]> = { a: ['同名', 'red'], b: ['第二站', 'blue'], c: ['丙', 'green'] }
    expect(render(output)).toEqual(ids.map(id => [id, ...values[id]]))
  })

  it('同一基稿的身份、版本、原文及原值须分别一致，拒绝部分提交', () => {
    const doc = snapshot(html())
    const binding = bind(doc)
    for (const different of [{ id: 'other.html' }, { version: 2 }, { source: html([b, a, c]) }]) {
      expect(binding.apply({ ...doc, ...different })).toMatchObject({ status: 'rejected', level: 'L3', reason: /版本/ })
    }
    rejected(doc, /原值/, { ...change, text: { from: '旧稿', to: '新稿' } })
  })
})

describe('Stage 0A-1 · 无直接写权时保留源码并给出 L3 原因', () => {
  it('起始标签内动态注入属性或重复属性会让浏览器取首个键', () => {
    for (const attr of ['${item.id === "a" ? \'data-id="b"\' : ""}', 'DATA-ID="b"']) {
      const source = html(rows, 'items', template.replace('<li ', `<li ${attr} `))
      expect(render(source)[0][0]).toBe('b')
      rejected(snapshot(source), /同一返回元素/)
    }
  })

  it.each([
    ['根元素', '<li ', '<li class=${item.extra} '],
    ['子元素', '<span>', '<span class=${item.extra}>'],
  ])('拒绝%s未加引号的动态属性值', (_, tag, replacement) => {
    const data = [a.replace('{', "{ extra: 'x data-id=b',"), b, c]
    rejected(snapshot(html(data, 'items', template.replace(tag, replacement))), /同一返回元素/)
  })

  it('子元素的动态 class 可闭合引号注入业务键', () => {
    const data = [a.replace('{', `{ extra: 'x" data-id="b',`), b, c]
    const body = template.replace('<span>', '<span class="${item.extra}">')
    rejected(snapshot(html(data, 'items', body)), /同一返回元素/)
  })

  it('同一容器的后续 innerHTML 覆写使原数组不再参与渲染，不同容器仍可独立写入', () => {
    const make = (id: string, write = `alias['innerHTML'] = other.map(item => ${template}).join('')`) =>
      html().replace('<script>', '<ul id="other"></ul><script>').replace('</script>', `
        const other = [${c}]
        const root = document.getElementById('${id}')
        const alias = root
        ${write}
      </script>`)
    expect(render(make('list'))).toEqual([['c', '丙', 'green']])
    rejected(snapshot(make('list')), /写入/)
    bind(snapshot(make('other')))
    const escaped = make('list', "Object.assign(alias, { innerHTML: '' })")
    expect(render(escaped)).toEqual([])
    rejected(snapshot(escaped), /写入/)
  })

  it('可变别名传给 Object.assign 后无法确认容器的唯一写入', () => {
    const source = html().replace('</script>', `
      const el = document.getElementById('list')
      let alias = el
      Object.assign(alias, { innerHTML: "fixed" })
    </script>`)
    rejected(snapshot(source), /唯一写入/)
  })

  it('容器经数组解构交给 Object.assign 后拒绝写回', () => {
    const source = html().replace("document.querySelector('#list')", "const el = document.getElementById('list'); el")
      .replace('</script>', 'let [alias] = [el]; Object.assign(alias, { innerHTML: "fixed" })</script>')
    rejected(snapshot(source), /唯一写入/)
  })

  it('DOM 节点写入也要排除同一容器的二次写入和无法区分的动态目标', () => {
    for (const method of ['replaceChildren', 'append', 'prepend']) {
      const source = domList('"同名"', '"red"', method)
      bind(snapshot(source), change, 'slug')
      const cleared = source.replace('</script>', "document.querySelector('#list').replaceChildren()</script>")
      expect(render(cleared)).toEqual([])
      rejected(snapshot(cleared), /唯一写入/)
      rejected(snapshot(html().replace('</script>', `document.querySelector(selector).${method}(...others)</script>`)), /唯一写入/)
    }
  })

  it('块内 var 解构提升遮蔽外层数组，包括别名、默认值与剩余项', () => {
    for (const pattern of ['{ items }', '[items]', '{ rows: [items = []] }', '[, ...items]', '{ ...items }']) {
      const source = tsx().replace('return <section>', `if (true) { var ${pattern} = props } return <section>`)
      rejected(snapshot(source, 'tsx'), /绑定/)
    }
  })

  it('独立键子树中的文本不能借外层键写回', () => {
    for (const key of ['data-id', 'data-key', 'data-slug', 'data-code', 'data-uuid', 'id']) {
      const nested = template.replace('<span>', `<span><b ${key}="child">`).replace('</span>', '</b></span>')
      rejected(snapshot(html(rows, 'items', nested)), /同一返回元素|text.*直接字段/, { text: change.text })
    }
  })

  it('未消费的 JSX 死变量与 cloneElement 改写过的列表都不能证明返回内容', async () => {
    const make = (result: string) => `const items = [${rows.join(',')}]
      const list = items.map(item => ${card})
      export function Cards() { return <ul>{${result}}</ul> }`
    const dead = make('null')
    const unreachable = make('list').replace('return <ul>', 'if (true) return null; return <ul>')
    const cloned = make('list.map(el => React.cloneElement(el, { style: {} }, "替换"))')
    expect(await renderCards(dead)).toBe('<ul></ul>')
    expect(await renderCards(unreachable)).toBe('')
    expect(await renderCards(cloned)).toBe('<ul><li>替换</li><li>替换</li><li>替换</li></ul>')
    for (const source of [dead, unreachable, cloned]) rejected(snapshot(source, 'jsx'), /返回/)
  })

  it('导出组件被重新赋值为 cloneElement 包装后拒绝写回', () => {
    const source = tsx() + '; const Orig = Cards; Cards = () => React.cloneElement(Orig(), {}, "fixed")'
    rejected(snapshot(source, 'tsx'), /返回树/)
  })

  it('for…of 循环用 cloneElement 包装替换导出组件时拒绝写回', () => {
    const source = tsx() + '; for (Cards of [() => React.cloneElement(<section />, {}, "fixed")]) {}'
    rejected(snapshot(source, 'tsx'), /返回树/)
  })

  it('自定义组件未消费 children 和 style 时不能从传入的 props 推断绑定', async () => {
    const source = `function Card() { return <li>固定</li> }\n${tsx(rows, card.replaceAll('li', 'Card'))}`
    expect(await renderCards(source)).toBe('<section><li>固定</li><li>固定</li><li>固定</li></section>')
    rejected(snapshot(source, 'tsx'), /返回元素|原生/)
  })

  it('同名且没有主键，或存在未绑定到渲染的 id', () => {
    const noKey = '`<li style="color:${item.ink}">${item.title}</li>`'
    rejected(snapshot(html(["{title:'同名', ink:'red'}", "{title:'同名', ink:'red'}"], 'items', noKey)), /主键/)
    rejected(snapshot(html(rows, 'items', noKey)), /主键/)
    rejected(snapshot(tsx(rows, card.replace('item.id', 'item.title')), 'tsx'), /主键/)
  })

  it('检查整列而非仅检查目标键，包括数字和字符串在渲染后的碰撞', () => {
    rejected(snapshot(html([a, b, b])), /不唯一/)
    rejected(snapshot(tsx(["{id:1}", b, "{id:'1'}"]), 'tsx'), /不唯一/)
    rejected(snapshot(html([a, c])), /没有该业务主键/)
    rejected(snapshot(html([a, b, "{id:'c', ...other}"])), /覆盖/)
  })

  it('HTML 实体解码后实际出现重复的 data-id，拒绝用源码中的表面差异选行', () => {
    const collision = html([a.replace("'a'", "'&#98;'"), b])
    expect(render(collision).map(row => row[0])).toEqual(['b', 'b'])
    rejected(snapshot(collision), /主键.*HTML/)
  })

  it('JSX 后续覆盖 style 或函数内提升的 var 改变来源时拒绝写入', () => {
    const duplicate = card.replace('}}>', '}} style={override}>')
    rejected(snapshot(tsx(rows, duplicate), 'tsx'), /style.color.*直接字段/)
    const shadowed = tsx().replace('return <section>', 'if (true) { var items = other } return <section>')
    rejected(snapshot(shadowed, 'tsx'), /绑定/)
  })

  it('拒绝位置键和另一数组的同下标读取，即使标题直接来自有键对象', () => {
    rejected(snapshot(tsx(rows, card.replace('item.id', 'index'), 'item, index'), 'tsx'), /下标/)
    rejected(snapshot(html(rows, 'items', template.replace('data-id="${item.id}"', 'data-index="${i}"'), 'item, i')), /下标/)
    rejected(snapshot(html(rows, 'items', template.replace('item.ink', 'colors[i]'), 'item, i')), /平行数组/)
    rejected(snapshot(tsx(rows, card.replace('item.ink', 'colors.at(i)'), 'item, i'), 'tsx'), /平行数组/)
  })

  it('计算文案、派生样式和非渲染属性都不能授权改源', () => {
    const derived = 'item.title.toUpperCase() + suffix'
    const doc = snapshot(html(rows, 'items', template.replace('item.title', derived)))
    rejected(doc, /派生/)
    const result = bindListItem(doc, selection, change)
    if (result.status !== 'rejected' || !result.location) throw new Error('应能定位到回调')
    expect(doc.source.slice(result.location.start, result.location.end)).toContain(derived)
    rejected(snapshot(tsx(rows, card.replace('item.title', derived), 'item'), 'tsx'), /派生/)
    rejected(snapshot(tsx(rows, card.replace('item.ink', 'palette[item.ink]')), 'tsx'), /派生/)
    rejected(snapshot(html()), /直接字段/, { style: { borderColor: change.style.color } })
  })

  it('拒绝参数遮蔽、额外写入、跨元素借键和直接修改键本身', () => {
    rejected(snapshot(tsx().replace('Cards()', 'Cards(items: any[])'), 'tsx'), /绑定/)
    rejected(snapshot(html().replace('document.querySelector', 'items[0].id = "b"; document.querySelector')), /绑定/)
    rejected(snapshot(html(rows, 'items', template.replace('style=', '></li><li style='))), /同一返回元素/)
    rejected(snapshot(tsx(rows, card.replace('item.title', 'item.id')), 'tsx'), /主键/, { text: { from: 'b', to: 'a' } })
  })
})
