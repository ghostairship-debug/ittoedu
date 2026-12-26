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

async function setup(work: Awaited<ReturnType<typeof creationWorkspace>>) {
  const { workspaceRoot, host } = work
  await writeFile(join(workspaceRoot, path), code)
  await writeFile(join(workspaceRoot, 'data.js'), data)
  const html = join(workspaceRoot, 'page.html')
  await writeFile(html, entry)
  const { documentId, epoch, revision } = await host.open(html)
  return [{ documentId, epoch, revision, writable: [{ kind: 'document' as const }] }]
}

it('shows the small page, data and short functions, then reads a folded body by its exact UTF-16 location and patches locally', async () => {
  const work = await creationWorkspace((turn, request) => {
    if (turn === 1) {
      const first = JSON.stringify(request.messages)
      const [, offset, limit] = first.match(/@([0-9]+)\+([0-9]+)/) ?? []
      return { name: 'file.read', input: { path, offset: Number(offset), limit: Number(limit) } }
    }
    if (turn === 2) return { name: 'file.patch', input: { path, oldText: 'size + 1', newText: 'size + 2' } }
    return '已更新'
  })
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
  })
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
