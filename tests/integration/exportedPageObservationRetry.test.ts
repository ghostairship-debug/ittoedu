// @vitest-environment node
import { readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished } from 'vitest'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'
import { isSourceDocumentModel } from '../../src/shared/workbench/document'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

const write = (body: string) => ({ name: 'write', input: { to: 'index.html', offline: 'show.html', body } })
const observe = (page: string, width: number) => ({ name: 'run', input: { page, size: [width, 800], detail: 'state' } })
const readResource = async () => { throw Error('State checks need no images') }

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

it.each(['missing', 'Reset', 'Submit'])('only settles the requested delivery action when it ran (%s)', async retry => {
  const prior = '<!doctype html><button id="previous">Submit</button>'
  const delivered = retry === 'missing' ? '<!doctype html><h1>Survey</h1>'
    : '<!doctype html><button id="send">Submit</button><button id="clear">Reset</button>'
  const clicks: string[] = []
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
          button.addEventListener('click', () => clicks.push(basename(binding.path) + '/' + button.textContent))
          button.click()
        }
        return { source: 'isolated-html-preview', identity: { documentId, epoch, revision },
          detail: 'state', viewport: { width: 1280, height: 800 }, readyState: 'complete', errors: [],
          elements: [...document.querySelectorAll('button')].map(button => ({
            handle: button.id, label: button.textContent, tag: 'button', role: 'button',
          })),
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
    if (turn === 3) return click(retry)
    return '本轮结束。'
  }, undefined, false, preview, true)
  if (retry !== 'missing') await writeFile(join(workspaceRoot, 'prior.html'), prior)
  const run = await send('导出 show.html，并在交付页上点一次 Submit。')
  const checks = run.tools.filter(t => t.call.name === 'view.check')
  if (retry === 'missing') {
    expect(clicks).toEqual([])
    expect(checks[0]?.result).toMatchObject({ data: { check: { appliedSteps: [],
      steps: [{ result: { code: 'view-check-target-missing' } }] } } })
  } else {
    expect(run.tools.find(t => t.call.name === 'view.observe')?.result).toMatchObject({
      data: { elements: [{ handle: 'previous', label: 'Submit' }] },
    })
    expect(checks[0]?.result).toMatchObject({ data: { check: { initial: { code: 'observation-stale' } } } })
    expect(checks[1]?.result).toMatchObject({ data: { check: { appliedSteps: [0] } } })
    expect(clicks).toEqual(['show.html/' + retry])
  }
  expect(run.status, run.remainingGoal?.join('\n')).toBe(retry === 'Submit' ? 'completed' : 'partial')
})
