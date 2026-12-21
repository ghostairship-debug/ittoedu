import { expect, test } from '@playwright/test'
import { join } from 'node:path'
import { filesFixture, html, projectFile, saved, withFiles } from './helpers/glxDesktopFiles'
import { chooseM20Workspace } from './helpers/g20M20Harness'

test('G20 B01 real main IPC isolates two GLX projects and untitled Markdown across renderer reload and save/reopen', async ({}, info) => {
  test.setTimeout(90_000)
  const fixture = filesFixture(info)
  const paths = [join(fixture.workspace, '课件 A.glx'), join(fixture.workspace, '课件 B.glx')]
  const projectA = await projectFile(paths[0]!, 'A')
  await projectFile(paths[1]!, 'B')
  const destination = join(fixture.workspace, '正式另存.glx')
  await withFiles(fixture, async ({ app, page }) => {
    await chooseM20Workspace(app, page, fixture.workspace)
    const result = await page.evaluate(async ({ paths, changes }) => {
      const api = window.desktopAPI.documents!
      const [a, b, md] = await Promise.all([api.open(paths[0]!), api.open(paths[1]!),
        api.create({ kind: 'markdown', source: '', resources: { assets: {}, components: {} } }, '未保存.md')])
      const events: string[] = []
      const stop = api.subscribe(event => {
        if (event.type === 'changed') events.push(event.snapshot.documentId)
        if (event.type === 'updated') events.push(event.head.documentId)
      })
      for (const [index, snapshot] of [a, b].entries()) {
        const changed = await window.desktopAPI.glx!({ type: 'source', documentId: snapshot.documentId, epoch: snapshot.epoch,
          baseRevision: snapshot.revision, path: 'p0.html', source: changes[index]! })
        if (changed.revision !== snapshot.revision + 1) throw new Error('工程未确认原件修改')
      }
      const mdReceipt = await api.dispatch({ documentId: md.documentId, epoch: md.epoch, operationId: 'md-input', actor: 'human',
        baseRevision: md.revision, mutation: { type: 'command', command: { type: 'markdown.replace', source: '# 无路径的当前稿\r\n' } } })
      const bNow = await api.read(b.documentId)
      const undo = await api.dispatch({ documentId: b.documentId, epoch: b.epoch, operationId: 'undo-b', actor: 'human',
        baseRevision: bNow.revision, mutation: { type: 'undo' } })
      const ids = [a.documentId, b.documentId, md.documentId]
      const snapshots = await Promise.all(ids.map(id => api.read(id)))
      stop()
      return { ids, mdReceipt, undo, events, snapshots }
    }, { paths, changes: [html('A 已编辑'), html('B 已编辑')] })
    expect(new Set(result.ids).size).toBe(3)
    expect(result.mdReceipt).toMatchObject({ status: 'applied', persistence: 'recoverable' })
    expect(result.undo.status).toBe('applied')
    expect(new Set(result.events)).toEqual(new Set(result.ids))
    await page.reload()
    const after = await page.evaluate(async ids => Promise.all(ids.map(id => window.desktopAPI.documents!.read(id))), result.ids)
    expect(after).toEqual(result.snapshots)
    expect(after[0]).toMatchObject({ dirty: true, undoDepth: 1 })
    expect(after[1]).toMatchObject({ undoDepth: 0, redoDepth: 1 })
    expect(after[2]).toMatchObject({ dirty: true, undoDepth: 1, model: { source: '# 无路径的当前稿\r\n' } })
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, destination)
    const reopened = await page.evaluate(async ({ id, file }) => {
      const api = window.desktopAPI.documents!
      const written = await api.saveWithDialog(id, true)
      if (!written || written.dirty) throw new Error('另存未完成')
      await api.close(id)
      return { written, reopened: await api.open(file) }
    }, { id: result.ids[0]!, file: destination })
    expect(reopened.reopened.model).toEqual(reopened.written.model)
    expect(await saved(destination)).toEqual({ projectId: projectA, source: html('A 已编辑'), notes: 'A' })
    expect((await saved(paths[0]!)).source).toBe(html('A'))
    await info.attach('ipc-evidence', { body: JSON.stringify({ ids: result.ids, events: result.events, revisions: after.map(value => value.revision),
      retainedHistory: after.map(value => value.undoDepth), savedPath: destination }), contentType: 'application/json' })
  })
})
