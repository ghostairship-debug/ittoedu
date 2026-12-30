// @vitest-environment node
import { readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

it('protects the newly used first line when a later batch has read the whole notice', async () => {
  const work = await creationWorkspace(async turn => {
    if (turn === 1) return { name: 'produce', input: { action: 'create', to: 'index.html', project: true } }
    if (turn === 2) return { name: 'read', input: { from: 'notice.txt', range: [5] } }
    if (turn === 3) return '<<<file room.html>>>\n<!doctype html><h1>Room1</h1>\n<<<more>>>'
    if (turn === 4) return { name: 'read', input: { from: 'notice.txt' } }
    if (turn === 5) return '<<<file index.html>>>\n<!doctype html><link rel="stylesheet" href="styles.css"><a href="room.html">OPEN</a>\n<<<more>>>'
    if (turn === 6) {
      await writeFile(notice, 'STOP\nRoom1')
      return { name: 'read', input: { from: 'notice.txt' } }
    }
    if (turn === 7) return '<<<file styles.css>>>\na { color: navy }'
    return '已核对交付回执。'
  }, undefined, true, {
    execute: async (_, { documentId, epoch, revision }) => ({
      source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail: 'state',
      readyState: 'complete', viewport: { width: 1280, height: 800 }, errors: [], elements: [],
    }),
    readResource: async () => { throw Error('No images requested') },
  }, true)
  const notice = join(work.workspaceRoot, 'notice.txt')
  await writeFile(notice, 'OPEN\nRoom1')
  const run = await work.send('根据 notice.txt 第二行制作教室页 room.html，第一行制作入口 index.html，外置 styles.css。')
  expect(work.requests[2]?.messages.at(-1)?.content).toContain('\nRoom1')
  expect(work.requests[4]?.messages.at(-1)?.content).toContain('OPEN\nRoom1')
  expect(work.requests[6]?.messages.at(-1)?.content).toContain('STOP\nRoom1')
  expect(run.status).toBe('partial')
  expect(run.tools.some(t => t.result?.kind === 'error' && t.result.code === 'pinned-source-changed')).toBe(true)
  expect(await readdir(work.workspaceRoot)).toEqual(['notice.txt'])
})
