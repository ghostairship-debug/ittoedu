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
