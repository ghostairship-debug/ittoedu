// @vitest-environment node
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

function noticeWorkspace(answer: Parameters<typeof creationWorkspace>[0]) {
  return creationWorkspace(answer, undefined, true, {
    execute: async (_, { documentId, epoch, revision }) => ({
      source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail: 'state',
      readyState: 'complete', viewport: { width: 1280, height: 800 }, errors: [], elements: [],
    }),
    readResource: async () => { throw Error('No images requested') },
  }, true)
}

const page = (notice: string) => '<<<file index.html>>>\n<!doctype html><link rel="stylesheet" href="styles.css"><h1>'
  + notice + '</h1>\n<<<more>>>'
const css = '<<<file styles.css>>>\nh1 { font-size: 18px }'

it.each(['submitted', 'superseded'])('checks a middle whole notice only when used for a batch (%s)', async mode => {
  const work = await noticeWorkspace(async turn => {
    if (turn === 1) return { name: 'produce', input: {
      action: 'create', to: 'index.html', sources: ['notice.txt'], project: true, offline: 'show.html',
    } }
    if (turn === 2) return page('OPEN').replace('<h1>', '<script defer src="status.js"></script><h1>')
    if (turn === 3) {
      await writeFile(notice, 'STOP')
      return { name: 'read', input: { from: 'notice.txt' } }
    }
    if (turn === 4 && mode === 'submitted')
      return '<<<file status.js>>>\ndocument.querySelector("h1").textContent="STOP"\n<<<more>>>'
    if (turn === (mode === 'submitted' ? 5 : 4)) {
      await writeFile(notice, 'OPEN')
      return { name: 'read', input: { from: 'notice.txt' } }
    }
    if (turn === 5) return '<<<file status.js>>>\ndocument.querySelector("h1").textContent="OPEN"\n' + css
    if (turn === 6) return css
    return '已核对交付回执。'
  })
  const notice = join(work.workspaceRoot, 'notice.txt')
  await writeFile(notice, 'OPEN')
  const run = await work.send('按通知制作 index.html，脚本显示状态，另交独立页 show.html。')
  expect(work.requests[3]?.messages.at(-1)?.content).toContain('STOP')
  expect(work.requests[mode === 'submitted' ? 5 : 4]?.messages.at(-1)?.content).toContain('OPEN')
  if (mode === 'submitted') {
    expect(run.status).toBe('partial')
    expect(run.tools.some(t => t.result?.kind === 'error' && t.result.code === 'pinned-source-changed')).toBe(true)
    expect(await readdir(work.workspaceRoot)).toEqual(['notice.txt'])
  } else {
    expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
    expect(await readFile(join(work.workspaceRoot, 'show.html'), 'utf8')).toContain('OPEN')
  }
})

it.each([false, true])('retains materials when only a project script changes (notice changed: %s)', async changed => {
  const work = await noticeWorkspace(async turn => {
    if (turn === 1) return { name: 'produce', input: {
      action: 'edit', to: 'index.html', sources: ['notice.txt'], project: true, offline: 'show.html',
    } }
    if (turn === 2) return { name: 'read', input: { from: 'app.js' } }
    if (turn === 3) return '<<<patch app.js>>>\n[{"old":"BEFORE","text":"OPEN"}]'
    if (changed) await writeFile(notice, 'CLOSED')
    return '已交付最新通知。'
  })
  const notice = join(work.workspaceRoot, 'notice.txt')
  await writeFile(notice, 'OPEN')
  await writeFile(join(work.workspaceRoot, 'index.html'), '<!doctype html><h1>Welcome</h1><script src="app.js"></script>')
  await writeFile(join(work.workspaceRoot, 'app.js'), 'document.querySelector("h1").textContent="BEFORE"')
  const run = await work.send('按 notice.txt 最新通知更新课程状态，导出 show.html。')
  expect(await readFile(join(work.workspaceRoot, 'show.html'), 'utf8')).toContain('OPEN')
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe(changed ? 'partial' : 'completed')
  if (changed) expect(run.remainingGoal).toContainEqual(expect.stringMatching(/notice\.txt.*index\.html/))
})

it.each(['theme', 'no material', 'new notice'])('tracks the notice across a later patch using %s', async mode => {
  const updated = mode === 'new notice'
  const work = await noticeWorkspace(async turn => {
    if (turn === 1) return { name: 'produce', input: { action: 'create', to: 'index.html', sources: ['notice.txt'] } }
    if (turn === 2) return '<!doctype html><h1 style="color:red">OPEN</h1>'
    if (turn === 3) {
      if (updated) await writeFile(notice, 'STOP')
      const sources = updated ? ['notice.txt'] : mode === 'theme' ? ['theme.txt'] : []
      return { name: 'produce', input: { action: 'repair', to: 'index.html', sources } }
    }
    if (turn === 4) return updated ? '[{"old":"OPEN","text":"STOP"}]' : '[{"old":"color:red","text":"color:blue"}]'
    if (!updated) await writeFile(notice, 'STOP')
    return '已核对交付回执。'
  })
  const notice = join(work.workspaceRoot, 'notice.txt')
  await writeFile(notice, 'OPEN')
  await writeFile(join(work.workspaceRoot, 'theme.txt'), 'blue')
  const run = await work.send('依据 notice.txt 新建 index.html，再按最新通知或主题局改。')
  expect(await readFile(join(work.workspaceRoot, 'index.html'), 'utf8')).toContain(updated ? '>STOP' : 'color:blue">OPEN')
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe(updated ? 'completed' : 'partial')
  if (!updated) expect(run.remainingGoal?.join(' ')).toContain('notice.txt')
})

it('keeps the end of a selected whole notice after rereading its exact characters', async () => {
  const original = 'OPEN\nHall'
  const work = await noticeWorkspace(async turn => {
    if (turn === 1) return { name: 'produce', input: {
      action: 'create', to: 'index.html', sources: ['notice.txt'], project: true, offline: 'show.html',
    } }
    if (turn === 2) return { name: 'read', input: { from: 'notice.txt', range: [0, original.length] } }
    if (turn === 3) return page('OPEN in Hall')
    if (turn === 4) {
      await writeFile(notice, original + '\nCANCELLED')
      return css
    }
    return '已核对交付回执。'
  })
  const notice = join(work.workspaceRoot, 'notice.txt')
  await writeFile(notice, original)
  const run = await work.send('按完整通知制作课程页 index.html 和独立网页 show.html。')
  for (const turn of [1, 2]) expect(work.requests[turn]?.messages.at(-1)?.content).toContain(original)
  expect(run.status).toBe('partial')
  expect(run.tools.some(t => t.result?.kind === 'error' && t.result.code === 'pinned-source-changed')).toBe(true)
  expect(await readdir(work.workspaceRoot)).toEqual(['notice.txt'])
})

it('replaces an unsubmitted excerpt spanning two pages of a new notice', async () => {
  const work = await noticeWorkspace(async (turn, request) => {
    if (turn === 1) return { name: 'produce', input: { action: 'create', to: 'index.html', project: true, offline: 'show.html' } }
    if (turn === 2) return { name: 'read', input: { from: 'notice.txt', range: [2, 7] } }
    if (turn === 3) {
      await writeFile(notice, 'STOP\nLoft')
      return { name: 'read', input: { from: 'notice.txt', range: [0, 5] } }
    }
    if (turn === 4) {
      const cursor = /nextCursor=([^\s]+)/.exec(String(request.messages.at(-1)?.content))?.[1]
      return { name: 'read', input: { from: cursor } }
    }
    if (turn === 5) return page('STOP in Loft')
    if (turn === 6) return css
    return '已核对交付回执。'
  })
  const notice = join(work.workspaceRoot, 'notice.txt')
  await writeFile(notice, 'OPEN\nHall')
  const run = await work.send('根据 notice.txt 最新通知制作 index.html 和独立网页 show.html。')
  expect(work.requests[2]?.messages.at(-1)?.content).toContain('EN\nHa')
  expect(work.requests[3]?.messages.at(-1)?.content).toContain('STOP\n')
  expect(work.requests[4]?.messages.at(-1)?.content).toContain('Loft')
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  for (const file of ['index.html', 'show.html'])
    expect(await readFile(join(work.workspaceRoot, file), 'utf8')).toContain('<h1>STOP in Loft</h1>')
})

it.each(['before', 'after', 'resubmit'])('binds pinned text to submitted project batches (%s)', async timing => {
  const old = '明天上午开课', current = '临时停课'
  const work = await noticeWorkspace(async turn => {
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
  })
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

it.each(['no reread', 'reread after', 'reread before'])('binds an explicitly read range to the submitted entry (%s)', async timing => {
  const before = timing === 'reread before'
  const work = await noticeWorkspace(async turn => {
    if (turn === 1)
      return { name: 'produce', input: { action: 'create', to: 'index.html', project: true, offline: 'show.html' } }
    if (turn === 2) return { name: 'read', input: { from: 'notice.txt', range: [3] } }
    if (turn === 3 && !before) return page('OPEN')
    if (turn === (before ? 3 : 4)) {
      await writeFile(notice, '说明\nCLOSED')
      if (timing === 'no reread') return css
      return { name: 'read', input: { from: 'notice.txt' } }
    }
    if (turn === 4) return page('CLOSED')
    if (turn === 5 && timing !== 'no reread') return css
    return '已核对交付回执。'
  })
  const notice = join(work.workspaceRoot, 'notice.txt')
  await writeFile(notice, '说明\nOPEN')
  const run = await work.send('按 notice.txt 当前第二行制作课程通知，分件原稿 index.html，另交独立网页 show.html。')
  expect(work.requests[2]?.messages.at(-1)?.content).toContain('\nOPEN')
  if (timing !== 'no reread') expect(work.requests[before ? 3 : 4]?.messages.at(-1)?.content).toContain('\nCLOSED')
  if (before) {
    expect(run.status).toBe('completed')
    for (const file of ['index.html', 'show.html'])
      expect(await readFile(join(work.workspaceRoot, file), 'utf8')).toContain('<h1>CLOSED</h1>')
  } else {
    expect(run.status).toBe('partial')
    expect(run.tools.some(t => t.result?.kind === 'error' && t.result.code === 'pinned-source-changed')).toBe(true)
    expect(await readdir(work.workspaceRoot)).toEqual(['notice.txt'])
  }
})

it.each(['outside range', 'single file search'])('checks the text supplied from one file (%s)', async mode => {
  const search = mode === 'single file search'
  const work = await noticeWorkspace(async turn => {
    if (turn === 1)
      return { name: 'produce', input: { action: 'create', to: 'index.html', project: true, offline: 'show.html' } }
    if (turn === 2) return { name: 'read', input: { from: 'notice.txt', ...(search ? { find: ['说明'] } : { range: [3, 7] }) } }
    if (turn === 3) return page('OPEN')
    if (turn === 4) {
      await writeFile(notice, search ? '说明\nCLOSED' : '说明\nOPEN\n更新后的尾注')
      return css
    }
    return '已核对交付回执。'
  })
  const notice = join(work.workspaceRoot, 'notice.txt')
  await writeFile(notice, search ? '说明\nOPEN' : '说明\nOPEN\n尾注')
  const run = await work.send('按 notice.txt 当前第二行制作课程通知，分件原稿 index.html，另交独立网页 show.html。')
  const supplied = work.requests[2]?.messages.at(-1)?.content
  expect(supplied).toContain(search ? '说明\nOPEN' : '\nOPEN')
  if (search) {
    expect(run.status).toBe('partial')
    expect(run.tools.some(t => t.result?.kind === 'error' && t.result.code === 'pinned-source-changed')).toBe(true)
    expect(await readdir(work.workspaceRoot)).toEqual(['notice.txt'])
  } else {
    expect(supplied).not.toContain('尾注')
    expect(run.status).toBe('completed')
    for (const file of ['index.html', 'show.html'])
      expect(await readFile(join(work.workspaceRoot, file), 'utf8')).toContain('<h1>OPEN</h1>')
  }
})

it.each(['cursor', 'past end', 'exact end', 'exact from zero', 'reread'])(
  'tracks the requested notice range through its last page (%s)', async mode => {
    const paged = mode === 'cursor', reread = mode === 'reread'
    const original = paged ? 'x'.repeat(128_000) + '  OPEN' : '说明\nOPEN'
    const range = mode === 'past end' ? [3, 700] : [mode === 'exact from zero' ? 0 : 3, 7]
    const read = { name: 'read', input: { from: 'notice.txt', ...(!paged && { range }) } }
    const submit = paged || reread ? 4 : 3
    const work = await noticeWorkspace(async (turn, request) => {
      if (turn === 1)
        return { name: 'produce', input: { action: 'create', to: 'index.html', project: true, offline: 'show.html' } }
      if (turn === 2) return read
      if (turn === 3 && paged) {
        const cursor = /nextCursor=([^\s]+)/.exec(String(request.messages.at(-1)?.content))?.[1]
        return { name: 'read', input: { from: cursor } }
      }
      if (turn === 3 && reread) {
        await writeFile(notice, '说明\nOFF')
        return read
      }
      if (turn === submit) return page(reread ? 'OFF' : 'OPEN')
      if (turn === submit + 1) {
        if (!reread) await writeFile(notice, original + ' → CANCELLED')
        return css
      }
      return '已核对交付回执。'
    })
    const notice = join(work.workspaceRoot, 'notice.txt')
    await writeFile(notice, original)
    const run = await work.send('按 notice.txt 读到的通知制作 index.html 和独立网页 show.html。')
    expect(work.requests[submit - 1]?.messages.at(-1)?.content).toContain(reread ? 'OFF' : 'OPEN')
    if (paged || mode === 'past end') {
      expect(run.status).toBe('partial')
      expect(run.tools.some(t => t.result?.kind === 'error' && t.result.code === 'pinned-source-changed')).toBe(true)
      expect(await readdir(work.workspaceRoot)).toEqual(['notice.txt'])
    } else {
      expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
      expect(await readFile(join(work.workspaceRoot, 'show.html'), 'utf8')).toContain(reread ? '<h1>OFF</h1>' : '<h1>OPEN</h1>')
    }
  })
