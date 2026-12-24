// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished } from 'vitest'
import { createHtmlProjection } from '../../src/shared/html/htmlFrameAuthoring'
import { liveTarget } from '../../src/shared/html/liveTarget'
import { getLiveCss, liveField, readHtmlTextOverrides, removeHtmlTextOverride, writeLiveStyle } from '../../src/shared/html/liveEdit'

const source = `<!doctype html><head><title>列表</title></head><body><main></main><script>
  const cards = [{ id: "a", text: "echo" }, { id: "b", text: "echo" }]
  window.paint = () => document.querySelector("main").innerHTML = cards.map(item =>
    \`<article data-id="\${item.id}"><span class="hint">more</span><b class="title">\${item.text}</b></article>\`
  ).join("")
  paint()
</script></body>`
function open(text: string) {
  const { window } = new JSDOM(text, { runScripts: 'dangerously' })
  onTestFinished(() => window.close())
  return window
}

it('前置带注释的数据经过二次映射后追加到按钮，直接改原记录，重开仍能切换', () => {
  const html = `<!doctype html><script>
    // 数据由另一个脚本渲染
    /* 每项可以更名 */ const catalog = [{title:'一组'}, {title:'二组'}]
  </script><body><nav></nav><output></output><script>
    const entries = catalog.map(card => ({card, count:0}))
    entries.forEach(entry => {
      const chip = document.createElement('button')
      chip.className = 'choice'
      chip.innerHTML = '<svg aria-hidden="true"></svg>'
      chip.append(entry.card.title)
      chip.onclick = () => document.querySelector('output').textContent = entry.card.title
      document.querySelector('nav').append(chip)
    })
  </script>`
  const pick = (source: string) => {
    const chip = open(source).document.querySelectorAll('button')[1]!
    return liveField(source, liveTarget(chip, chip.lastChild))
  }
  const next = pick(html)!.replace('第三组')
  expect(next).toBe(html.replace('二组', '第三组'))
  const doc = open(next).document
  const buttons = doc.querySelectorAll('button')
  expect([...buttons].map(el => el.textContent)).toEqual(['一组', '第三组'])
  buttons[1]!.click()
  expect(doc.querySelector('output')!.textContent).toBe('第三组')
  expect(pick(html.replace('一组', '二组'))).toBeUndefined()
  expect(pick(html.replace('chip.onclick =', "chip.textContent = entry.count ? '空' : entry.card.title; chip.onclick ="))).toBeUndefined()
})

it('从 document.title 读取的文字回到标题原文，保留同文正文和动态写入', () => {
  const page = '<title>风和日丽</title><body><h2></h2><p>风和日丽</p><script>const find=s=>document.querySelector(s);' +
    'find("h2").textContent=document.title;</script>'
  const target = (s: string) => {
    const item = open(s).document.querySelector('h2')!
    return liveField(s, liveTarget(item, item.firstChild))
  }
  const doc = open(target(page)!.replace('雨 & <晴>')).document
  expect(doc.title).toBe('雨 & <晴>')
  expect(doc.querySelector('h2')!.textContent).toBe(doc.title)
  expect(doc.querySelector('p')!.textContent).toBe('风和日丽')
  expect(target(page.replace('const find', 'document.title="晴"; const find'))).toBeUndefined()
})

it('同文按钮按上层唯一的无障碍名称归属，换序后仍跟随原条目', async () => {
  const html = '<body><main></main><script>const cards=["上，组","下，组"];' +
    'document.querySelector("main").innerHTML=cards.map(n=>`<article aria-label="${n}"><button class="act">读</button></article>`).join("")</script>'
  const target = (s: string) => {
    const item = open(s).document.querySelector('button')!
    return liveField(s, liveTarget(item, item.firstChild))
  }
  const updated = target(html)!.replace('看')
  const doc = open(updated).document
  const contents = () => [...doc.querySelectorAll('button')].map(item => item.textContent)
  expect(contents()).toEqual(['看', '读'])
  const cards = doc.querySelectorAll('article')
  cards[0].setAttribute('aria-label', '下，组')
  cards[1].setAttribute('aria-label', '上，组')
  await Promise.resolve()
  expect(contents()).toEqual(['读', '看'])
  expect(target(html.replace('下，组', '上，组'))).toBeUndefined()
})

it('同一段缺省文案分发到多个固定面板时可各自修改，真实内容出现后仍由原程序更新', async () => {
  const html = `<body><aside class="wide"><div class="feed"></div></aside>
    <aside class="narrow"><div class="feed"></div></aside>
    <script>function draw(content) {
      document.querySelectorAll('.feed').forEach(box => { box.innerHTML = content || '<p class="note">No entries</p>' })
    }draw('')</script>`
  const node = open(html).document.querySelector('.wide p')!
  const target = liveTarget(node, node.firstChild)!
  const next = liveField(html, target)!.replace('Nothing here')
  const window = open(next)
  const text = () => [...window.document.querySelectorAll('p')].map(p => p.textContent)
  expect(text()).toEqual(['Nothing here', 'No entries'])
  window.eval("draw('<p class=note>12</p>')")
  await Promise.resolve()
  expect(text()).toEqual(['12', '12'])
  window.eval("draw('')")
  await Promise.resolve()
  expect(text()).toEqual(['Nothing here', 'No entries'])
  expect(liveField(html.replace('narrow', 'wide'), target)).toBeUndefined()
})

it('改共用模板的一个实例，重绘及再次编辑保留，清除后不留读取代码', async () => {
  const hit = (html: string) => {
    const item = open(html).document.querySelector('article[data-id="b"] .hint')!
    return liveTarget(item, item.firstChild)!
  }
  const first = hit(source)
  expect(first.selector).toBe('article[data-id="b"] > .hint')
  const next = liveField(source, first)!.replace('笔记</script>')
  const win = open(next)
  expect([...win.document.querySelectorAll('.hint')].map(el => el.textContent)).toEqual(['more', '笔记</script>'])
  win.eval('cards.reverse();paint()')
  await Promise.resolve()
  expect([...win.document.querySelectorAll('.hint')].map(el => el.textContent)).toEqual(['笔记</script>', 'more'])
  const revised = liveField(next, hit(next))!.replace('第二版')
  const rows = readHtmlTextOverrides(revised)
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ before: 'more', after: '第二版' })
  expect(open(revised.replace('>more<', '>新原文<')).document.querySelector('[data-id=b] .hint')?.textContent).toBe('新原文')
  expect(removeHtmlTextOverride(revised, rows[0]!.id)).toBe(source)
  expect(liveField(revised, hit(revised))!.replace('more')).toBe(source)
})

it('只挂载当前卡时也保留记录键，不把当前序号当作身份', async () => {
  const filtered = source.replace('cards.map(item =>', 'cards.filter(item => item.id === chosen).map(item =>')
    .replace('window.paint = ()', 'window.paint = (chosen = "a")')
    .replace('<article data-id=', '<article data-index="0" data-id=')
  const hint = open(filtered).document.querySelector('.hint')!
  const target = liveTarget(hint, hint.firstChild)!
  expect(target.selector).toBe('article[data-id="a"] > .hint')
  const text = liveField(filtered, target)!.replace('only A')
  const result = writeLiveStyle(text, target, { translate: '13px 5px' })
  const win = open(result)
  const label = () => win.document.querySelector('.hint')!
  expect(label().textContent).toBe('only A')
  win.paint('b')
  await Promise.resolve()
  expect(label().textContent).toBe('more')
  expect(label().matches(target.selector)).toBe(false)
  win.paint('a')
  await Promise.resolve()
  expect(label().textContent).toBe('only A')
  const card = label().parentElement!
  card.dataset.id = 'b'
  await Promise.resolve()
  expect(label().textContent).toBe('more')
  card.dataset.id = 'a'
  await Promise.resolve()
  expect(label().textContent).toBe('only A')
  card.dataset.id = 'b'
  label().firstChild!.nodeValue = 'changed by owner'
  await Promise.resolve()
  expect(label().textContent).toBe('changed by owner')
})

it('空选择状态仍可改原文，不串到已选记录，也不遮住外层的真实记录键', () => {
  const page = '<main></main><script>document.querySelector("main").innerHTML = ' +
    "'<section data-key=\"\"><strong class=\"note\">Select an item</strong></section>'</script>"
  const note = open(page).document.querySelector('strong')!
  const target = liveTarget(note, note.firstChild)!
  expect(target.selector).toContain('[data-key=""]')
  expect(liveField(page, target)!.replace('Details')).toContain('>Details<')
  note.parentElement!.dataset.key = 'a/3'
  expect(note.matches(target.selector)).toBe(false)
  note.dataset.key = ''
  expect(liveTarget(note, note.firstChild)?.selector).toContain('[data-key="a/3"]')
  note.parentElement!.dataset.key = 'unsafe"]'
  expect(liveTarget(note, note.firstChild)).toBeUndefined()
})

it('整块克隆只改复制出来的一项，重开和还原都不改模板或相同的后续正文', () => {
  const html = `<main>
    <section><h3>Shared</h3><small>West</small></section>
    <script>
      const copy = document.querySelector("section").cloneNode(true)
      copy.querySelector("small").textContent = "Centre"
      document.currentScript.parentElement.append(copy)
    </script>
    <section><h3>Shared</h3><small>East</small></section>
  </main>`
  const selected = (source: string) => {
    const title = open(source).document.querySelectorAll('h3')[1]!
    return liveField(source, liveTarget(title, title.firstChild))
  }
  const field = selected(html)!
  expect(field.override).toBe(false)
  const next = field.replace('Edited </script>')
  expect(next).not.toContain('gl-live-reader')
  expect([...open(next).document.querySelectorAll('h3')].map(n => n.textContent))
    .toEqual(['Shared', 'Edited </script>', 'Shared'])
  const revised = selected(next)!.replace('Again')
  expect(selected(revised)!.replace('Shared')).toBe(html)
  expect(selected(html.replace('"Centre"', '"West"'))).toBeUndefined()
  expect(selected(html.replace('"Centre"', 'String(3 * 4)'))).toBeUndefined()
  expect(selected(html.replace('append(copy)', 'append(copy);copy.querySelector("h3").textContent = String(3 * 4)'))).toBeUndefined()
})

it('父列表换页不复用同名子记录，编辑态和冷开都能释放缓存节点', async () => {
  const html = source.replace('<main>', '<main data-list-id="east">')
  const chosen = open(html).document.querySelector('[data-id="b"] .hint')!
  const target = liveTarget(chosen, chosen.firstChild)!
  expect(target.selector).toBe('main[data-list-id="east"] > article[data-id="b"] > .hint')
  const edited = liveField(html, target)!.replace('east only')
  for (const mode of ['hot', 'cold']) {
    const win = open(mode === 'hot' ? html : edited)
    const list = win.document.querySelector('main')!
    const card = list.lastElementChild!
    const hint = card.querySelector('.hint')!
    if (mode === 'hot') {
      const projection = createHtmlProjection(win.document)
      projection.remember(target, 'more', 'east only')
      hint.firstChild!.nodeValue = 'east only'
      const observer = new win.MutationObserver(projection.remount)
      observer.observe(list, { subtree: true, childList: true, attributeFilter: projection.attributes() })
      onTestFinished(() => observer.disconnect())
    }
    expect(hint.textContent).toBe('east only')
    list.dataset.listId = 'west'
    await Promise.resolve()
    expect(hint.textContent).toBe('more')
    list.dataset.listId = 'east'
    await Promise.resolve()
    expect(hint.textContent).toBe('east only')
    card.remove()
    await Promise.resolve()
    card.setAttribute('data-id', 'new')
    list.append(card)
    await Promise.resolve()
    expect(hint.textContent).toBe('more')
  }
})

it('同一位置上两个不同的记录可以分别改，位置本身不能充当记录键', async () => {
  const html = `<main></main><script>
    const labels = ['North', 'South']
    document.querySelector('main').innerHTML = labels.map((label, i) =>
      \`<section><span data-v="\${i}">\${label}</span><button class="open" data-v="\${i}">Open</button></section>\`).join('')
  </script>`
  const win = open(html)
  const hit = () => {
    const button = win.document.querySelector('button')!
    return liveTarget(button, button.firstChild)!
  }
  const first = hit()
  const before = liveField(html, first)!.replace('First')
  win.document.querySelector('span')!.textContent = 'East'
  const next = hit()
  expect(next.selector).toBe(first.selector)
  const saved = liveField(before, next)!.replace('Second')
  expect(readHtmlTextOverrides(saved)).toHaveLength(2)
  const doc = open(saved).document
  expect(doc.querySelector('button')!.textContent).toBe('First')
  doc.querySelector('span')!.firstChild!.nodeValue = 'East'
  await Promise.resolve()
  expect(doc.querySelector('button')!.textContent).toBe('Second')
  doc.querySelector('span')!.textContent = 'West'
  await Promise.resolve()
  expect(doc.querySelector('button')!.textContent).toBe('Open')
  win.document.querySelector('span')!.textContent = 'South'
  expect(liveField(html, hit())).toBeUndefined()
  const indexed = html.replaceAll('data-v', 'data-key')
  const button = open(indexed).document.querySelector('button')!
  expect(liveField(indexed, liveTarget(button, button.firstChild))).toBeUndefined()
})

it('冷开后二次编辑接管该条记录，撤销恢复不会被旧读者刷回', async () => {
  const el = open(source).document.querySelector('.hint')!
  const target = liveTarget(el, el.firstChild)!
  const saved = liveField(source, target)!.replace('First')
  const win = open(saved), doc = win.document
  const projection = createHtmlProjection(doc)
  function change(before: string, after: string) {
    const node = projection.find(target)!
    expect(node.nodeValue).toBe(before)
    projection.remember(target, before, after)
    node.nodeValue = after
  }
  change('First', 'Second')
  change('Second', 'more')
  expect(projection.active()).toBe(false)
  win.paint()
  await Promise.resolve()
  expect(doc.querySelector('.hint')?.textContent).toBe('more')
  change('more', 'Second')
  win.paint()
  await Promise.resolve()
  projection.remount([{ addedNodes: [doc.querySelector('main')], removedNodes: [] } as unknown as MutationRecord])
  expect(doc.querySelector('.hint')?.textContent).toBe('Second')
})

it('按记录写回动态同文，更新几何不堆叠样式和读取脚本', () => {
  const item = open(source).document.querySelector('article[data-id=b] .title')!
  const target = liveTarget(item, item.firstChild)!
  const changed = liveField(source, target)!.replace('第二条')
  expect(changed).not.toContain('gl-live-')
  expect([...open(changed).document.querySelectorAll('b')].map(el => el.textContent)).toEqual(['echo', '第二条'])
  const box = { ...target, display: 'inline', translate: '25% 3px' }
  const moved = writeLiveStyle(changed, box, { display: 'inline-block', translate: 'calc(25% + 8px) 3px' })
  const rotated = writeLiveStyle(moved, box, { translate: 'calc(25% + 9px) 3px', rotate: '45deg' })
  expect(getLiveCss(rotated)).not.toContain('8px')
  expect(getLiveCss(rotated)).toContain('rotate:45deg')
  expect(getLiveCss(rotated)).toContain('--gl-origin-translate:25% 3px')
  expect(writeLiveStyle(rotated, box, { translate: null, rotate: null })).toBe(changed)
})
