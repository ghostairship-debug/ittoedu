// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

it.each(['moved text', 'separate edit'])('keeps the first patch on its own version across a later author read (%s)', async mode => {
  const before = '<!doctype html>\n<h1>上午课</h1>\n<p>旧备注</p>\n'
  const conflict = mode === 'moved text'
  const hand = conflict ? '<!doctype html>\n<h1>临时停课</h1>\n<p>上午课</p>\n' : before.replace('旧备注', '手改备注')
  const f = await creationWorkspace(async turn => {
    if (turn === 1) return { name: 'produce', input: { action: 'edit', project: true, to: 'index.html' } }
    if (turn === 2) return '<<<patch index.html>>>\n[{"old":"上午课","text":"下午课"}]\n<<<more>>>'
    if (turn === 3) {
      const edit = await f.host.internalAPI.dispatch({
        documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
        mutation: { type: 'command', command: { type: 'markdown.replace', source: hand } },
      })
      expect(edit.status).toBe('applied')
      return { name: 'read', input: { from: 'index.html' } }
    }
    if (turn === 4) return '<<<file styles.css>>>\nh1 { font-size: 18px; }'
    return '已处理。'
  }, undefined, true, undefined, true)
  const file = join(f.workspaceRoot, 'index.html')
  await writeFile(file, before)
  const { documentId, epoch, revision } = await f.host.open(file)
  const run = await f.send('只把标题的上午课改成下午课，另交 styles.css，不能改备注。')
  const doc = await f.host.internalAPI.read(documentId)
  expect(JSON.stringify(f.requests[3]?.messages)).toContain(conflict ? '临时停课' : '手改备注')
  expect(doc.model.source).toBe(conflict ? hand : hand.replace('上午课', '下午课'))
  expect(doc.dirty).toBe(true)
  expect(await readFile(file, 'utf8')).toBe(before)
  expect(await readFile(join(f.workspaceRoot, 'styles.css'), 'utf8')).toContain('font-size: 18px')
  expect(run.status).toBe(conflict ? 'partial' : 'completed')
})

it.each(['unchanged', 'changed', 'reread after patch'])('checks separate material before editing and exporting an entry (%s)', async mode => {
  const before = '<!doctype html>\n<h1>上午课</h1>\n'
  const f = await creationWorkspace(async turn => {
    if (turn === 1) return { name: 'produce', input: {
      action: 'edit', project: true, to: 'index.html', sources: ['index.html', 'notice.txt'], offline: 'show.html',
    } }
    if (turn === 2) {
      if (mode === 'changed') await writeFile(notice, '临时停课')
      const patch = '<<<patch index.html>>>\n[{"old":"上午课","text":"下午课"}]'
      return mode === 'reread after patch' ? patch + '\n<<<more>>>' : patch
    }
    if (mode === 'reread after patch') {
      if (turn === 3) {
        await writeFile(notice, '临时停课')
        return { name: 'read', input: { from: 'notice.txt' } }
      }
      if (turn === 4) return '<<<file styles.css>>>\nh1 { font-size: 18px; }'
    }
    return '已处理。'
  }, undefined, true, undefined, true)
  const file = join(f.workspaceRoot, 'index.html'), notice = join(f.workspaceRoot, 'notice.txt')
  const output = join(f.workspaceRoot, 'show.html')
  await writeFile(file, before)
  await writeFile(notice, '下午课')
  const { documentId } = await f.host.open(file)
  const run = await f.send('根据 notice.txt 当前通知改展板 index.html，另导出独立页 show.html。')
  expect(JSON.stringify(f.requests[1]?.messages)).toContain('下午课')
  if (mode === 'reread after patch') expect(JSON.stringify(f.requests[3]?.messages)).toContain('临时停课')
  const source = (await f.host.internalAPI.read(documentId)).model.source
  expect(source).toBe(mode === 'unchanged' ? before.replace('上午课', '下午课') : before)
  expect(await readFile(file, 'utf8')).toBe(source)
  if (mode === 'unchanged') {
    expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
    expect(await readFile(output, 'utf8')).toContain('下午课')
  } else {
    expect(run.status).toBe('partial')
    expect(run.tools.find(t => t.call.name === 'file.patch')?.result).toMatchObject({ kind: 'error', code: 'pinned-source-changed' })
    expect(run.tools.some(t => t.call.name === 'file.save' || t.call.name === 'document.export')).toBe(false)
    await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' })
  }
})

it.each([false, true])('uses a previously edited writable document as a reference for the next job (hand edit: %s)', async changed => {
  const f = await creationWorkspace(async turn => {
    if (turn === 1) return { name: 'produce', input: { action: 'edit', to: 'notice.txt' } }
    if (turn === 2) return '[{"old":"上午课","text":"下午课"}]'
    if (turn === 3) return { name: 'produce', input: {
      action: 'edit', to: 'index.html', sources: ['notice.txt'], offline: 'show.html',
    } }
    if (turn === 4) {
      if (changed) {
        const { revision } = await f.host.internalAPI.read(documentId)
        const edit = await f.host.internalAPI.dispatch({
          documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
          mutation: { type: 'command', command: { type: 'markdown.replace', source: '临时停课' } },
        })
        expect(edit.status).toBe('applied')
      }
      return '<<<patch index.html>>>\n[{"old":"待定","text":"下午课"}]'
    }
    return '已处理。'
  }, undefined, true, undefined, true)
  const notice = join(f.workspaceRoot, 'notice.txt'), page = join(f.workspaceRoot, 'index.html')
  const output = join(f.workspaceRoot, 'show.html')
  await writeFile(page, '<!doctype html><h1>待定</h1>')
  await writeFile(notice, '上午课')
  await f.host.open(page)
  const { documentId, epoch, revision } = await f.host.open(notice)
  const run = await f.send('先将通知改为下午课，再按通知当前稿改 index.html，导出 show.html。', undefined,
    [{ documentId, epoch, revision, pinned: true, writable: [{ kind: 'document' }] }])
  expect(f.requests[3]?.messages.map(message => message.content).join('\n')).toContain('"notice.txt"\n下午课')
  expect(await readFile(notice, 'utf8')).toBe('下午课')
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe(changed ? 'partial' : 'completed')
  if (changed) {
    expect(await f.host.internalAPI.read(documentId)).toMatchObject({ dirty: true, model: { source: '临时停课' } })
    expect(await readFile(page, 'utf8')).toContain('待定')
    await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' })
  } else expect(await readFile(output, 'utf8')).toContain('下午课')
})
