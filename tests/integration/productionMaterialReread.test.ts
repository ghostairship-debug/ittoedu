// @vitest-environment node
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

it.each([[3, 80], [0, 9]])('uses a covering reread [%i,%i) for both the correction and the notice page', async (start, end) => {
  const work = await creationWorkspace(async turn => {
    if (turn === 1) return { name: 'produce', input: { action: 'edit', project: true, to: 'index.html' } }
    if (turn === 2) return { name: 'read', input: { from: 'notice.txt', range: [3] } }
    if (turn === 3) {
      await writeFile(notice, '说明\nCLOSED')
      return { name: 'read', input: { from: 'notice.txt', range: [start, end] } }
    }
    if (turn === 4) return '<<<patch notice.txt>>>\n[{"old":"CLOSED","text":"CLOSED TODAY"}]\n'
      + '<<<patch index.html>>>\n[{"old":"TBD","text":"CLOSED TODAY"}]'
    return '已核对交付回执。'
  }, undefined, true, undefined, true)
  const page = join(work.workspaceRoot, 'index.html')
  const notice = join(work.workspaceRoot, 'notice.txt')
  await writeFile(page, '<!doctype html><h1>TBD</h1>')
  await writeFile(notice, '说明\nOPEN')
  const run = await work.send('给 notice.txt 第二行的最新通知加上 TODAY，再同步更新 index.html 标题。')
  expect(work.requests[2]?.messages.at(-1)?.content).toContain('\nOPEN')
  expect(work.requests[3]?.messages.at(-1)?.content).toContain('\nCLOSED')
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  expect(await readFile(notice, 'utf8')).toBe('说明\nCLOSED TODAY')
  expect(await readFile(page, 'utf8')).toContain('<h1>CLOSED TODAY</h1>')
})
