// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

it.each(['open before patch', 'open after patch', 'manual before patch', 'manual after patch'])(
  'exports the selected page only from its confirmed shared script (%s)', async mode => {
    const data = 'const rain = 30; document.title += " | " + rain'
    const page = '<!doctype html><meta charset=utf-8><title>一班</title><script src="shared.js"></script>'
    const { host, send, workspaceRoot } = await creationWorkspace(async turn => {
      if (turn === 1) {
        if (mode === 'open before patch') await host.open(file('shared.js'))
        if (mode === 'manual before patch') await edit('shared.js', data.replace('30', '45'))
        return { name: 'write', input: { to: 'shared.js', body: [{ old: 'rain = 30', text: 'rain = 28' }] } }
      }
      if (turn === 2) {
        if (mode === 'open after patch') await host.open(file('shared.js'))
        if (mode === 'manual after patch') await edit('shared.js', data.replace('30', '45'))
        return { name: 'write', input: { offline: { entry: 'b.html', to: '课堂-b.html' }, finish: true } }
      }
      return '已核对。'
    }, undefined, true, {
      execute: async (_, { documentId, epoch, revision }) => ({
        source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail: 'state',
        readyState: 'complete', viewport: { width: 1280, height: 800 }, errors: [], elements: [],
      }),
      readResource: async () => { throw Error('No images requested') },
    }, true)
    const file = (name: string) => join(workspaceRoot, name)
    async function edit(name: string, source: string) {
      const { documentId, epoch, revision } = await host.open(file(name))
      await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
        mutation: { type: 'command', command: { type: 'markdown.replace', source } } })
      return documentId
    }
    await writeFile(file('a.html'), page)
    await writeFile(file('b.html'), page.replace('一班', '二班手改'))
    await writeFile(file('课堂-a.html'), '<title>一班旧稿</title>')
    await writeFile(file('shared.js'), data)
    const first = await edit('a.html', page.replace('一班', '一班手改'))
    const { documentId, epoch, revision } = await host.open(file('b.html'))
    const run = await send('把共用数据改为 28，保留手改，只导出二班。', [], [
      { documentId, epoch, revision, writable: [{ kind: 'document' }] },
    ])
    expect(await readFile(file('shared.js'), 'utf8')).toBe(mode === 'manual before patch' ? data : data.replace('30', '28'))
    expect(await readFile(file('a.html'), 'utf8')).toBe(page)
    expect(await readFile(file('课堂-a.html'), 'utf8')).toBe('<title>一班旧稿</title>')
    expect(await host.internalAPI.read(first)).toMatchObject({ dirty: true, model: { source: page.replace('一班', '一班手改') } })
    if (mode.startsWith('manual')) {
      expect(host.registry.findOpenFile(file('shared.js'))?.read()).toMatchObject({
        dirty: true, model: { source: data.replace('30', '45') },
      })
      await expect(readFile(file('课堂-b.html'))).rejects.toMatchObject({ code: 'ENOENT' })
      expect(run.status).toBe('partial')
      expect(run.remainingGoal?.join('\n')).toContain('课堂-b.html')
      return
    }
    expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
    const { window } = new JSDOM(await readFile(file('课堂-b.html'), 'utf8'), { runScripts: 'dangerously' })
    try { expect(window.document.title).toBe('二班手改 | 28') }
    finally { window.close() }
  })
