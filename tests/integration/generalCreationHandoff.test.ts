// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

it('lets ordinary chat compose without a recipe, take the live manuscript in one tool-free request and save editable HTML', async () => {
  const disk = '三号展厅', current = '七号展厅'
  const plan = { materials: ['brief.txt'], tasks: [{ name: '网页', task: '呈现材料中的新场地', output: { path: 'index.html' } }] }
  const html = '<!doctype html><meta charset="utf-8"><button>揭晓</button><output></output>' +
    `<script>document.querySelector('button').onclick=()=>document.querySelector('output').value='${current}'</script>`
  const { workspaceRoot, requests, runs, host, send } = await creationWorkspace(n =>
    n === 1 ? { name: 'tools.load', input: { names: ['workflow'] } }
      : n === 2 ? { name: 'workflow', input: { action: 'start', plan } }
      : n === 3 ? html : '完成')
  const source = join(workspaceRoot, 'brief.txt'), target = join(workspaceRoot, 'index.html')
  await writeFile(source, disk)
  const brief = await host.open(source)
  await host.internalAPI.dispatch({ operationId: randomUUID(), actor: 'human', documentId: brief.documentId,
    epoch: brief.epoch, baseRevision: brief.revision, mutation: { type: 'command', command: { type: 'markdown.replace', source: current } } })
  const instruction = '根据 brief.txt 做一个点按揭晓新场地的网页，保存为 index.html。'
  const end = await send(instruction)
  const diagnostic = JSON.stringify({ status: end.status, failure: end.failure, results: end.tools.map(t => t.result) })
  expect(requests[0]?.tools?.map(t => t.name) ?? [], diagnostic).toContain('tools.load')
  expect(requests[1]?.tools?.map(t => t.name), diagnostic).toEqual(['workflow', 'tools.load'])
  expect(end.status, diagnostic).toBe('completed')
  expect(end.workflow?.status).toBe('completed')
  // The parent paid for discovery and explicit delegation. Only the author is a direct return.
  expect(requests, diagnostic).toHaveLength(3)
  expect(end.requests).toHaveLength(2)
  const childIds = Object.values(end.workflow!.nodes).flatMap(n => n.childRunId ?? [])
  expect(childIds).toHaveLength(1)
  const child = await runs.read(childIds[0])
  expect(child?.requests.map(r => r.requestId)).toEqual([requests[2].requestId])
  expect(child?.tools).toEqual([])
  const author = JSON.parse(serializeModelPayload(requests[2]))
  expect(author.tools ?? []).toHaveLength(0)
  expect(JSON.stringify(author.messages)).toContain(current)
  expect(JSON.stringify(author.messages)).not.toMatch(/三号展厅|__task_requirements|delegate\.agent/)
  expect(await readFile(source, 'utf8')).toBe(disk)
  expect(host.registry.get(brief.documentId).read()).toMatchObject({ dirty: true, model: { source: current } })

  const saved = await host.open(target)
  if (saved.model.kind !== 'text') throw Error('Expected editable HTML source')
  expect(saved.model.source).toContain('<button>揭晓</button>')
  await host.internalAPI.dispatch({ operationId: randomUUID(), actor: 'human', documentId: saved.documentId,
    epoch: saved.epoch, baseRevision: saved.revision, mutation: { type: 'command', command: { type: 'markdown.replace',
      source: saved.model.source.replace('揭晓', '查看场地') } } })
  await host.internalAPI.save(saved.documentId)
  await host.operate({ type: 'close', documentId: saved.documentId })
  const reopened = await host.open(target)
  expect(reopened).toMatchObject({ dirty: false, model: { source: expect.stringContaining('查看场地') } })
  const page = new JSDOM(await readFile(target, 'utf8'), { runScripts: 'dangerously' })
  try {
    const doc = page.window.document
    doc.querySelector('button')!.click()
    expect(doc.querySelector('output')!.value).toBe(current)
  } finally { page.window.close() }
})

it('can leave a requested plan menu for ordinary work without starting a plan or writing a reply as source', async () => {
  const { send, requests } = await creationWorkspace(n =>
    n === 1 ? { name: 'tools.load', input: { names: ['workflow'] } }
      : n === 2 ? { name: 'tools.load', input: {} } : '<html><p>只作示例</p></html>')
  const end = await send('看一下创作能力，给我一个示例代码就好。')
  expect(requests[2]?.tools?.map(tool => tool.name)).toContain('file.write')
  expect(end.workflow).toBeUndefined()
  expect(end.tools.map(t => t.call.name)).toEqual(['tools.load', 'tools.load'])
  expect(end.status).toBe('completed')
})
