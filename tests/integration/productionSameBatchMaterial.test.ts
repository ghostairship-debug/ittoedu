// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

it.each([false, true])('keeps a named source current when a single response also patches it (hand edit: %s)', async changed => {
  const before = '<!doctype html><h1>TBD</h1>'
  const f = await creationWorkspace(async turn => {
    if (turn === 1) return { name: 'produce', input: {
      action: 'edit', project: true, to: 'index.html', sources: ['notice.txt'], offline: 'show.html',
    } }
    if (turn === 2) {
      if (changed) {
        const edit = await f.host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, actor: 'human',
          operationId: randomUUID(), mutation: { type: 'command', command: { type: 'markdown.replace', source: 'CLOSED\nSighned' } } })
        expect(edit.status).toBe('applied')
      }
      return '<<<patch index.html>>>\n[{"old":"TBD","text":"OPEN"}]\n'
        + '<<<patch notice.txt>>>\n[{"old":"Sighned","text":"Signed"}]'
    }
    return 'Checked.'
  }, undefined, true, undefined, true)
  const page = join(f.workspaceRoot, 'index.html'), notice = join(f.workspaceRoot, 'notice.txt')
  const output = join(f.workspaceRoot, 'show.html')
  await writeFile(page, before)
  await writeFile(notice, 'OPEN\nSighned')
  const primary = await f.host.open(page)
  const { documentId, epoch, revision } = await f.host.open(notice)
  const run = await f.send('Update index.html from notice.txt, also fix the typo Sighned in the notice. Export show.html.')
  expect(f.requests[1]?.messages.map(m => m.content).join('\n')).toContain('OPEN\nSighned')
  const entry = (await f.host.internalAPI.read(primary.documentId)).model
  const current = (await f.host.internalAPI.read(documentId)).model
  if (changed) {
    expect(current).toMatchObject({ source: expect.stringContaining('CLOSED') })
    expect(entry).toMatchObject({ source: before })
    expect(await readFile(page, 'utf8')).toBe(before)
    await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(run.status).not.toBe('completed')
  } else {
    const expected = before.replace('TBD', 'OPEN')
    expect(current).toMatchObject({ source: 'OPEN\nSigned' })
    expect(entry).toMatchObject({ source: expected })
    expect(await readFile(page, 'utf8')).toBe(expected)
    expect(await readFile(output, 'utf8')).toContain('<h1>OPEN</h1>')
    expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  }
})

it.each([
  { split: false, changed: false }, { split: false, changed: true },
  { split: true, changed: false }, { split: true, changed: true },
])('checks an author-read notice before writing any dependent page (notice first: $split, hand edit: $changed)', async ({ split, changed }) => {
  const original = '<!doctype html><h1>TBD</h1>'
  const fix = '<<<patch notice.txt>>>\n[{"old":"Sighned","text":"Signed"}]'
  const work = await creationWorkspace(async turn => {
    if (turn === 1) return { name: 'produce', input: { action: 'edit', project: true, to: 'index.html', offline: 'show.html' } }
    if (turn === 2) return { name: 'read', input: { from: 'notice.txt' } }
    if (turn === 3 && split) return fix + '\n<<<more>>>'
    if (turn === (split ? 4 : 3)) {
      if (changed) {
        const edit = await work.host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, actor: 'human',
          operationId: randomUUID(), mutation: { type: 'command', command: { type: 'markdown.replace', source: 'STOP\nSighned' } } })
        expect(edit.status).toBe('applied')
      }
      return '<<<file notice.html>>>\n<!doctype html><h1>OPEN</h1>\n'
        + (split ? '' : fix + '\n') + '<<<patch index.html>>>\n[{"old":"TBD","text":"OPEN"}]'
    }
    return '已核对回执。'
  }, undefined, true, undefined, true)
  const page = join(work.workspaceRoot, 'index.html'), notice = join(work.workspaceRoot, 'notice.txt')
  const bulletin = join(work.workspaceRoot, 'notice.html'), output = join(work.workspaceRoot, 'show.html')
  await writeFile(page, original)
  await writeFile(notice, 'OPEN\nSighned')
  const primary = await work.host.open(page)
  const { documentId, epoch, revision } = await work.host.open(notice)
  const run = await work.send('根据 notice.txt 当前通知制作公告 notice.html，更新 index.html 标题，改正通知里的 Sighned 拼写，导出 show.html。')
  expect(work.requests[2]?.messages.at(-1)?.content).toContain('OPEN\nSighned')
  if (changed) {
    expect(run.tools.some(t => t.result?.kind === 'error' && t.result.code === 'pinned-source-changed')).toBe(true)
    expect(await work.host.internalAPI.read(documentId)).toMatchObject({ dirty: true, model: { source: 'STOP\nSighned' } })
    expect((await work.host.internalAPI.read(primary.documentId)).model).toMatchObject({ source: original })
    expect(await readFile(page, 'utf8')).toBe(original)
    for (const file of [bulletin, output]) await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(run.status).not.toBe('completed')
  } else {
    expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
    expect((await work.host.internalAPI.read(documentId)).model).toMatchObject({ source: 'OPEN\nSigned' })
    for (const file of [page, bulletin, output]) expect(await readFile(file, 'utf8')).toContain('<h1>OPEN</h1>')
  }
})
