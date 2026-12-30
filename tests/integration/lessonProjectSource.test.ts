// @vitest-environment node
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

it('shares overlapping directory search context per source and keeps both patch targets', async () => {
  const { requests, send, workspaceRoot } = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'produce', input: { action: 'edit', project: true, to: 'index.html' } }
    if (turn === 2) return { name: 'read', input: { from: '.', find: ['rain'] } }
    if (turn === 3) return '<<<patch chart.js>>>\n[{"old":"rain = 27","text":"rain = 29"}]\n'
      + '<<<patch guide.js>>>\n[{"old":"rain = 27","text":"rain = 29"}]'
    return '已更新。'
  }, undefined, true)
  const chart = 'const rain = 27; plot(rain)'
  const guide = 'const rain = 27; tell(rain)'
  await writeFile(join(workspaceRoot, 'index.html'), '<script type="module" src="chart.js"></script><script type="module" src="guide.js"></script>')
  await writeFile(join(workspaceRoot, 'chart.js'), chart)
  await writeFile(join(workspaceRoot, 'guide.js'), guide)
  const run = await send('同步修改图表与讲稿的数据。')
  const result = requests[2].messages.find(m => m.role === 'tool')!.content
  for (const [file, source] of [['chart.js', chart], ['guide.js', guide]]) {
    expect(result).toContain(file + ' 命中位置 6,22')
    expect(String(result).split(source)).toHaveLength(2)
    expect(await readFile(join(workspaceRoot, file), 'utf8')).toBe(source.replace('27', '29'))
  }
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
})

it('keeps the live project script alongside explicitly chosen materials when updating the lesson', async () => {
  const { host, requests, send, workspaceRoot } = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'produce', input: {
      action: 'edit', project: true, to: 'index.html', offline: 'show.html', lesson: true, sources: ['说明.txt'],
    } }
    if (turn === 2) return '<<<patch app.js>>>\n[{"old":"达标线 = 30","text":"达标线 = 28"}]'
    return '已更新。'
  }, undefined, true, {
    execute: async (_, { documentId, epoch, revision }) => ({
      source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail: 'state',
      readyState: 'complete', viewport: { width: 1280, height: 800 }, errors: [], elements: [],
    }),
    readResource: async () => { throw Error('No images requested') },
  }, true)
  const file = join(workspaceRoot, 'app.js')
  const initial = 'const 降水 = 27, 达标线 = 30; document.title = 降水 + " 毫米" + (降水 >= 达标线 ? "达标" : "未达标")'
  const current = initial.replace('降水 = 27', '降水 = 29')
  await writeFile(join(workspaceRoot, 'index.html'), '<!doctype html><meta charset=utf-8><script src="app.js"></script>')
  await writeFile(join(workspaceRoot, '说明.txt'), '新版标准为 28 毫米')
  await writeFile(file, initial)
  const { documentId, epoch, revision } = await host.open(file)
  await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: 'edit-rainfall', actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: current } } })
  const run = await send('按说明更新达标线，保留刚改的降水数据，并更新独立页。', [], [
    { documentId, epoch, revision: revision + 1, writable: [{ kind: 'document' }] },
  ])
  const author = requests[1].messages.map(m => m.content).join('\n')
  expect(author).toContain('新版标准为 28 毫米')
  expect(author).toContain(current)
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  expect(await readFile(file, 'utf8')).toBe(current.replace('达标线 = 30', '达标线 = 28'))
  expect(host.registry.findOpenFile(file)?.readIdentity().dirty).toBe(false)
  const { window } = new JSDOM(await readFile(join(workspaceRoot, 'show.html'), 'utf8'), { runScripts: 'dangerously' })
  try { expect(window.document.title).toBe('29 毫米达标') }
  finally { window.close() }
})
