// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished } from 'vitest'
import { markTextOrigins } from '../../src/shared/html/htmlTextOrigin'
import { observeInlineText, observedTextField, observedTextPatch, observedTextSchema, observedTextSetup } from '../../src/shared/html/observedText'

function open(source: string, editor = true) {
  const html = editor ? '<script>' + observedTextSetup + '</script>' + observeInlineText(markTextOrigins(source)) : source
  const { window } = new JSDOM(html, { runScripts: 'dangerously' })
  onTestFinished(() => window.close())
  const get = (selector: string) => window.document.querySelector<HTMLElement>(selector)!
  function hit(selector: string) {
    return observedTextSchema.parse(window.__guolingText.lookup(get(selector).firstChild))
  }
  return { get, window, hit }
}

it('keeps a loop caption local across second edits, filtered rows and state changes', () => {
  const html = `<main></main><script>
    const area = document.querySelector('main')
    function show(ids, active) {
      area.replaceChildren()
      for (const id of ids) {
        const control = document.createElement('button')
        control.dataset.key = id
        control.innerHTML = active === id ? 'Open' : 'Choose'
        area.append(control)
      }
    }
    show(['left','right'])
  </script>`
  const first = open(html)
  const changed = observedTextField(html, first.hit('button:last-child'), 'Choose')!.replace('Go <')
  const next = open(changed)
  expect(next.get('main').textContent).toBe('ChooseGo <')
  const again = observedTextField(changed, next.hit('button:last-child'), 'Go <')!.replace('Review')
  expect(again.match(/getAttribute/g)).toHaveLength(1)
  const saved = open(again, false)
  saved.window.eval("show(['right','left'], 'right')")
  expect(saved.get('main').textContent).toBe('OpenChoose')
  saved.window.eval("show(['right','left'])")
  expect(saved.get('main').textContent).toBe('ReviewChoose')
  first.window.eval("show(['right'])")
  const single = observedTextField(html, first.hit('button'), 'Choose')!.replace('New')
  expect(open(single, false).get('main').textContent).toBe('ChooseNew')
  first.window.eval("show(['left','left'])")
  expect(observedTextField(html, first.hit('button'), 'Choose')).toBeUndefined()
})

it('edits the selected literal inside a fixed key loop without repeating the receiver call', () => {
  const html = `<div id="front"></div><div id="back"></div><script>
    let reads = 0
    function target(k) { reads++; return document.getElementById(k) }
    for (const key of ['front','back']) target(key).textContent = 'Empty'
  </script>`
  const next = observedTextField(html, open(html).hit('#front'), 'Empty')!.replace('Reserved')
  const saved = open(next, false)
  expect(saved.get('#front').textContent).toBe('Reserved')
  expect(saved.get('#back').textContent).toBe('Empty')
  expect(saved.window.eval('reads')).toBe(2)
})

it('uses the actual receiver and branch, even with identical rows, a dormant setter and reordered data', () => {
  const html = `<h1></h1><script>
    const el = document.querySelector('h1')
    const rows = [{ name:'同名' }, { name:'同名' }]
    const names = ['同名']
    let calls = 0
    function reset() { el.textContent = '同名' }
    function show(on) {
      return el.textContent = on ? rows[calls++].name : names[0]
    }
    rows.reverse()
    show(true)
  </script>`
  const { window, hit } = open(html)
  const first = hit('h1')
  expect(window.eval('calls')).toBe(1)
  const name = observedTextField(html, first, '同名')!
  expect(name.key).toBe('name')
  expect(observedTextField(html.replaceAll('同名', '另存'), first, '同名')).toBeUndefined()
  const result = name.replace('新</script>名')
  expect(result).not.toContain('__guolingText')
  const cold = open(result, false)
  expect(cold.get('h1').textContent).toBe('新</script>名')
  expect(cold.window.eval('show(true)')).toBe('同名')
  expect(cold.window.eval('show(false)')).toBe('同名')
  expect(window.eval('show(false)')).toBe('同名')
  const fallback = observedTextField(html, hit('h1'), '同名')!.replace('备用')
  expect(open(fallback, false).window.eval('show(false)')).toBe('备用')
  window.eval('reset()')
  const reset = observedTextField(html, hit('h1'), '同名')!.replace('重置')
  const reopened = open(reset, false)
  expect(reopened.get('h1').textContent).toBe('同名')
  reopened.window.eval('reset()')
  expect(reopened.get('h1').textContent).toBe('重置')
})

it('keeps helper invocation, markup boundaries and source escaping through a plain reload', () => {
  const html = `<main></main><script>
    function add(label, detail) {
      const b = document.createElement('button')
      b.innerHTML = '<b>' + label + '</b><small>' + detail + '</small>'
      b.onclick = () => window.clicked = label
      document.querySelector('main').append(b)
    }
    add('同名', '同名')
    add('同名', '同名')
  </script>`
  const hit = open(html).hit('button:last-child small')
  const value = '改 & <b> </script>'
  const result = observedTextField(html, hit, '同名')!.replace(value)
  const cold = open(result, false)
  expect(cold.get('button small').textContent).toBe('同名')
  expect(cold.get('button:last-child small').textContent).toBe(value)
  cold.get('button:last-child').click()
  expect(cold.window.clicked).toBe('同名')
})

it('rejects same-value mutations and uses whole template text runs only', () => {
  const html = `<div></div><script>
    const row = { title: '相同', intro: '相同' }
    function change() { Object.assign(row, { title: '相同' }) }
    document.querySelector('div').innerHTML = \`<b>前缀\${row.intro}</b><i>\${row.title}</i>\`
  </script>`
  const { window, get, hit } = open(html)
  expect(window.__guolingText.lookup(get('b').firstChild)).toBeUndefined()
  expect(observedTextField(html, hit('i'), '相同')!.key).toBe('title')
  get('i').firstChild!.nodeValue = '相同'
  expect(observedTextField(html, hit('i'), '相同')).toBeUndefined()
  const page = open(html)
  page.window.eval('change()')
  expect(observedTextField(html, page.hit('i'), '相同')).toBeUndefined()
})

it('retains live data and progress across an isolated field edit, a redraw and undo', () => {
  const source = `<h1></h1><script>
    const rows = [{ title:'甲' }, { title:'乙' }]
    let page = 1
    function draw() { document.querySelector('h1').textContent = rows[page].title }
    draw()
  </script>`
  const edited = source.replace('乙', '编辑')
  const { window, get, hit } = open(source)
  function patch(a: string, b: string) {
    const { writer, record, field, before, after } = observedTextPatch(a, b)!
    return window.__guolingText.patch(writer, record, field, before, after)
  }
  expect(patch(source, edited)()).toBe(true)
  expect(get('h1').textContent).toBe('编辑')
  expect(observedTextField(edited, hit('h1'), '编辑')!.key).toBe('title')
  window.eval('draw()')
  expect(get('h1').textContent).toBe('编辑')
  const check = patch(edited, source)
  expect(check()).toBe(true)
  window.eval('page = 0; draw()')
  expect(check()).toBe(false)
  expect(patch(source, edited)).toBeUndefined()
  window.eval('page = 1; draw(); Object.freeze(rows[1])')
  expect(patch(source, edited)).toBeUndefined()
  expect(get('h1').textContent).toBe('乙')
  expect(observedTextPatch(source, edited.replace('甲', '乙'))).toBeUndefined()
})

it('reloads when a second consumer can retain derived text even though only one writer is directly editable', () => {
  const source = `<h1></h1><span></span><script>
    const row = { title:'旧文' }
    document.querySelector('h1').textContent = row.title
    document.querySelector('span').textContent = '摘要：' + row.title
  </script>`
  const result = observedTextField(source, open(source).hit('h1'), '旧文')!.replace('新文')
  expect(observedTextPatch(source, result)).toBeUndefined()
  expect(open(result, false).get('span').textContent).toBe('摘要：新文')
  const destructured = source.replace(' + row.title', ' + title').replace('document.querySelector', 'const { title } = row; document.querySelector')
  expect(observedTextPatch(destructured, destructured.replace('旧文', '新文'))).toBeUndefined()
})

it('preserves optional short circuits and evaluates actual mutation receivers and arguments once', () => {
  const source = `<h1></h1><script>
    const log = null, strings = ['甲', '甲']
    let count = 0
    log?.items.push(count++)
    log?.items.map(() => 1).reverse()
    const items = { strings }
    items.strings?.splice(count++, 1)
    document.querySelector('h1').textContent = strings[0]
  </script>`
  const { get, hit, window } = open(source)
  expect(get('h1').textContent).toBe('甲')
  expect(window.eval('count')).toBe(1)
  expect(window.eval('strings.length')).toBe(1)
  expect(hit('h1').invalid).toBe(true)
})

it('counts author records only, including after a preview-instrumented template helper', () => {
  const source = `<h1></h1><aside></aside><script>
    const make = () => '<span>提示</span>'
    document.querySelector('aside').innerHTML = make()
    const a = ['同'], b = ['同'], c = ['同'], d = ['同']
    document.querySelector('h1').textContent = b[0]
  </script>`
  expect(markTextOrigins(source)).toContain('/*cw-sink*/')
  const result = observedTextField(source, open(source).hit('h1'), '同')!.replace('新')
  const cold = open(result, false)
  expect(cold.get('h1').textContent).toBe('新')
  expect(cold.window.eval('[a[0],c[0],d[0]].join()')).toBe('同,同,同')
})

it('retains complete field provenance inside attributed markup and leaves computed attributes alone', () => {
  const source = `<main></main><script>
    const title = '说明'
    let count = 0
    document.querySelector('main').innerHTML = \`<em>固定</em><b data-tip="a > \${String(count++)}">\${title}</b>\`
  </script>`
  const page = open(source)
  expect(page.window.eval('count')).toBe(1)
  expect(markTextOrigins(source)).toContain('<!--cw-text:')
  const result = observedTextField(source, page.hit('b'), '说明')!.replace('名称')
  const cold = open(result, false)
  expect(cold.get('b').textContent).toBe('名称')
  expect(cold.get('em').textContent).toBe('固定')
  expect(cold.get('b').dataset.tip).toBe('a > 0')
})

it('does not mistake a reassigned parameter for a same-value call argument', () => {
  for (const rewrite of ["arguments[0] = '同名'", "({ name: label } = { name:'同名' })"]) {
    const page = open(`<b></b><script>
      function draw(label) {
        ${rewrite}
        document.querySelector('b').textContent = label
      }
      draw('同名')
    </script>`)
    expect(page.get('b').textContent).toBe('同名')
    expect(page.window.__guolingText.lookup(page.get('b').firstChild)).toBeUndefined()
  }
})

it('keeps attachShadow evaluation single and edits the selected run in a shared template again', () => {
  const source = `<div id="one"></div><div id="two"></div><script>
    let calls = 0
    function paint(host) {
      calls++
      host.attachShadow({mode:'open'}).innerHTML = '<b>Same</b><i>Same</i>'
    }
    document.querySelectorAll('div').forEach(paint)
  </script>`
  function change(html: string, before: string, after: string) {
    const { window, get } = open(html)
    const text = get('#one').shadowRoot!.querySelector('i')!.firstChild!
    const pick = () => observedTextSchema.parse(window.__guolingText.lookup(text))
    const target = observedTextField(html, pick(), before)!
    expect(window.eval('calls')).toBe(2)
    get('#two').id = 'one'
    expect(observedTextField(html, pick(), before)).toBeUndefined()
    return target.replace(after)
  }
  const edited = change(source, 'Same', 'First')
  const again = change(edited, 'First', 'Second </script>')
  const cold = open(again, false)
  expect(cold.window.eval('calls')).toBe(2)
  expect(cold.get('#one').shadowRoot!.textContent).toBe('SameSecond </script>')
  expect(cold.get('#two').shadowRoot!.textContent).toBe('SameSame')
})

it('does not treat a shared field as local just because its other display is in a different shadow tree', () => {
  const source = `<div id="one"></div><div id="two"></div><script>
    const data = { name:'Same' }
    for (const host of document.querySelectorAll('div')) {
      const b = document.createElement('b')
      b.textContent = data.name
      host.attachShadow({mode:'open'}).append(b)
    }
  </script>`
  const { window, get } = open(source)
  const left = get('#one').shadowRoot!, right = get('#two').shadowRoot!
  const hit = observedTextSchema.parse(window.__guolingText.lookup(left.querySelector('b')!.firstChild, () => [left, right]))
  expect(hit.shared).toBe(true)
  expect(observedTextField(source, hit, 'Same')).toBeUndefined()
})
