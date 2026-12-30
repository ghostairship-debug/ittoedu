// @vitest-environment node
import { readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished, vi } from 'vitest'
import { HostToolCoordinator, type HostToolServices } from '../../src/core/tools/HostToolServices'
import { isSourceDocumentModel } from '../../src/shared/workbench/document'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

const write = (body: string) => ({ name: 'write', input: { to: 'index.html', offline: 'show.html', body } })
const observe = (page: string, width: number) => ({ name: 'run', input: { page, size: [width, 800], detail: 'state' } })
const readResource = async () => { throw Error('State checks need no images') }

it.each([600, 1280, undefined])('uses the observed action viewport when a retry omits size (actual width %s)', async width => {
  const check = (sized: boolean) => ({ name: 'run', input: { page: 'show.html', detail: 'state',
    ...(sized && { size: [600, 800] }), input: [{ target: '提交' }] } })
  let failed = false, clicks = 0
  const { send } = await creationWorkspace(turn => {
    if (turn === 1) return [write('<!doctype html><button>提交</button>'), check(true)]
    if (turn === 2) return check(false)
    return '检查结束。'
  }, undefined, false, { readResource, execute: async (_, { documentId, epoch, revision }, action) => {
    if (!failed) { failed = true; throw Error('暂未载入页面') }
    const click = action.name === 'html.click'
    if (click) clicks++
    return { source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail: 'state',
      ...(width !== undefined && { viewport: { width, height: 800 } }), readyState: 'complete', errors: [],
      elements: [{ handle: 'submit', tag: 'button', role: 'button', label: '提交' }],
      ...(click && { actionReceipt: { dispatch: 'dispatched', application: 'applied', observation: 'complete' } }) }
  } }, true)
  const run = await send('导出 show.html，在 600 × 800 下点击提交。')
  const retry = run.tools.filter(tool => tool.call.name === 'view.check')[1]!
  expect(retry.call.input).not.toHaveProperty('viewport')
  expect(clicks).toBe(1)
  const step = (retry.result as { data: { check: { steps: { viewport?: { width: number } }[] } } }).data.check.steps[0]!
  expect(step.viewport?.width).toBe(width)
  expect(run.status, run.remainingGoal?.join('\n')).toBe(width === 600 ? 'completed' : 'partial')
})

it.each(['none', 'same batch', 'next turn'])('only a later observation can settle a failed post-submit view (retry %s)', async retry => {
  let clicked = false, failed = false
  const seen: string[] = []
  const view = () => observe('show.html', 600)
  const { send } = await creationWorkspace(turn => {
    if (turn === 1) return [write('<!doctype html><button>提交</button>'), view(),
      { name: 'run', input: { page: 'show.html', detail: 'state', input: [{ target: '提交' }] } },
      view(), ...(retry === 'same batch' ? [view()] : [])]
    if (turn === 2 && retry === 'next turn') return view()
    return '检查结束。'
  }, undefined, false, { readResource, execute: async (_, { documentId, epoch, revision }, action) => {
    const viewport = (action.input as { viewport?: { width: number; height: number } }).viewport
    if (action.name === 'html.observe' && viewport) seen.push(clicked ? 'after' : 'before')
    if (action.name === 'html.observe' && clicked && !failed) { failed = true; throw Error('提交后观察暂不可用') }
    const click = action.name === 'html.click'
    if (click) clicked = true
    return { source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail: 'state',
      viewport: viewport ?? { width: 600, height: 800 }, readyState: 'complete', errors: [],
      elements: [{ handle: 'submit', tag: 'button', role: 'button', label: '提交' }],
      ...(click && { actionReceipt: { dispatch: 'dispatched', application: 'applied', observation: 'complete' } }) }
  } }, true)
  const run = await send('导出 show.html，检查 600 × 800 下的提交前后状态。')
  expect(failed).toBe(true)
  expect(seen).toEqual(retry === 'none' ? ['before', 'after'] : ['before', 'after', 'after'])
  expect(run.status, run.remainingGoal?.join('\n')).toBe(retry === 'none' ? 'partial' : 'completed')
})

it.each([
  { finish: false, retry: undefined }, { finish: true, retry: 600 },
  { finish: false, retry: 600 }, { finish: true, retry: 1280 },
])('settles a viewport error by the actual delivery observation (finish=$finish, retry=$retry)', async ({ finish, retry }) => {
  const seen: number[] = []
  const preview: HostToolServices['htmlActions'] = {
    readResource,
    execute: async (_, { documentId, epoch, revision, binding }, action) => {
      if (binding.kind !== 'file' || basename(binding.path) !== 'show.html') throw Error('Expected the exported page')
      const { viewport } = action.input as { viewport: { width: number; height: number } }
      seen.push(viewport.width)
      if (seen.length === 1) throw Error('观察视口尚未达到请求尺寸 600×800；实际 1280×800，本次尺寸检查未完成')
      return { source: 'isolated-html-preview', identity: { documentId, epoch, revision },
        detail: 'state', viewport, readyState: 'complete', errors: [], elements: [] }
    },
  }
  const { send } = await creationWorkspace(turn => {
    if (turn === 1) return [
      { name: 'write', input: { ...write('<!doctype html><h1>交付页</h1>').input, finish } },
      observe('show.html', 600),
    ]
    if (turn === 2 && retry) return observe('show.html', retry)
    return '查看结束。'
  }, undefined, false, preview, true)
  const run = await send('导出 show.html，在 600 × 800 检查交付页状态。')
  const views = run.tools.filter(tool => tool.call.name === 'view.observe')
  expect(seen).toEqual(retry ? [600, retry] : [600])
  expect(views[0]?.result).toMatchObject({ kind: 'error', message: expect.stringContaining('观察视口') })
  if (retry) expect(views[1]?.result).toMatchObject({ kind: 'read', data: { viewport: { width: retry } } })
  expect(run.status, run.remainingGoal?.join('\n')).toBe(retry === 600 ? 'completed' : 'partial')
})

it.each(['restored', 'still dirty', 'teacher saved', 'other page', 'other size'])(
  'only settles an interrupted export observation on its actual page and viewport (%s)', async scenario => {
    const seen: string[] = []
    const preview: HostToolServices['htmlActions'] = {
      readResource,
      execute: async (_, { documentId, epoch, revision, binding }, action) => {
        const { viewport } = action.input as { viewport: { width: number; height: number } }
        if (binding.kind !== 'file') throw Error('Expected a file')
        seen.push(basename(binding.path) + '/' + viewport.width)
        return { source: 'isolated-html-preview', identity: { documentId, epoch, revision },
          detail: 'state', viewport, readyState: 'complete', errors: [], elements: [] }
      },
    }
    const { host, workspaceRoot, send } = await creationWorkspace(async turn => {
      if (turn === 1) return [write('<!doctype html><h1>交付页</h1>'), observe('show.html', 600)]
      if (turn === 2) {
        const { documentId, epoch, revision } = host.registry.findOpenFile(show)!.read()
        if (scenario === 'teacher saved') await host.internalAPI.save(documentId)
        else if (scenario !== 'still dirty') {
          await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: 'undo', actor: 'human',
            mutation: { type: 'undo' } })
        }
        return observe(scenario === 'other page' ? 'index.html' : 'show.html', scenario === 'other size' ? 1280 : 600)
      }
      return '本轮查看结束。'
    }, undefined, false, preview, true)
    const show = join(workspaceRoot, 'show.html')
    const execute = host.tools.execute.bind(host.tools)
    let edited = false
    host.tools.execute = async (...args) => {
      if (!edited && args[2].name === 'view.observe') {
        edited = true
        const { documentId, epoch, revision } = await host.open(show)
        await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: 'teacher', actor: 'human',
          mutation: { type: 'command', command: { type: 'markdown.replace', source: '<h1>教师草稿</h1>' } } })
      }
      return execute(...args)
    }
    const run = await send('导出 show.html，并在 600 × 800 查看交付页状态。')
    const views = run.tools.filter(t => t.call.name === 'view.observe')
    expect(views[0]?.result).toMatchObject({ kind: 'error', code: 'observation-stale' })
    expect(await readFile(show, 'utf8')).toContain(scenario === 'teacher saved' ? '教师草稿' : '交付页')
    expect(host.registry.findOpenFile(show)?.read().dirty).toBe(scenario === 'still dirty')
    if (scenario === 'still dirty' || scenario === 'teacher saved') {
      expect(views[1]?.result).toMatchObject({ kind: 'error', code: 'observation-stale' })
      expect(seen).toEqual([])
    } else {
      expect(views[1]?.result).toMatchObject({ kind: 'read' })
      expect(seen).toEqual([scenario === 'other page' ? 'index.html/600' : scenario === 'other size' ? 'show.html/1280' : 'show.html/600'])
    }
    expect(run.status, run.remainingGoal?.join('\n')).toBe(scenario === 'restored' ? 'completed' : 'partial')
  })

it('records applied actions without asserting the result of an unchecked submit', async () => {
  let dom: JSDOM | undefined
  onTestFinished(() => dom?.window.close())
  const preview: HostToolServices['htmlActions'] = {
    readResource,
    execute: async (_, { documentId, epoch, revision }, action) => {
      const { model } = host.registry.get(documentId).read()
      if (!isSourceDocumentModel(model)) throw Error('Expected an HTML page')
      dom ??= new JSDOM(model.source, { runScripts: 'dangerously' })
      const document = dom.window.document
      const field = document.querySelector('input')!
      if (action.name === 'html.input') field.value = (action.input as { value: string }).value
      if (action.name === 'html.click') document.querySelector('button')!.click()
      return { source: 'isolated-html-preview', identity: { documentId, epoch, revision },
        detail: 'state', viewport: { width: 1280, height: 800 }, readyState: 'complete', errors: [],
        elements: [{ handle: 'field', tag: 'input', role: 'textbox', label: '答案', editable: true, value: field.value },
          { handle: 'send', tag: 'button', role: 'button', label: '提交' }],
        ...(action.name !== 'html.observe' && { actionReceipt: { dispatch: 'dispatched', application: 'applied',
          observation: 'complete', ...(action.name === 'html.input' && { goal: 'achieved' }) } }) }
    },
  }
  const { host, send } = await creationWorkspace(turn => turn === 1 ? [
    write('<!doctype html><input aria-label="答案"><button onclick="this.textContent=this.previousElementSibling.value">提交</button>'),
    { name: 'run', input: { page: 'show.html', detail: 'state', input: [{ target: '答案', text: '3' }, { target: '提交' }] } },
  ] : '已输入并点击。', undefined, false, preview, true)
  const run = await send('导出 show.html，填入答案 3 并点击提交，只要求执行动作。')
  expect(dom?.window.document.querySelector('button')?.textContent).toBe('3')
  expect(run.tools.find(t => t.call.name === 'view.check')?.result).toMatchObject({
    data: { check: { status: 'unverified', appliedSteps: [0, 1], expectedSteps: [0], matchedSteps: [0] } },
  })
  expect(run.status, run.remainingGoal?.join('\n')).toBe('completed')
})

it.each(['missing', 'Reset', 'Submit', 'first', 'second', 'only'])('only settles the requested delivery action when it ran (%s)', async retry => {
  const repeated = ['first', 'second', 'only'].includes(retry)
  const prior = '<!doctype html>' + (repeated ? '<button id="old-first">Submit</button>' : '') + '<button id="previous">Submit</button>'
  const delivered = retry === 'missing' ? '<!doctype html><h1>Survey</h1>'
    : retry === 'only' ? '<!doctype html><button id="only">Submit</button>'
    : repeated ? '<!doctype html><button id="first">Submit</button><button id="second">Submit</button>'
    : '<!doctype html><button id="send">Submit</button><button id="clear">Reset</button>'
  const clicks: string[] = []
  let controls: ReturnType<HostToolCoordinator['viewActionElements']>
  if (repeated) {
    const lookup = vi.spyOn(HostToolCoordinator.prototype, 'viewActionElements')
      .mockImplementation((_, handle) => controls?.some(e => e.handle === handle) ? controls : undefined)
    onTestFinished(() => { lookup.mockRestore() })
  }
  const preview: HostToolServices['htmlActions'] = {
    readResource,
    execute: async (_, { documentId, epoch, revision, binding }, action) => {
      if (binding.kind !== 'file') throw Error('Expected a file')
      const dom = new JSDOM(await readFile(binding.path, 'utf8'))
      try {
        const document = dom.window.document
        const click = action.name === 'html.click'
        if (click) {
          const button = document.getElementById((action.input as { handle: string }).handle)!
          button.addEventListener('click', () => clicks.push(basename(binding.path) + '/' + (repeated ? button.id : button.textContent)))
          button.click()
        }
        controls = [...document.querySelectorAll('button')].map((button, i) => ({
          handle: button.id, label: button.textContent, tag: 'button', role: 'button', text: button.textContent,
          editable: false, rect: { x: i * 120, y: 30, width: 80, height: 24 },
        }))
        return { source: 'isolated-html-preview', identity: { documentId, epoch, revision },
          detail: 'state', viewport: { width: 1280, height: 800 }, readyState: 'complete', errors: [], elements: controls,
          ...(click && { actionReceipt: { dispatch: 'dispatched', application: 'applied', observation: 'complete' } }) }
      } finally { dom.window.close() }
    },
  }
  const click = (target: string | { handle: string }) => ({ name: 'run', input: {
    page: 'show.html', detail: 'state', input: [{ target }],
  } })
  const { workspaceRoot, send } = await creationWorkspace(turn => {
    if (retry === 'missing') return turn === 1 ? [write(delivered), click('Submit')] : '本轮结束。'
    if (turn === 1) return observe('prior.html', 1280)
    if (turn === 2) return [write(delivered), click({ handle: 'previous' })]
    if (turn === 3) return repeated ? observe('show.html', 1280) : click(retry)
    if (turn === 4 && repeated) return click({ handle: retry })
    return '本轮结束。'
  }, undefined, false, preview, true)
  if (retry !== 'missing') await writeFile(join(workspaceRoot, 'prior.html'), prior)
  const run = await send(repeated ? '导出 show.html，并在交付页上点第二个 Submit。' : '导出 show.html，并在交付页上点一次 Submit。')
  const checks = run.tools.filter(t => t.call.name === 'view.check')
  if (retry === 'missing') {
    expect(clicks).toEqual([])
    expect(checks[0]?.result).toMatchObject({ data: { check: { appliedSteps: [],
      steps: [{ result: { code: 'view-check-target-missing' } }] } } })
  } else {
    expect(run.tools.find(t => t.call.name === 'view.observe')?.result).toMatchObject({
      data: { elements: [...(repeated ? [{ handle: 'old-first' }] : []), { handle: 'previous', label: 'Submit' }] },
    })
    expect(checks[0]?.result).toMatchObject({ data: { check: { initial: { code: 'observation-stale' } } } })
    expect(checks[1]?.result).toMatchObject({ data: { check: { appliedSteps: [0] } } })
    expect(clicks).toEqual(['show.html/' + retry])
  }
  expect(run.status, run.remainingGoal?.join('\n')).toBe(retry === 'Submit' || retry === 'second' ? 'completed' : 'partial')
})
