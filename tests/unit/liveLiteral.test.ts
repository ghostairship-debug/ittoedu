// @vitest-environment node
import { JSDOM } from 'jsdom'
import { describe, expect, it, onTestFinished } from 'vitest'
import { liveField } from '../../src/shared/html/liveEdit'
import { liveTarget } from '../../src/shared/html/liveTarget'
import { liveImage, liveLiteral } from '../../src/shared/html/liveLiteral'

function open(html: string) {
  const { window } = new JSDOM(html, { runScripts: 'dangerously' })
  onTestFinished(() => window.close())
  return window.document
}

describe('live render literals', () => {
  it('follows nested rows without flattening identical captions from different groups', () => {
    const html = '<article></article><script>const groups=[{items:["同名","琥珀"]},{items:["同名","水晶"]}];' +
      'document.querySelector("article").innerHTML=groups.map(g=>`<section>${g.items.map(x=>`<span class="item">${x}</span>`).join("")}</section>`).join("")</script>'
    const find = (text: string) => liveLiteral(html, { selector: 'section > span.item', tag: 'span', text })
    expect(find('同名')).toBeUndefined()
    const updated = find('水晶')!.replace('方解石')
    expect(Array.from(open(updated).querySelectorAll('span'), e => e.textContent)).toEqual(['同名', '琥珀', '同名', '方解石'])
  })

  it('writes a cooked template segment without rewriting sibling markup, expressions or entities', () => {
    const html = '<main></main><script>document.querySelector("main").innerHTML = `\r\n' +
      '<div class="other">A &amp; B</div>\r\n' +
      '${true ? `<p class="note"> A &amp; B <br>second</p>` : ""}`</script>'
    const find = (source: string, text: string) => liveLiteral(source, { selector: '.note', tag: 'p', text })
    const formatted = find(html, ' A & B ')!.replaceMarkup!('<span>A &amp; B</span>')
    expect(open(formatted).querySelector('p > span')?.textContent).toBe('A & B')
    expect(liveLiteral(formatted, { selector: '.note > span', tag: 'span', text: 'A & B' })?.replace('Again')).toContain('Again')
    const next = '简明 \\ ` ${oops} " & </script> <b>'
    const edited = find(html, ' A & B ')!.replace(next)
    const doc = open(edited)
    expect(doc.querySelector('.other')?.textContent).toBe('A & B')
    expect(doc.querySelector('.note')?.textContent).toBe(' ' + next + ' second')
    expect(doc.querySelector('.note br')).toBeTruthy()
    expect(find(edited, next)!.replace('A & B')).toBe(html)
    expect(find(html, 'second')!.replace('rest')).toContain('<br>rest</p>')
    expect(liveLiteral(html, { selector: '.unknown', tag: 'p', text: 'second' })).toBeUndefined()
  })

  it('resolves the active row by a rendered key through a destructured parameter and map projection', () => {
    const html = `<main></main><script>
      const escape = v => String(v).replace(/&/g,'&amp;').replace(/</g,'&lt;')
      const raw = [{id:'a',title:'same'},{id:'b',title:'same'}]
      const cards = raw.map(x => Object.assign({}, x, {extra:1}))
      function view({cards}) {
        return cards.map(item => \`<article data-key="\${escape(item.id)}">
          <b class="caption">\${escape(item.title)}</b>
          <small class="hint">shared</small>
        </article>\`).join('')
      }
      function mount(config) { document.querySelector('main').innerHTML = view(config.model) }
      mount({model:{cards}})
    </script>`
    const select = (selector: string) => liveLiteral(html, { selector, tag: 'b', text: 'same' })
    expect(select('.caption')).toBeUndefined()
    expect(select('article[data-key="c"] > .caption')).toBeUndefined()
    const hit = select('article[data-key="b"] > .caption')!
    expect(hit.shared).toBe(false)
    const edited = hit.replace('别名 <safe> & </script>')
    const doc = open(edited)
    expect([...doc.querySelectorAll('b')].map(el => el.textContent)).toEqual(['same', '别名 <safe> & </script>'])
    const shared = liveLiteral(html, { selector: 'article[data-key="a"] > .hint', tag: 'small', text: 'shared' })
    expect(shared?.shared).toBe(true)
    expect(shared?.replace('all')).toBe(html)
    expect(shared?.replaceMarkup).toBeUndefined()
    expect(hit.replaceMarkup).toBeUndefined()
  })

  it('follows JSX factory parents and lexical fields, including conditional class names', () => {
    const html = `<script type="module">
      const meta = { summary: 'reused' }
      function other(){ const meta = {summary:'reused'}; return meta.summary }
      const node = (0,ui.jsxs)('header',{className:'heading',children:[
        (0,ui.jsx)('span',{children:'reused'}),
        ui.jsx('p',{className:playing?'detail is-active':'detail',children:meta.summary})
      ]})
      React.createElement('p',{className:'footer'},'reused')
    </script>`
    const hit = (selector: string, tag: string) => liveLiteral(html, { tag, selector, text: 'reused' })
    expect(hit('.heading > span', 'span')!.replace('A')).toContain("children:'A'")
    expect(hit('.detail', 'p')!.replace('B')).toContain("const meta = { summary: 'B' }")
    expect(hit('.footer', 'p')!.replace('C')).toContain("className:'footer'},'C'")
    expect(hit('.heading > span', 'p')).toBeUndefined()
    expect(hit('.footer > span', 'span')).toBeUndefined()
  })

  it('keeps duplicate JSX rows and constant labels separate across classic scripts', () => {
    const html = `<script>const rows = [{key:'a',title:'title'},{key:'b',title:'title'}]</script>
      <script>
        rows.map(row => ui.jsx('section',{'data-key':row.key,
          children:ui.jsx('span',{className:'角色',children:row.title})}))
        rows.map(() => ui.jsx('aside',{className:'badge',children:'same'}))
      </script>`
    const hit = liveLiteral(html, { tag: 'span', text: 'title', selector: 'section[data-key="b"] > .角色' })
    expect(hit!.replace('new')).toContain("{key:'a',title:'title'},{key:'b',title:'new'}")
    expect(liveLiteral(html, { tag: 'aside', text: 'same', selector: '.badge' })?.shared).toBe(true)
  })

  it('rejects a calculated alternative occupying the same role as a literal', () => {
    const html = `<script>
      function render(message) { return message
        ? \`<p class="value">\${message}</p>\`
        : \`<p class="value">waiting</p>\`
      }
    </script>`
    expect(liveLiteral(html, { tag: 'p', text: 'waiting', selector: '.value' })).toBeUndefined()
  })

  it('follows a selected static record through component props without replacing the selection logic', () => {
    const html = `<script type="module">
      const options = [{id:'a',label:'first',body:[{line:'first'}]},{id:'b',label:'second',body:[{line:'second'}]}]
      function Row({item}) { return lib.jsx('span',{className:'line',children:item.line}) }
      function Panel({selected:current}) {
        return lib.jsxs('article',{children:[
          lib.jsx('header',{className:'name',children:current.label}),
          current.body.map(item => lib.jsx(Row,{item}))
        ]})
      }
      const selected = options.find(x => x.id === active) ?? options[0]
      lib.jsx(Panel,{selected})
    </script>`
    const hit = liveLiteral(html, { tag: 'span', selector: '.line', text: 'second' })
    const next = hit!.replace('changed')
    expect(next).toContain("label:'second',body:[{line:'changed'}]")
    expect(next).toContain('options.find(x => x.id === active) ?? options[0]')
    expect(liveLiteral(next, { tag: 'header', selector: '.name', text: 'second' })!.replace('B'))
      .toContain("label:'B',body:[{line:'changed'}]")
  })

  it('keeps a copied component row independent when its text still matches the original', () => {
    const html = `<script type="module">
      const pages=[{id:"sun",cards:[{id:"A",caption:"Hello"}]},{id:"moon",cards:[{id:"B",caption:"Hello"}]}]
      function Card({card:row}) {return ui.jsx("span",{className:"label",children:row.caption})}
      function Page({page}) {return page.cards.map(item=>ui.jsx(Card,{card:item},item.id))}
      const current=pages.find(item=>item.id===chosen) ?? pages[0]
      ui.jsx(Page,{page:current})
    </script>`
    const target = { tag:'span', selector:'.label', index:0, text:'Hello', display:'inline', movable:true,
      rotatable:true, translate:'none', rotate:'none', scale:'none' }
    const guard = { react:JSON.stringify([['card','B'],['page','moon']]) }
    const native = liveField(html, { ...target, guard }, { nativeOnly:true })
    expect(native?.override).toBe(false)
    expect(native?.replace('Bonjour')).toContain('{id:"A",caption:"Hello"}]},{id:"moon",cards:[{id:"B",caption:"Bonjour"}')
    expect(liveLiteral(html, target)).toBeUndefined()
    expect(liveLiteral(html, { ...target, guard:{react:'[["page","B"]]'} })).toBeUndefined()
    expect(liveLiteral(html, { ...target, guard:{react:'[["card","missing"]]'} })).toBeUndefined()
    expect(liveLiteral(html.replace('id:"A"','id:"B"'), { ...target, guard })).toBeUndefined()
  })

  it('distinguishes several renders of the same host from several instances of the same component', () => {
    const html = `<script>
      function update() { host.innerHTML = '<aside class="panel">fixed</aside>' }
      update()
      update()
      const label = 'shared'
      ui.jsx('span',{className:'one',children:label})
      ui.jsx('span',{className:'two',children:label})
      function Card() { return ui.jsx('span',{className:'badge',children:'shared'}) }
      ui.jsx(Card,{})
      ui.jsx(Card,{})
    </script>`
    expect(liveLiteral(html, { tag: 'aside', selector: '.panel', text: 'fixed' })?.shared).toBe(false)
    for (const selector of ['.one', '.two', '.badge'])
      expect(liveLiteral(html, { tag: 'span', selector, text: 'shared' })?.shared).toBe(true)
  })

  it('does not infer a binding from coincident values, a computed display, or a mutable field', () => {
    const html = `<script>
      const sample = '0', record = {caption:'0'}
      setInterval(() => record.caption = String(Date.now()), 500)
      ui.jsx('p',{className:'elapsed',children:record.caption})
      ui.jsx('p',{className:'status',children:ready ? '0' : '1'})
      ui.jsx('p',{className:'result',children:String(total)})
      ui.jsx('p',{className:'copy',children:'0'})
      ui.jsx('p',{className:'copy',children:'0'})
    </script>`
    for (const selector of ['.elapsed', '.status', '.result', '.copy', 'p'])
      expect(liveLiteral(html, { selector, tag: 'p', text: '0' })).toBeUndefined()
  })
})

describe('live source ownership', () => {
  function hit(html: string, selector: string) {
    const node = open(html).querySelector(selector)!
    return liveField(html, liveTarget(node, node.firstChild))
  }

  it('keeps repeated calls of a markup factory local to the chosen record', () => {
    const source = `<main id="main"></main><script>
      const price = () => '<p class="amount">40</p>'
      main.innerHTML = \`<article data-key="a">\${price()}</article><article data-key="b">\${price()}</article>\`
    </script>`
    const selected = hit(source, '.amount')!
    expect(selected.override).toBe(true)
    expect(open(selected.replace('Edited')).querySelector('main')?.textContent).toBe('Edited40')
  })

  it('anchors a bare shared label on its interpolated parent key, including after an edit', () => {
    const html = `<main></main><script>
      const rows = [{id:'a'},{id:'b'}]
      function draw() {
        document.querySelector('main').innerHTML = rows.map(row =>
          \`<article data-key="\${row.id}"><b>Click</b></article>\`).join('')
      }
      draw()
    </script>`
    const field = hit(html, '[data-key="b"] b')!
    expect(field.override).toBe(true)
    const edited = field.replace('Edited')
    expect(open(edited).querySelector('main')?.textContent).toBe('ClickEdited')
    expect(open(hit(edited, '[data-key="b"] b')!.replace('Done')).querySelector('main')?.textContent).toBe('ClickDone')
    expect(liveLiteral(html, { tag: 'b', selector: 'article[data-key="missing"] > b', text: 'Click' })).toBeUndefined()
  })

  it('changes only an independent display read of a reused static property', () => {
    const source = `<main id="main"></main><script>
      const ref = {description:'Snow'}
      main.innerHTML = \`<b class="east">\${ref.description}</b><b class="west">\${ref.description}</b>\`
    </script>`
    const edited = hit(source, '.east')!.replace('A & <B>')
    expect(edited).toContain("description:'Snow'")
    expect(open(edited).querySelector('main')?.textContent).toBe('A & <B>Snow')
    expect(open(hit(edited, '.east')!.replace('Edited')).querySelector('main')?.textContent).toBe('EditedSnow')
    const interactive = source.replace('</script>', 'main.onclick = () => alert(ref.description)</script>')
    const local = hit(interactive, '.east')!
    expect(local.override).toBe(true)
    const result = local.replace('Ice')
    expect(result).toContain("description:'Snow'")
    expect(result).toContain('alert(ref.description)')
    expect(open(result).querySelector('main')?.textContent).toBe('IceSnow')
  })

  it('does not treat an unused markup example as the origin of a computed DOM value', () => {
    const html = `<main id="main"></main><script>
      const placeholder = '<p class="price">40</p>'
      const el = document.createElement('p')
      el.className = 'price'
      el.textContent = String(5 * 8)
      main.appendChild(el)
    </script>`
    expect(hit(html, '.price')).toBeUndefined()
  })

  it('does not overlay placeholders updated by an explicit writer, even if the initial value happens to match', () => {
    const html = `<main></main><script>
      const rows = ['left', 'right']
      window.draw = n => {
        document.querySelector('main').innerHTML = rows.map(k =>
          \`<article data-key="\${k}"><b class="score">0</b></article>\`).join('')
        document.querySelectorAll('.score').forEach(node => node.textContent = String(n))
      }
      draw(0)
    </script>`
    expect(hit(html, '.score')).toBeUndefined()
  })

  it('follows per-record template fragments assembled with += before a single write', () => {
    const html = `<main id="mount"></main><script>
      const rows = [{id:'a',title:'A'}, {id:'b',title:'B'}]
      let output = ''
      rows.forEach(row => { output += \`<p data-id="\${row.id}" class="name">\${row.title}</p>\` })
      mount.innerHTML = output
    </script>`
    const edited = hit(html, '.name')!.replace('Edited')
    expect(edited).toContain("title:'Edited'")
    expect(open(edited).querySelector('main')?.textContent).toBe('EditedB')
  })

  it('identifies equal bare sibling labels by the actual host and static child position', () => {
    const html = `<main id="list"></main><script>
      const list = document.querySelector('main')
      list.innerHTML = '<p>same</p><p>same</p>'
    </script>`
    expect(open(hit(html, 'p:nth-child(2)')!.replace('new')).querySelector('main')?.textContent).toBe('samenew')
  })
})

describe('generated images', () => {
  it('selects only the effective key in a dictionary owned by the rendered image', () => {
    const html = `<script>
      var pictures = {a:'old.jpg',b:'b.jpg'}
      Object.assign(pictures, {a:'active.jpg'})
      ui.jsx('div',{className:'photo',children:ui.jsx('img',{src:pictures[page.id]})})
    </script>`
    const image = (source: string, src: string) => liveImage(source, { tag: 'img', selector: '.photo > img', src })
    expect(image(html, 'old.jpg')).toBeUndefined()
    const updated = image(html, 'active.jpg')!.replace('new.jpg')
    expect(updated).toContain("Object.assign(pictures, {a:'new.jpg'})")
    expect(updated).toContain("b:'b.jpg'")
    expect(image(updated, 'active.jpg')).toBeUndefined()
    expect(image(updated, 'new.jpg')).toBeDefined()
    expect(image(html.replace('b.jpg', 'active.jpg'), 'active.jpg')).toBeUndefined()
    expect(image(html.replace('</script>', 'alsoUses(pictures)</script>'), 'active.jpg')).toBeUndefined()
  })

  it('encodes both template and HTML attribute syntax without changing the other image', () => {
    const html = `<main></main><script>
      document.querySelector('main').innerHTML = \`<img class="avatar" src="a.png"><img class="other" src="a.png">\`
    </script>`
    const next = 'b.png?x=1&y="2"`'
    const hit = liveImage(html, { tag: 'img', selector: '.avatar', src: 'a.png' })!
    const doc = open(hit.replace(next))
    expect(doc.querySelector('.avatar')?.getAttribute('src')).toEqual(next)
    expect(doc.querySelector('.other')?.getAttribute('src')).toEqual('a.png')
  })
})
