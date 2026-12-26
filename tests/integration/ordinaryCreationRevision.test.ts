// @vitest-environment node
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

it.each(['revise', 'exit'] as const)('preserves a saved original on an ordinary chat plan change (%s)', async action => {
  const revision = action === 'revise'
  const first = 'index.html'
  const plan = { tasks: [
    { name: '首页', task: '制作入口页', output: { path: first } },
    { name: '说明', task: '制作详细说明页', after: ['首页'], output: { path: 'manual.html' } },
  ] }
  const change = revision ? '保留首页，第二件改为学生练习页。' : '保留已完成的页面，退出流程，不再制作说明页，直接将首页的入口改为学生活动。'
  const saved: string[] = []
  const { workspaceRoot, requests, send } = await creationWorkspace(n => {
    if (n === 1) return { name: 'tools.load', input: { names: ['workflow'] } }
    if (n === 2) return { name: 'workflow', input: { action: 'start', plan } }
    if (n === 3) return '<!doctype html><meta charset="utf-8"><button>入口</button>'
    if (n === 4) return { name: 'workflow', input: revision
      ? { action, revision: 1, reason: change, plan: { tasks: [
          { name: '练习', task: '制作学生练习', after: ['首页'], output: { path: 'practice.html' } },
        ] } }
      : { action } }
    if (revision && n === 5) return '<!doctype html><meta charset="utf-8"><p>学生练习</p>'
    if (!revision && n === 5) return { name: 'file.read', input: { path: first } }
    if (!revision && n === 6) return { name: 'file.patch', input: { path: first, oldText: '入口', newText: '学生活动' } }
    return '完成'
  }, async (engine, runId, path) => {
    saved.push(path)
    if (saved.length === 1) await engine.steer(runId, 'replace-future-work', change)
  })
  const end = await send('先做入口页，再根据入口制作详细说明页。')
  const diagnostic = JSON.stringify({ failure: end.failure, remaining: end.remainingGoal, status: end.status,
    steps: end.tools.map(t => [t.call.name, t.result?.kind === 'error' ? t.result : t.state]),
    workflow: end.workflow?.nodes })
  expect(JSON.stringify(requests[3]?.messages), diagnostic).toContain(change)
  expect(JSON.stringify(requests[3]?.tools?.find(t => t.name === 'workflow')?.inputSchema)).toContain(JSON.stringify(action))
  expect(end.workflow?.status, diagnostic).toBe(revision ? 'completed' : 'exited')
  expect(end.status, diagnostic).toBe('completed')
  expect(end.tools.filter(tool => tool.call.name === 'delegate.agent'), diagnostic).toHaveLength(revision ? 2 : 1)
  expect(saved, diagnostic).toEqual(revision ? [first, 'practice.html'] : [first])
  expect(await readdir(workspaceRoot)).not.toContain('manual.html')
  expect(await readFile(join(workspaceRoot, first), 'utf8')).toContain(revision ? '<button>入口</button>' : '<button>学生活动</button>')
  if (revision) expect(await readFile(join(workspaceRoot, 'practice.html'), 'utf8')).toContain('学生练习')
  else {
    expect(requests[5].tools?.map(tool => tool.name)).toContain('file.patch')
    expect(end.tools.filter(tool => tool.call.name === 'file.patch')).toHaveLength(1)
  }
})
