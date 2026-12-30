// @vitest-environment node
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

it.each(['ready', 'fault', 'before preview', 'edited'])('hands off the actual copy preview after a lesson conflict (%s)', async mode => {
  const fault = mode === 'fault'
  const early = mode === 'before preview'
  const clicks: string[] = []
  const label = '挑选观测点', answer = '谷地海拔较低', message = '无法读取山脊图层'
  const preview: HostToolServices['htmlActions'] = {
    execute: async (_, { documentId, epoch, revision, binding }, action) => {
      const path = binding.kind === 'file' ? binding.path : ''
      const copy = path.includes('交付副本')
      const applied = action.name === 'html.click'
      if (applied) clicks.push(path)
      const text = copy ? applied ? answer : label : '原位置控件'
      return { source: 'isolated-html-preview', identity: { documentId, epoch, revision, loadId: 'trial' },
        viewport: { width: 1280, height: 800 }, readyState: 'complete', structure: [text],
        errors: copy && (fault || early) ? [{ level: 'error', message }] : [],
        elements: [{ handle: 'step', tag: 'button', role: 'button', label: text, text, interactive: true, editable: false, visible: true }],
        ...(applied && { actionReceipt: { dispatch: 'dispatched', application: 'applied', observation: 'complete', goal: 'unverified' } }) }
    },
    readResource: async () => { throw Error('state only') },
  }
  const job = { name: 'produce', input: { action: 'edit', project: true, lesson: true, to: 'index.html', offline: 'show.html' } }
  const patch = '<<<patch index.html>>>\n[{"old":"寒假","text":"暑假"}]'
  const trial = { name: 'run', input: { detail: 'state', input: [{ target: label }] } }
  const turns = [job, patch, { name: 'exportCopy', input: {} }, ...(fault || early ? [] : [trial])]
  const { host, send, requests, workspaceRoot } = await creationWorkspace(async i => {
    if (mode === 'edited' && i === 4) await editCopy()
    return turns[i - 1] ?? '已另存。'
  }, undefined, true, preview, true)
  const old = join(workspaceRoot, 'show.html'), copy = join(workspaceRoot, '交付副本', 'show.html')
  const editCopy = async () => {
    const { documentId, epoch, revision } = await host.open(copy)
    await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: 'teacher-edit', actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source: '<button>教师刚改的题目</button>' } } })
  }
  if (early) {
    const execute = host.tools.execute.bind(host.tools)
    host.tools.execute = async (...args) => {
      const call = args[2]
      if (call.name === 'view.observe' && (call.input as { path?: string }).path === copy) await editCopy()
      return execute(...args)
    }
  }
  await writeFile(join(workspaceRoot, 'index.html'), '<!doctype html><title>寒假</title><button>观测</button>')
  await writeFile(old, '老师保留稿')
  const run = await send('改为暑假，原稿和 show.html 都更新，冲突另存，试一下学生选点。')
  expect(await readFile(old, 'utf8')).toBe('老师保留稿')
  expect(await readFile(copy, 'utf8')).toContain('暑假')
  expect(run.status).toBe('partial')
  const handoff = requests[3]!.messages.map(m => m.content).join('\n')
  expect(handoff).not.toContain('原位置控件')
  if (early) {
    expect(host.registry.findOpenFile(copy)?.readIdentity().dirty).toBe(true)
    expect(handoff).toContain('交付页已变化')
    expect(handoff).not.toContain(label)
    expect(handoff).not.toContain(message)
    expect(requests[3]!.tools?.map(t => t.name) ?? []).not.toContain('run')
    return
  }
  const view = run.tools.find(t => t.call.name === 'view.observe' && (t.call.input as { path: string }).path === copy)
  expect(view?.result).toMatchObject({ kind: 'read', data: { structure: [label], errors: fault ? [{ message }] : [] } })
  if (fault) expect(handoff).toContain(message)
  else if (mode === 'edited') {
    expect(host.registry.findOpenFile(copy)?.readIdentity().dirty).toBe(true)
    expect(clicks).toEqual([])
    expect(JSON.stringify(requests[4]?.messages)).toContain('observation-stale')
    expect(JSON.stringify(requests[4]?.messages)).not.toContain(answer)
  } else {
    expect(requests[3]!.tools?.map(t => t.name)).toContain('run')
    expect(clicks).toEqual([copy])
    expect(JSON.stringify(requests[4]?.messages)).toContain(answer)
    expect(handoff).toContain(label)
  }
})
