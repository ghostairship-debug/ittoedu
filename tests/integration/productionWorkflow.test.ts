// @vitest-environment node
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { creationWorkspace } from '../fixtures/ordinaryCreation'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'

const preview: HostToolServices['htmlActions'] = {
  execute: async (_, { documentId, epoch, revision }) => ({
    source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail: 'state',
    readyState: 'complete', viewport: { width: 1280, height: 800 }, errors: [], elements: [],
  }),
  readResource: async () => { throw Error('No screenshot requested') },
}
const html = '<!DOCTYPE html><meta charset=utf-8><title>已手改</title><p>WORKER_ONLY 3</p>'
it.each(['create', 'edit', 'repair'])('hands %s to one author, then returns just delivery facts', async action => {
  const { requests, send, workspaceRoot } = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'produce', input: { action, to: 'index.html', ...action === 'create' ? {} : { sources: ['notes.txt'] } } }
    if (turn === 2) return action === 'create' ? html : JSON.stringify([{ old: 'WORKER_ONLY 3', text: 'WORKER_ONLY 4' }])
    return '完成。'
  }, undefined, true, preview)
  await writeFile(join(workspaceRoot, 'notes.txt'), 'CURRENT_SOURCE')
  await writeFile(join(workspaceRoot, 'private.txt'), 'UNRELATED_ARCHIVE')
  if (action !== 'create') await writeFile(join(workspaceRoot, 'index.html'), html)
  const end = await send('按说明处理 index.html', action === 'create' ? ['notes.txt'] : [])
  expect(requests[0].tools?.map(t => t.name)).toContain('produce')
  expect(end.status, JSON.stringify([end.failure,end.remainingGoal,end.tools.map(t=>t.result?.kind==='error'?t.result:null)])).toBe('completed')
  expect(requests).toHaveLength(3)
  expect(requests[1].tools ?? []).toHaveLength(0)
  const author = JSON.stringify(requests[1].messages)
  expect(author).toContain('CURRENT_SOURCE')
  expect(author).not.toContain('UNRELATED_ARCHIVE')
  const returned = JSON.stringify(requests[2].messages)
  expect(returned).toContain('工作流回执')
  expect(returned).toContain('已保存')
  expect(returned).not.toContain('WORKER_ONLY')
  expect(await readFile(join(workspaceRoot, 'index.html'), 'utf8')).toBe(action === 'create' ? html : html.replace('3', '4'))
})
