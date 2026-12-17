import { afterEach, expect, it } from 'vitest'
import { createDomAuthoring, domAuthoringFactorySource } from '../../src/components/web/authoringDom'
import { createWebReadoutLocator } from '../../src/core/components/authoring/webReadout'
import { componentAuthorRecordsSchema } from '../../src/shared/contracts/component-platform/schema'
import type { ComponentAuthorRecord } from '../../src/shared/contracts/component-platform/runtime'

let controller: ReturnType<typeof createDomAuthoring>
afterEach(() => { controller?.dispose(); document.body.replaceChildren() })

it('edits only a numeric template prefix and follows its own state, redraw, undo and serialized consumer', () => {
  const root = document.body
  root.innerHTML = '<section class="experiment"><svg><text id="temp">温度 12.5 °C</text></svg></section>'
  const label = root.querySelector('text')!, scene = root.querySelector('section')!
  const source = '<script>const find = name => document.getElementById(name); find("temp").textContent = enabled ? `温度 ${n} °C` : "仪表"</script>'
  let records: Record<string, ComponentAuthorRecord> = {}
  controller = createDomAuthoring(root, { records: () => records })
  const observed = controller.describe(label.firstChild!)!
  const locate = createWebReadoutLocator()
  const binding = locate(source, observed.record.binding)!
  expect(binding).toMatchObject({ baseline: '温度', textSlot: { separator: ' ', suffix: ' °C' } })
  expect(locate(source.replace('"temp"', '"another"'), observed.record.binding)).toBeUndefined()
  expect(locate(source.replace('${n}', '12.5'), observed.record.binding)).toBeUndefined()
  records[observed.authorKey] = { ...observed.record, binding, overrides: { geometry: { translateX: 15 }, text: '室温' } }
  controller.refresh()
  expect(label.textContent).toBe('室温 12.5 °C')
  expect(label.style.translate).toContain('15px')
  label.textContent = '温度 -4 °C'
  controller.refresh()
  expect(label.textContent).toBe('室温 -4 °C')
  expect(controller.describe(label.firstChild!)).toMatchObject({ authorKey: observed.authorKey, initialValue: '室温' })
  const saved = componentAuthorRecordsSchema.parse(JSON.parse(JSON.stringify(records)))
  records = {}
  controller.refresh()
  expect(label.textContent).toBe('温度 -4 °C')
  expect(label.style.translate).toBe('')
  controller.dispose()
  const reopen = new Function('return ' + domAuthoringFactorySource())() as typeof createDomAuthoring
  controller = reopen(root, { records: () => saved })
  expect(label.textContent).toBe('室温 -4 °C')
  scene.className = ''
  controller.refresh()
  expect(label.textContent).toBe('温度 -4 °C')
  expect(label.style.translate).toBe('')
  label.textContent = '仪表'
  saved[observed.authorKey]!.binding.textSlot!.allStates = true
  controller.refresh()
  expect(label.textContent).toBe('仪表')
  expect(label.style.translate).toContain('15px')
  const other = controller.describe(label.firstChild!)!
  expect(other.initialValue).toBe('仪表')
  expect(other.authorKey).not.toBe(observed.authorKey)
  saved[other.authorKey] = { ...other.record, overrides: { text: '温度计' } }
  controller.refresh()
  expect(label.textContent).toBe('温度计')
  scene.className = 'experiment'
  label.textContent = '温度 20 °C'
  controller.refresh()
  expect(label.textContent).toBe('室温 20 °C')
})

it('keeps independent captions under one writer and retains the chosen menu entry through active-state classes', () => {
  const root = document.body
  root.innerHTML = '<div id="first"><strong>未完成</strong></div><div id="second"><strong>已完成</strong></div>'
    + '<nav id="steps"><button class="step done"><b>1</b>测试</button><button class="step current"><b>2</b>练习</button></nav>'
    + '<div id="feedback"><b>再想想</b>看看边缘</div>'
  const records: Record<string, ComponentAuthorRecord> = {}
  controller = createDomAuthoring(root, { records: () => records })
  const edit = (query: string, text: string) => {
    const { authorKey, record, bindingStatus } = controller.describe(root.querySelector(query)!.lastChild!)!
    expect(bindingStatus).toBe('bound')
    records[authorKey] = { ...record, overrides: { text } }
    controller.refresh()
  }
  edit('#first strong', '尚未开始')
  edit('.step.done', '测验')
  edit('#feedback', '观察边缘')
  expect(root.querySelector('#feedback')!.innerHTML).toBe('<b>再想想</b>观察边缘')
  root.querySelectorAll('strong').forEach(node => { node.textContent = '未完成' })
  root.querySelector('nav')!.innerHTML = '<button class="step current"><b>1</b>测试</button><button class="step"><b>2</b>练习</button>'
  root.querySelector('#feedback')!.innerHTML = '<b>接近了</b>看看底部'
  controller.refresh()
  expect([...root.querySelectorAll('strong')].map(s => s.textContent)).toEqual(['尚未开始', '未完成'])
  expect(root.querySelector('nav')!.textContent).toBe('1测验2练习')
  expect(root.querySelector('#feedback')!.innerHTML).toBe('<b>接近了</b>看看底部')
})
