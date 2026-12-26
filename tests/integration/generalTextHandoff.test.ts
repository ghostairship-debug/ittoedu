// @vitest-environment node
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

it('publishes independent text sources from one tool-free reply each without parsing a bundled response', async () => {
  const files = [
    { path: 'app/theme.css', text: '.star { color: teal }' },
    { path: 'app/main.js', text: 'export const label = "星图"' },
    { path: 'README.md', text: '# 星图\n\n```js\nopenMap()\n```' },
  ]
  const plan = { materials: ['brief.txt'], tasks: files.map(({ path }) => ({
    name: path, task: '根据材料创作这一项', output: { path, format: 'text' },
  })) }
  const { workspaceRoot, requests, runs, send } = await creationWorkspace((turn, request) => {
    if (turn === 1) return { name: 'tools.load', input: { names: ['workflow'] } }
    if (turn === 2) return { name: 'workflow', input: { action: 'start', plan } }
    return files.find(file => JSON.stringify(request.messages).includes(file.path))?.text ?? '完成'
  })
  await writeFile(join(workspaceRoot, 'brief.txt'), '星图')
  const end = await send('按 brief.txt 分别交付 app/theme.css、app/main.js 与 README.md。')
  const diagnostic = JSON.stringify({ status: end.status, failure: end.failure, nodes: end.workflow?.nodes })
  expect(end.status, diagnostic).toBe('completed')
  const children = Object.values(end.workflow!.nodes).flatMap(node => node.childRunId ?? [])
  expect(children, diagnostic).toHaveLength(files.length)
  for (const id of children) {
    const child = await runs.read(id)
    expect(child?.requests).toHaveLength(1)
    expect(child?.tools).toEqual([])
    const request = requests.find(item => item.requestId === child!.requests[0].requestId)!
    const body = JSON.parse(serializeModelPayload(request))
    expect(body.tools ?? []).toHaveLength(0)
    expect(JSON.stringify(body.messages)).toContain('星图')
  }
  for (const file of files) expect(await readFile(join(workspaceRoot, file.path), 'utf8')).toBe(file.text)
})
