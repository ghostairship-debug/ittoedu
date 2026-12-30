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

it.each(['after', 'before', 'unchanged'])('keeps a notice as the first patch basis when it becomes a later patch target (reread: %s)', async timing => {
  const before = '<!doctype html>\n<h1>待定</h1>\n'
  const title = timing === 'before' ? '临时停课' : '下午课'
  const f = await creationWorkspace(async turn => {
    if (turn === 1) return { name: 'produce', input: {
      action: 'edit', project: true, to: 'index.html', sources: ['notice.txt'], offline: 'show.html',
    } }
    if (turn === 2 && timing === 'before' || turn === 3 && timing === 'after') {
      await writeFile(notice, '临时停课\n教务处处')
      return { name: 'read', input: { from: 'notice.txt' } }
    }
    if (turn === (timing === 'before' ? 3 : 2))
      return '<<<patch index.html>>>\n[{"old":"待定","text":"' + title + '"}]\n<<<more>>>'
    if (turn === (timing === 'unchanged' ? 3 : 4))
      return '<<<patch notice.txt>>>\n[{"old":"教务处处","text":"教务处"}]'
    return '已核对交付回执。'
  }, undefined, true, undefined, true)
  const file = join(f.workspaceRoot, 'index.html'), notice = join(f.workspaceRoot, 'notice.txt')
  const output = join(f.workspaceRoot, 'show.html')
  await writeFile(file, before)
  await writeFile(notice, '下午课\n教务处处')
  const { documentId } = await f.host.open(file)
  const run = await f.send('按 notice.txt 的通知更新 index.html 标题，另改正通知尾注的错字，导出 show.html。')
  expect(JSON.stringify(f.requests[1]?.messages)).toContain('下午课')
  if (timing !== 'unchanged') expect(JSON.stringify(f.requests[timing === 'before' ? 2 : 3]?.messages)).toContain('临时停课')
  const source = (await f.host.internalAPI.read(documentId)).model.source
  if (timing === 'after') {
    expect(source).toBe(before)
    expect(await readFile(file, 'utf8')).toBe(before)
    expect(await readFile(notice, 'utf8')).toContain('临时停课')
    await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(run.status).not.toBe('completed')
  } else {
    expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
    expect(source).toBe(before.replace('待定', title))
    expect(await readFile(file, 'utf8')).toBe(source)
    expect(await readFile(notice, 'utf8')).toBe(title + '\n教务处')
    expect(await readFile(output, 'utf8')).toContain(title)
  }
})

it('updates the entry after rereading a hand-edited footer and correcting it outside the submitted range', async () => {
  const original = '说明\nOPEN\n教务处处'
  const f = await creationWorkspace(async turn => {
    if (turn === 1) return { name: 'produce', input: { action: 'edit', project: true, to: 'index.html' } }
    if (turn === 2) return { name: 'read', input: { from: 'notice.txt', range: [3, 7] } }
    if (turn === 3) return '<<<patch index.html>>>\n[{"old":"待定","text":"OPEN"}]\n<<<more>>>'
    if (turn === 4) {
      const hand = await f.host.internalAPI.dispatch({
        documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
        mutation: { type: 'command', command: { type: 'markdown.replace', source: original + '!' } },
      })
      expect(hand.status).toBe('applied')
      return { name: 'read', input: { from: 'notice.txt' } }
    }
    if (turn === 5) return '<<<patch notice.txt>>>\n[{"old":"教务处处","text":"教务处"}]'
    return '已核对交付回执。'
  }, undefined, true, undefined, true)
  const file = join(f.workspaceRoot, 'index.html'), notice = join(f.workspaceRoot, 'notice.txt')
  await writeFile(file, '<!doctype html><h1>待定</h1>')
  await writeFile(notice, original)
  const { documentId, epoch, revision } = await f.host.open(notice)
  const run = await f.send('按 notice.txt 第二行更新 index.html 标题，并修正通知尾注的错字。')
  const excerpt = f.requests[2]?.messages.at(-1)?.content
  expect(excerpt).toContain('\nOPEN')
  expect(excerpt).not.toContain('教务处处')
  expect(f.requests[4]?.messages.at(-1)?.content).toContain(original + '!')
  expect((await f.host.internalAPI.read(documentId)).model.source).toBe('说明\nOPEN\n教务处!')
  expect(await readFile(file, 'utf8'), JSON.stringify(run.remainingGoal)).toContain('<h1>OPEN</h1>')
})

it('settles an earlier notice page after its project corrects the source signature and updates the entry', async () => {
  const f = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'produce', input: {
      action: 'edit', project: true, to: 'index.html', sources: ['notice.txt'],
    } }
    if (turn === 2) return '<<<file notice.html>>>\n<!doctype html><h1>下午课</h1>\n<<<more>>>'
    if (turn === 3) return '<<<patch notice.txt>>>\n[{"old":"教务处处","text":"教务处"}]\n'
      + '<<<patch index.html>>>\n[{"old":"待定","text":"下午课"}]'
    return '已更新两个页面及通知。'
  }, undefined, true, undefined, true)
  const file = join(f.workspaceRoot, 'index.html'), notice = join(f.workspaceRoot, 'notice.txt')
  await writeFile(file, '<!doctype html><h1>待定</h1>')
  await writeFile(notice, '下午课\n教务处处')
  const run = await f.send('按 notice.txt 制作单独的 notice.html 通知页并更新 index.html 标题，另改正通知尾注的错字。')
  expect(await readFile(join(f.workspaceRoot, 'notice.html'), 'utf8')).toContain('下午课')
  expect(await readFile(notice, 'utf8')).toBe('下午课\n教务处')
  expect(await readFile(file, 'utf8')).toContain('下午课')
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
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
