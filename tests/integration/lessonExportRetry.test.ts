// @vitest-environment node
import { mkdir, readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

it.each(['show.html', 'alternate.html'])('settles a rejected lesson export against the actual retry destination %s', async retry => {
  const { workspaceRoot, send } = await creationWorkspace(async turn => {
    if (turn === 1) return { name: 'produce', input: { action: 'create', project: true, to: 'index.html', offline: 'show.html' } }
    if (turn === 2) return '<<<file app.js>>>\ndocument.title="河谷测量"\n<<<file index.html>>>\n<!doctype html><script src="app.js"></script>'
    if (turn === 3) {
      await rename(target, join(workspaceRoot, 'moved'))
      return { name: 'write', input: { to: 'index.html', offline: retry } }
    }
    return '已补交。'
  }, undefined, true, undefined, true)
  const target = join(workspaceRoot, 'show.html')
  await mkdir(target)
  const run = await send('制作河谷测量课件，保留分件并导出 show.html，目录移开后可以补交。')
  expect(run.tools.filter(t => t.call.name === 'document.export').map(t => t.result)).toMatchObject([
    { kind: 'error', code: 'delivery-rejected' },
    { kind: 'read', data: { status: 'written', path: join(workspaceRoot, retry) } },
  ])
  expect(await readFile(join(workspaceRoot, retry), 'utf8')).toContain('河谷测量')
  if (retry === 'show.html') {
    expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  } else {
    await expect(readFile(target)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(run.status).toBe('partial')
    expect(run.remainingGoal?.join(' ')).toContain('导出 show.html')
  }
})
