// @vitest-environment node
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

it.each([false, true])('inserts a new photo without changing its older namesake (project %s)', async project => {
  const before = '<p>待补图</p>'
  const original = '<!doctype html><meta charset=utf-8><h1>实验</h1><img src="assets/器材.png">' + before
  const current = original.replace('实验', '三班手改')
  const f = await creationWorkspace((turn, request) => {
    if (turn === 1) return { name: 'produce', input: { action: 'edit', lesson: true, to: 'index.html',
      ...(project && { project, offline: 'show.html' }) } }
    if (turn === 2) {
      const supplied = JSON.stringify(request.messages).match(/cw-result:[a-zA-Z0-9%_.-]+/)?.[0] ?? 'assets/器材.png'
      return (project ? '<<<patch index.html>>>\n' : '')
        + JSON.stringify([{ old: before, text: '<img alt="新器材" src="' + supplied + '">' }])
    }
    return '已补图。'
  }, undefined, true, undefined, true)
  const page = join(f.workspaceRoot, 'index.html')
  const folder = join(f.workspaceRoot, 'assets')
  await mkdir(folder)
  await sharp({ create: { width: 12, height: 10, channels: 3, background: '#236' } }).png().toFile(join(folder, '器材.png'))
  await writeFile(page, original)
  const { documentId, epoch, revision } = await f.host.open(page)
  await f.host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: 'edit-heading', actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: current } } })
  const bytes = await sharp({ create: { width: 16, height: 12, channels: 3, background: '#fa8' } }).png().toBuffer()
  const photo = await f.materials.receiveBytes({ name: '器材.png', source: { kind: 'file' }, bytes })
  const run = await f.send('保留标题和原图，把这张新照片插到待补图处。', [], [
    { documentId, epoch, revision: revision + 1, writable: [{ kind: 'document' }] },
  ], [{ attachmentId: photo.id, representationId: 'original-image', delivery: 'inline', role: 'reference' }])
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  expect(f.host.registry.findOpenFile(page)?.readIdentity().dirty).toBe(false)
  const html = await readFile(page, 'utf8')
  expect(html).toContain('三班手改')
  expect(html).toContain('<img src="assets/器材.png">')
  expect(html).toContain('src="data:image/png;base64,' + bytes.toString('base64') + '"')
  expect(html).not.toContain('cw-result:')
  if (project) {
    const offline = await readFile(join(f.workspaceRoot, 'show.html'), 'utf8')
    expect(offline).toContain(bytes.toString('base64'))
    expect(offline).toContain((await readFile(join(folder, '器材.png'))).toString('base64'))
  }
})
