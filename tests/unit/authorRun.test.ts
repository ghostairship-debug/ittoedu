// @vitest-environment node
import Ajv from 'ajv/dist/2020.js'
import { expect, it } from 'vitest'
import { ordinaryTools, withInteractiveCreation } from '../../src/core/tools/ordinaryTools'
import { explorationTool } from '../../src/main/workbench/execution/authorExploration'
import { authorRun, resolveAuthorRun } from '../../src/main/workbench/execution/authorRun'

const tools = [...ordinaryTools.map(withInteractiveCreation), explorationTool]
const parse = (input: unknown) => resolveAuthorRun(input, tools)
const page = 'out.html'
const size = [390, 844]
const viewport = { width: 390, height: 844 }

it('offers the actual inputs on the first turn and routes a page view without a rehearsal or action', () => {
  const run = authorRun(tools)!
  expect(run.name).toBe('run')
  expect(run.inputSchema.properties).toHaveProperty('input.items.properties.secondTouch')
  expect(run.inputSchema.properties).toHaveProperty('input.items.properties.keys')
  expect(parse({ page, size })).toEqual({ call: { name: 'view.observe', input: { path: page, viewport } } })
  expect(parse({ page, detail: 'state' })).toEqual({ call: { name: 'view.observe', input: { path: page, detail: 'state' } } })
  const previewOnly = tools.filter(t => t.name === 'view.observe')
  expect(Object.keys(authorRun(previewOnly)!.inputSchema.properties!)).toEqual(['page', 'size', 'detail'])
  expect(authorRun([])).toBeUndefined()
  for (const request of [{ argv: ['node'] }, { question: '未授权' }, { page, input: [{ target: '提交' }] }])
    expect(() => resolveAuthorRun(request, previewOnly)).toThrow()
  expect(() => resolveAuthorRun({ page, input: [{ target: '提交' }], frames: 200 }, ordinaryTools)).toThrow()
})

it('uses one native preview sequence, with separate evidence for visible text and field values', () => {
  const request = { page, size, frames: 300, input: [
    { target: '开始', within: '第二区', role: 'button', expect: '准备就绪' },
    { target: '名称', text: '', expect: { label: '名称', value: '' } },
    { target: '画板', drag: [[20, 30], [50, 160]], ms: 440, touch: true, secondTouch: [170, 90] },
    { target: '画板', keys: ['ArrowRight', 'Space'], ms: 500 },
  ] }
  const accepts = new Ajv({ strict: false }).compile(authorRun(tools)!.inputSchema)
  expect(accepts(request)).toBe(true)
  expect(parse(request)).toEqual({ call: { name: 'view.check', input: { path: page, viewport, detail: 'auto', frames: { durationMs: 300 },
    steps: [
      { action: 'click', target: { label: '开始', within: '第二区', role: 'button' }, expect: { text: '准备就绪' } },
      { action: 'input', target: { label: '名称' }, value: '', expect: { label: '名称', value: '' } },
      { action: 'drag', target: { label: '画板' }, path: [{ x: 20, y: 30 }, { x: 50, y: 160 }], durationMs: 440,
        pointer: 'touch', withTouch: { x: 170, y: 90 } },
      { action: 'holdKey', target: { label: '画板' }, code: 'ArrowRight', withKey: 'Space', durationMs: 500 },
    ] } } })
  const target = { handle: 'cur-2' }
  expect(parse({ input: [{ target }, { target: '继续' }] })).toMatchObject({ call: { input: {
    detail: 'final', steps: [{ action: 'click', target }, { action: 'click', target: { label: '继续' } }],
  } } })
  expect(() => parse({ input: [{ target: '继续' }, { target }] })).toThrow()
})

it('keeps state checks and explicitly timed final frames in the same action sequence', () => {
  const request = { page, size, detail: 'state', frames: 1000, input: [{ target: '开始' }, { target: '寄出', expect: '双星' }] }
  expect(parse(request)).toEqual({ call: { name: 'view.check', input: {
    path: page, viewport, detail: 'state', frames: { durationMs: 1000 }, steps: [
      { action: 'click', target: { label: '开始' } },
      { action: 'click', target: { label: '寄出' }, expect: { text: '双星' } },
    ],
  } } })
})

it('keeps argv boundaries, the selected source list and the explicit handoff without a second command', () => {
  const argv = ['node', 'build.cjs', 'two words', ''], sources = ['build.cjs', '稿件.txt']
  const command = { name: 'local.run', input: { command: 'node', args: argv.slice(1), sources } }
  const question = '查明启动时需要的本地环境'
  const explore = { name: 'agent.explore', input: { question } }
  expect(parse({ argv, sources })).toEqual({ call: command })
  expect(parse({ argv, sources, question })).toEqual({ call: command, question: explore })
  expect(parse({ page, input: [{ target: '打开' }], question })).toEqual({
    call: { name: 'view.check', input: { path: page, steps: [{ action: 'click', target: { label: '打开' } }] } }, question: explore,
  })
  expect(parse({ question })).toEqual({ call: explore })
  expect(parse({ question, wholeTask: true })).toEqual({ call: { ...explore, input: { question, wholeTask: true } } })
})

it('rejects ambiguous input, unsupported options or invalid native gestures before dispatch', () => {
  const target = '画板', ms = 300, keys = ['Space'], drag = [[0, 0], [80, 45]]
  for (const request of [
    {}, { page, argv: ['node'] }, { page, sources: ['file'] }, { page, frames: 300 },
    { page, frames: 200, detail: 'state' }, { page, size: [390, 1] },
    { question: ' ' }, { question: '调查', wholeTask: true, page }, { wholeTask: true }, { argv: ['node'], args: [] },
    { page, op: 'export' }, { page, input: [{ target, action: 'click' }] },
    ...[{ drag }, { ms }, { keys, ms, drag }, { text: '', ms, keys }, { touch: true }, { drag, ms, touch: false, secondTouch: [0, 0] },
      { drag: [[0, 0]], ms }, { keys: ['Tab'], ms }, { keys: ['Space', 'Escape', 'KeyA'], ms },
    ].map(fields => ({ page, input: [{ target, ...fields }] })),
  ]) expect(() => parse(request)).toThrow()
})
