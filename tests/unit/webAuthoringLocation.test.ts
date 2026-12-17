import { afterEach, expect, it, vi } from 'vitest'
import { createDomAuthoring } from '@/components/web/authoringDom'
import { authorRouteForSource, revealWebAuthorLocation, verifiedAuthorRoute } from '@/components/web/authoringLocation'
import type { ComponentAuthorRecord } from '@/shared/contracts/component-platform/runtime'

const reveal = new Function(`return (${revealWebAuthorLocation.toString()})`)() as typeof revealWebAuthorLocation
const records: Record<string, ComponentAuthorRecord> = {}
let dom: ReturnType<typeof createDomAuthoring>
afterEach(() => {
  dom?.dispose()
  for (const key of Object.keys(records)) delete records[key]
  document.body.replaceChildren()
})

function watchScroll(element: Element) {
  element.getClientRects = () => [new DOMRect(0, 0, 180, 20)] as unknown as DOMRectList
  return element.scrollIntoView = vi.fn()
}

it('scrolls the mounted document by id, stable binding or disambiguated heading', async () => {
  document.body.innerHTML = '<h2>重复</h2><h2>重复</h2><h2 id="third">小  结</h2><input>'
  const input = document.querySelector('input')!
  input.value = '正在试算'
  dom = createDomAuthoring(document.documentElement, { records: () => records })
  const scroll = watchScroll(document.body.children[1]!)
  const third = watchScroll(document.body.children[2]!)
  const scene = {}
  expect(await reveal({ tag: 'h2', text: '重复' }, dom, scene)).toBe(false)
  expect(await reveal({ tag: 'h2', text: '重复', index: 1 }, dom, scene)).toBe(true)
  expect(scroll).toHaveBeenCalledTimes(1)
  const { authorKey } = dom.describe(document.body.children[2]!.firstChild!)!
  expect(await reveal({ authorKey }, dom, scene)).toBe(true)
  expect(await reveal({ elementId: 'third' }, dom, scene)).toBe(true)
  expect(await reveal({ tag: 'h2', text: '小 结' }, dom, scene)).toBe(true)
  const heading = document.body.children[2]!
  heading.insertAdjacentHTML('afterbegin', '<i aria-hidden="true">03</i>')
  const renamed = dom.describe(heading.lastChild!)!
  records[renamed.authorKey] = { ...renamed.record, overrides: { text: '本课回顾' } }
  dom.refresh()
  expect(heading.textContent).toBe('03本课回顾')
  expect(await reveal({ tag: 'h2', index: 2, text: '小 结' }, dom, scene)).toBe(true)
  expect(third).toHaveBeenCalledTimes(4)
  expect(input.value).toBe('正在试算')
  expect(scene).toEqual({})
})

it('previews an edited branch without clicking reset or recording an answer, then resumes the same program', async () => {
  const html = '<button>重置</button><button><i aria-hidden="true">2</i><b>打开</b></button><h2>开场</h2><button>返回</button><aside></aside>'
  document.body.innerHTML = html
  const [reset, choice, back] = document.querySelectorAll('button')
  const heading = document.querySelector('h2')!, scroll = watchScroll(heading)
  let stack: string[] = []
  const render = () => { heading.textContent = stack.at(-1) ?? '开场' }
  reset!.onclick = () => { stack = []; render() }
  choice!.addEventListener('click', () => { stack.push('回信'); render() })
  back!.onclick = () => { stack.pop(); render() }
  dom = createDomAuthoring(document.documentElement, { records: () => records })
  const edit = (node: Node, text: string) => {
    const field = dom.describe(node)!
    records[field.authorKey] = { ...field.record, overrides: { text } }
    dom.refresh()
  }
  choice!.click()
  edit(heading.firstChild!, '明天我来关灯')
  back!.click()
  edit(choice!.querySelector('b')!.firstChild!, '敲窗')
  const preview = [{ path: [2], tag: 'h2', id: '', children: '回信' },
    { path: [4], tag: 'aside', id: '', hidden: 'until-found' }]
  const issued = verifiedAuthorRoute(html, {
    reset: { path: [0], label: '重置' },
    steps: [{ path: [1], labelPath: [1, 1, 0], label: '打开' }],
    expected: { path: [2, 0], text: '回信' },
  }, preview)
  expect(authorRouteForSource(html, structuredClone(issued))).toBeUndefined()
  expect(authorRouteForSource(html + '<script></script>', issued)).toBeUndefined()
  issued.steps[0]!.path = [3]
  preview[0]!.children = '后来的改动'
  const route = authorRouteForSource(html, issued)!
  const scene: { restore?: () => void } = {}
  const previous = heading.firstChild
  expect(await reveal({ route }, dom, scene)).toBe(true)
  expect(stack).toEqual([])
  expect(scroll).toHaveBeenCalledOnce()
  expect(heading.textContent).toBe('明天我来关灯')
  expect(document.querySelector('aside')!.getAttribute('hidden')).toBe('until-found')
  expect(choice!.textContent).toBe('2敲窗')
  scene.restore!()
  expect(document.querySelector('aside')!.hasAttribute('hidden')).toBe(false)
  expect(heading.firstChild).toBe(previous)
  expect(heading.textContent).toBe('开场')
  choice!.click()
  expect(stack).toEqual(['回信'])
  back!.click()
  expect(heading.textContent).toBe('开场')
  route.preview[0]!.children = '<img src="missing.png">'
  expect(await reveal({ route }, dom, scene)).toBe(false)
  expect(heading.textContent).toBe('开场')
})
