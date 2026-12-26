// @vitest-environment node
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

it.each(['save', 'read'])('delivers relative materials and sealed text in one author request after %s', async action => {
  const check = action === 'read' ? { name: 'file.read', input: { path: 'inputs/brief.txt', limit: 4 } } : undefined
  const plan = { materials: ['inputs/brief.txt', 'inputs/rows.csv'], tasks: [
    { name: '摘录', task: '摘录要点', output: { path: 'work/notes.md', format: 'text' }, check },
    { name: '正文', task: '结合摘录和原始材料撰写正文', after: ['摘录'], output: { path: 'final.md', format: 'text' } },
  ] }
  const { workspaceRoot, requests, runs, send } = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'file.read', input: { path: 'inputs/brief.txt' } }
    if (turn === 2) return { name: 'tools.load', input: { names: ['workflow'] } }
    if (turn === 3) return { name: 'workflow', input: { action: 'start', plan } }
    return turn === 4 ? 'SEALED_SOURCE' : 'FINAL_TEXT'
  })
  await mkdir(join(workspaceRoot, 'inputs'))
  await writeFile(join(workspaceRoot, 'inputs', 'brief.txt'), 'BRIEF_TEXT')
  await writeFile(join(workspaceRoot, 'inputs', 'rows.csv'), 'name,value\nCSV_TEXT,47')
  const end = await send('先读 inputs/brief.txt，再结合 inputs/rows.csv 交付 work/notes.md 和 final.md。')
  expect(end.status, JSON.stringify(end.failure)).toBe('completed')
  if (check) expect(end.tools.find(tool => tool.call.name === 'file.read' && tool.origin === 'host'
    && (tool.call.input as { path?: string }).path === check.input.path)?.result)
    .toMatchObject({ kind: 'read', data: { text: 'BRIE', truncated: true } })
  const children = Object.values(end.workflow!.nodes).flatMap(node => node.childRunId ?? [])
  expect(children).toHaveLength(2)
  for (const id of children) {
    const child = await runs.read(id)
    expect(child?.requests).toHaveLength(1)
    expect(child?.tools).toEqual([])
    const request = requests.find(item => item.requestId === child!.requests[0].requestId)!
    const body = JSON.parse(serializeModelPayload(request))
    expect(body.tools ?? []).toHaveLength(0)
    const sent = JSON.stringify(body.messages)
    expect(sent.match(/BRIEF_TEXT/g)).toHaveLength(1)
    expect(sent.match(/CSV_TEXT/g)).toHaveLength(1)
    if (sent.includes('final.md')) {
      expect(sent.match(/SEALED_SOURCE/g)).toHaveLength(1)
      expect(sent).toContain('work/notes.md')
      expect(sent).not.toMatch(/requestDigest|operationId|delegate-|__task_requirements/)
    }
  }
  expect(await readFile(join(workspaceRoot, 'work', 'notes.md'), 'utf8')).toBe('SEALED_SOURCE')
  expect(await readFile(join(workspaceRoot, 'final.md'), 'utf8')).toBe('FINAL_TEXT')
})
