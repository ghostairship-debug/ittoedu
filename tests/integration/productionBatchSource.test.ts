// @vitest-environment node
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

it.each(['before', 'after', 'resubmit'])('binds pinned text to submitted project batches (%s)', async timing => {
  const old = '明天上午开课', current = '临时停课'
  const page = (notice: string) => '<<<file index.html>>>\n<!doctype html><link rel="stylesheet" href="styles.css"><h1>'
    + notice + '</h1>\n<<<more>>>'
  const css = '<<<file styles.css>>>\nh1 { font-size: 18px }'
  const work = await creationWorkspace(async turn => {
    if (turn === 1 || turn === 5 && timing === 'resubmit')
      return { name: 'produce', input: { action: 'create', to: 'index.html', project: true, offline: 'show.html' } }
    if (turn === 2 && timing !== 'before') return page(old)
    if (turn === (timing === 'before' ? 2 : 3)) {
      await writeFile(notice, current)
      return { name: 'read', input: { from: 'notice.txt' } }
    }
    if (turn === 3) return page(current)
    if (turn === 4) return css
    if (turn === 6) return page(current).replace('<<<more>>>', css)
    return '已核对交付回执。'
  }, undefined, true, {
    execute: async (_, { documentId, epoch, revision }) => ({
      source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail: 'state',
      readyState: 'complete', viewport: { width: 1280, height: 800 }, errors: [], elements: [],
    }),
    readResource: async () => { throw Error('No images requested') },
  }, true)
  const notice = join(work.workspaceRoot, 'notice.txt')
  await writeFile(notice, old)
  const run = await work.send('请按固定通知当前内容制作课程通知，分件原稿 index.html，另交独立网页 show.html。', ['notice.txt'])
  expect(JSON.stringify(work.requests[1]?.messages)).toContain(old)
  expect(JSON.stringify(work.requests[timing === 'before' ? 2 : 3]?.messages)).toContain(current)
  if (timing !== 'before')
    expect(run.tools.some(t => t.result?.kind === 'error' && t.result.code === 'pinned-source-changed')).toBe(true)
  if (timing !== 'after') {
    expect(run.status).toBe('completed')
    expect(await readFile(join(work.workspaceRoot, 'show.html'), 'utf8')).toContain(current)
  } else {
    expect(run.status).toBe('partial')
    expect(await readdir(work.workspaceRoot)).toEqual(['notice.txt'])
  }
})
