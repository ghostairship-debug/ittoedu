// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished } from 'vitest'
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
