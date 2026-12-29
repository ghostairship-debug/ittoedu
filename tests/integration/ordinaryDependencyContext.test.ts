// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import { ordinaryPage } from '../../src/main/workbench/execution/ordinaryReply'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

const entry = '<h1>实验室</h1><script src="data.js"></script><script src="scene.js"></script>'
const data = 'const size = 4'
const body = '\nreturn "' + '🌊'.repeat(6800) + '"\n'
const code = 'const label = "🪁";\nfunction renderScene() {' + body + '}\nfunction step() { return size + 1 }'
const path = 'scene.js'

async function setup(work: Awaited<ReturnType<typeof creationWorkspace>>, script = code, page = entry) {
  const { workspaceRoot, host } = work
  await writeFile(join(workspaceRoot, path), script)
  await writeFile(join(workspaceRoot, 'data.js'), data)
  const html = join(workspaceRoot, 'page.html')
  await writeFile(html, page)
  const { documentId, epoch, revision } = await host.open(html)
  return [{ documentId, epoch, revision, writable: [{ kind: 'document' as const }] }]
}

it('indexes oversized dependencies before handoff and lets the author read and patch the exact source', async () => {
  const label = '下午四点'
  const script = 'const values = [' + '0,'.repeat(35000) + '1];\ndocument.title = "' + label + '"'
  const css = '/*' + '长样式'.repeat(4000) + '*/body{margin:0}'
  const page = '<link rel="stylesheet" href="board.css">' + entry
  const work = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'produce', input: { action: 'edit', project: true, to: 'page.html' } }
    if (turn === 2) return { name: 'read', input: { from: path, find: ['document.title'] } }
    if (turn === 3) return '<<<patch scene.js>>>\n[{"old":"下午四点","text":"下午五点"}]'
    return '已更新'
  }, undefined, true)
  await writeFile(join(work.workspaceRoot, 'board.css'), css)
  const run = await work.send('标题时间推迟一小时', undefined, await setup(work, script, page))
  const first = work.requests[0].messages.map(m => m.content).join('\n')
  expect(first).toContain(page)
  expect(first).toContain(data)
  expect(first).toContain('"path":"scene.js","version":"sha256:')
  for (const source of [script, css]) expect(first).toContain('UTF-16 全长 ' + source.length)
  expect(first).not.toMatch(/长样式|0,0,0,0|下午四点/)
  expect(work.requests[1].tools?.map(t => t.name)).toEqual(['read'])
  expect(work.requests[2].messages.find(m => m.role === 'tool')?.content).toContain(script.slice(script.indexOf('document')))
  expect(await readFile(join(work.workspaceRoot, path), 'utf8')).toBe(script.replace(label, '下午五点'))
  expect(run.tools.some(t => t.call.name === 'file.patch')).toBe(true)
})

// Exercise the direct file.* menu separately from the production handoff above.
it('shows the small page, data and short functions, then reads a folded body by its exact UTF-16 location and patches locally', async () => {
  const work = await creationWorkspace((turn, request) => {
    if (turn === 1) {
      const first = JSON.stringify(request.messages)
      const [, offset, limit] = first.match(/@([0-9]+)\+([0-9]+)/) ?? []
      return { name: 'file.read', input: { path, offset: Number(offset), limit: Number(limit) } }
    }
    if (turn === 2) return { name: 'file.patch', input: { path, oldText: 'size + 1', newText: 'size + 2' } }
    return '已更新'
  }, undefined, false)
  const docs = await setup(work)
  const run = await work.send('调整步长', undefined, docs)
  const first = work.requests[0].messages.map(m => m.content).join('\n')
  expect(first).toContain(entry)
  expect(first).toContain(data)
  expect(first).toContain('function step() { return size + 1 }')
  expect(first).toContain('function renderScene()')
  expect(first).not.toContain('🌊')
  expect(JSON.stringify(work.requests[1].messages).split('🌊')).toHaveLength(6801)
  expect(run.tools[0].result).toMatchObject({ kind: 'read', data: { text: body } })
  expect(await readFile(join(work.workspaceRoot, path), 'utf8')).toBe(code.replace('size + 1', 'size + 2'))
})

it('only promotes a folded script to a rewrite basis after its complete source reaches the author', async () => {
  const replacement = code.replace('size + 1', 'size + 3')
  const work = await creationWorkspace(turn => {
    if (turn === 1 || turn === 3) return { name: 'file.write', input: { mode: 'replace', path, content: turn === 1 ? 'lost' : replacement } }
    if (turn === 2) return { name: 'file.read', input: { path, limit: code.length } }
    return '已更新'
  }, undefined, false)
  const run = await work.send('替换脚本', undefined, await setup(work))
  expect(run.tools[0].result).toMatchObject({ kind: 'error', message: expect.stringContaining('节选') })
  expect(run.tools[1].result).toMatchObject({ kind: 'read', data: { text: code } })
  expect(await readFile(join(work.workspaceRoot, path), 'utf8')).toBe(replacement)
})

it('deduplicates a retained projection and delivers the actual unsaved dependency when it changes', async () => {
  const work = await creationWorkspace(() => '看过了')
  const docs = await setup(work)
  const run = await work.send('只讨论', undefined, docs)
  const { host } = work
  const page = host.registry.get(docs[0].documentId).read()
  const reader = { registry: host.registry, files: new AgentFileService(host) }
  const input = { ...run.input, capabilityProfile: undefined }
  const before = (await ordinaryPage(input, page, run.runId, reader))!
  const first = before.indexedMaterial!()!
  expect(first.material).not.toContain('🌊')
  const next = before.indexedMaterial!(first.files)!
  expect(before.pageFacts!(first.files, next.files)).not.toContain('renderScene')
  const script = await host.open(join(work.workspaceRoot, path))
  const source = code.replace('🌊', '未存手改')
  await host.internalAPI.dispatch({ documentId: script.documentId, epoch: script.epoch, baseRevision: script.revision,
    operationId: randomUUID(), actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source } } })
  const changed = (await ordinaryPage(input, page, run.runId, reader))!
  expect(changed.indexedMaterial!(first.files)).toBeUndefined()
  expect(changed.pageFacts!(first.files)).toContain(source)
  expect(changed.pageFacts!(first.files)).not.toContain(data)
  expect(await readFile(join(work.workspaceRoot, path), 'utf8')).toBe(code)
})
