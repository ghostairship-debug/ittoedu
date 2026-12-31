// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { creationWorkspace } from '../fixtures/ordinaryCreation'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'

const preview: HostToolServices['htmlActions'] = {
  execute: async (_, { documentId, epoch, revision }) => ({
    source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail: 'state',
    readyState: 'complete', viewport: { width: 1280, height: 800 }, errors: [], elements: [],
  }),
  readResource: async () => { throw Error('No screenshot requested') },
}
const html = '<!DOCTYPE html><meta charset=utf-8><title>已手改</title><p>WORKER_ONLY 3</p>'

it.each(['scroll', 'broken', 'stale', 'unavailable'])('checks a directly edited live page at its saved revision (%s)', async mode => {
  const observed: number[] = []
  const { host, send, workspaceRoot, requests } = await creationWorkspace(turn => turn === 1
    ? { name: 'write', input: { body: [{ old: '海风', text: '晚风' }], finish: true } }
    : '已保存。', undefined, true, {
    ...preview,
    execute: async (_, { documentId, epoch, revision }) => {
      observed.push(revision)
      if (mode === 'unavailable') throw new Error('预览服务暂不可用')
      return { source: 'isolated-html-preview', identity: { documentId, epoch, revision: mode === 'stale' ? revision - 1 : revision },
        readyState: 'complete', viewport: { width: 390, height: 844 }, elements: [],
        errors: mode === 'broken' ? [{ level: 'error', message: 'stamp is undefined' }] : [],
        observationIssues: mode === 'broken' ? [{ kind: 'image-load-failed', target: 'fox.png' }] : [
          { kind: 'clipped-control', target: '下一封', visibleFraction: 0.17, scrollable: true },
          { kind: 'control-center-covered', target: '清空', blockedBy: '对话框', modalBackground: true },
        ] }
    },
  }, true)
  const file = join(workspaceRoot, 'index.html')
  const initial = '<!doctype html><h1>海风</h1><p>保留此署名</p>'
  await writeFile(file, initial)
  const { documentId, epoch, revision } = await host.open(file)
  const run = await send('把海风改为晚风并保存。', [], [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }])
  expect(await readFile(file, 'utf8')).toBe(initial.replace('海风', '晚风'))
  expect(run.tools.map(t => t.call.name)).toEqual(['file.patch', 'file.save', 'view.observe'])
  expect(run.tools[2].call.input).toMatchObject({ detail: 'state' })
  expect(observed).toEqual([revision + 1])
  expect(requests).toHaveLength(mode === 'scroll' ? 1 : 2)
  expect(requests[0].tools?.find(t => t.name === 'write')?.description).toContain('兼顾矮屏')
  const receipt = run.messages.findLast(m => String(m.content).startsWith('工作流回执'))?.content
  expect(receipt).toContain('工作流回执')
  expect(receipt).not.toContain('保留此署名')
  if (mode === 'broken') {
    expect(receipt).toContain('stamp is undefined')
    expect(receipt).toContain('fox.png')
    expect(run.status).toBe('partial')
  } else if (mode === 'scroll') {
    expect(receipt).toContain('隔离预览（不能据此推断用户现场进度）')
    expect(receipt).toMatch(/390.*844/)
    expect(receipt).toMatch(/下一封.*(0\.17|17%)/)
    expect(receipt).toMatch(/滚动|scrollable/)
    expect(run.status).toBe('completed')
  } else {
    expect(receipt).not.toMatch(/加载状态 complete|下一封/)
    expect(receipt).toMatch(/未验|未确认|未核实|预览服务暂不可用|版本.*变/)
    expect(run.status, JSON.stringify([run.remainingGoal, receipt])).toBe('completed')
  }
})

it('keeps later direct edits visible in the bounded handoff without resending the page', async () => {
  const body = ['layout', 'padding', 'markup', 'binding', 'disabled', 'onclick'].map((name, i) =>
    ({ old: 'slot' + i, text: name + ' ' + 'x'.repeat(110) }))
  const f = await creationWorkspace(n => n === 1 ? { name: 'write', input: { body, finish: true } } : '已保存。',
    undefined, true, preview, true)
  const file = join(f.workspaceRoot, 'index.html')
  await writeFile(file, html + body.map(e => '<p>' + e.old + '</p>').join(''))
  const { documentId, epoch, revision } = await f.host.open(file)
  const end = await f.send('更新六处。', [], [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }])
  expect(end.status).toBe('completed')
  expect(f.requests).toHaveLength(1)
  const receipt = end.messages.findLast(m => String(m.content).startsWith('工作流回执'))?.content
  expect(receipt).toContain('局改 6 处')
  expect(receipt).toContain('layout')
  expect(receipt).toContain('disabled')
  expect(receipt).toContain('onclick')
  expect(receipt).not.toContain('WORKER_ONLY')
  expect(receipt).not.toContain('markup')
  expect(await readFile(file, 'utf8')).toContain(body[2].text)
})

it.each(['create', 'edit', 'repair'])('hands %s to one author, then returns just delivery facts', async action => {
  const { requests, send, workspaceRoot } = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'produce', input: { action, to: 'index.html', ...action === 'create' ? {} : { sources: ['notes.txt'] } } }
    if (turn === 2) return action === 'create' ? html : JSON.stringify([{ old: 'WORKER_ONLY 3', text: 'WORKER_ONLY 4' }])
    return '完成。'
  }, undefined, true, preview)
  await writeFile(join(workspaceRoot, 'notes.txt'), 'CURRENT_SOURCE')
  await writeFile(join(workspaceRoot, 'private.txt'), 'UNRELATED_ARCHIVE')
  if (action !== 'create') await writeFile(join(workspaceRoot, 'index.html'), html)
  const end = await send('按说明处理 index.html', action === 'create' ? ['notes.txt'] : [])
  expect(requests[0].tools?.map(t => t.name)).toContain('produce')
  expect(end.status, JSON.stringify([end.failure,end.remainingGoal,end.tools.map(t=>t.result?.kind==='error'?t.result:null)])).toBe('completed')
  expect(requests).toHaveLength(2)
  expect(requests[1].tools ?? []).toHaveLength(0)
  const author = JSON.stringify(requests[1].messages)
  expect(author).toContain('CURRENT_SOURCE')
  expect(author).not.toContain('UNRELATED_ARCHIVE')
  const returned = String(end.messages.findLast(m => String(m.content).startsWith('工作流回执'))?.content)
  expect(end.messages[end.deliveryReplyIndex!].content).toContain('已保存')
  expect(returned).toContain('工作流回执')
  expect(returned).toContain('已保存')
  expect(returned).not.toContain('WORKER_ONLY')
  expect(await readFile(join(workspaceRoot, 'index.html'), 'utf8')).toBe(action === 'create' ? html : html.replace('3', '4'))
})

it.each(['sample', 'skip', 'interrupted', 'recheck'])('delivers the selected frame to the author and samples only on request (%s)', async mode => {
  const check = mode !== 'skip'
  const sampled: { revision: number; seconds: number[]; saved: string }[] = []
  const png = (background: string) => sharp({ create: { width: 12, height: 10, channels: 4, background } }).png().toBuffer()
  const image = (bytes: Buffer) => 'data:image/png;base64,' + bytes.toString('base64')
  const original = await png('#f19034'), frames = [image(await png('#151631')), image(await png('#175531'))]
  const f = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'produce', input: { action: 'edit', to: 'index.html', reply: true } }
    if (turn === 2) return (check ? '<delivery-note frames="0.1,0.2">' : '<delivery-note>') + '已改。</delivery-note>\n'
      + JSON.stringify([{ old: 'WORKER_ONLY 3', text: 'WORKER_ONLY 4' }])
    if (turn === 3 && mode === 'interrupted') throw new Error('复看连接断开')
    if (turn === 3 && check) return '两帧中前爪位置一致。'
    if (turn === 4 && mode === 'recheck') return { name: 'produce', input: { action: 'repair', to: 'index.html', issue: '再看清是否需要修改。', reply: true } }
    if (turn === 5 && mode === 'recheck') return '<delivery-note>仍在原处，无需改动。</delivery-note>\n[]'
    return '已保存。'
  }, undefined, true, preview, true, async (snapshot, seconds) => {
    sampled.push({ revision: snapshot.revision, seconds, saved: await readFile(file, 'utf8') })
    return { frames: seconds.map((time, i) => ({ seconds: time, url: frames[i]! })), warnings: [] }
  })
  const file = join(f.workspaceRoot, 'index.html')
  await writeFile(file, html.replace('已手改', '旧标题'))
  const { documentId, epoch, revision } = await f.host.open(file)
  await f.host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: html } } })
  const attachment = await f.materials.receiveBytes({ name: '选区.png', source: { kind: 'paste' }, bytes: original })
  const run = await f.send((check ? '修正前爪落点，核对 0.1 和 0.2 秒。' : '修正前爪落点。') + '并解释依据。', [],
    [{ documentId, epoch, revision: revision + 1, writable: [{ kind: 'document' }] }], [{
      attachmentId: attachment.id, representationId: 'original-image', delivery: 'inline', role: 'reference',
      region: { documentId, revision: revision + 1, mode: 'rectangle', capturedAt: 100, number: 1,
        viewport: { width: 960, height: 540 }, crop: { x: 15, y: 8, width: 12, height: 10 },
        candidates: [{ kind: 'html', id: '#front-paw' }] },
    }])
  expect(run.status, JSON.stringify([run.failure, run.remainingGoal])).toBe('completed')
  const offer = f.requests[0].tools?.find(t => t.name === 'produce')
  expect(offer?.description).toContain('选区图')
  expect(offer?.description).not.toMatch(/动画|取帧|秒数/)
  expect(f.requests).toHaveLength(mode === 'recheck' ? 6 : check ? 4 : 3)
  const author = JSON.stringify(f.requests[1].messages)
  expect(author).toContain('用户画面选区①')
  expect(author).toContain('#front-paw')
  expect(author).toContain(image(original))
  expect(author).toContain('已手改')
  expect(author).toContain('WORKER_ONLY 3')
  const saved = html.replace('3', '4')
  expect(await readFile(file, 'utf8')).toBe(saved)
  expect(sampled).toEqual(check ? [{ revision: revision + 2, seconds: [0.1, 0.2], saved }] : [])
  const receipt = JSON.stringify(f.requests[check ? 3 : 2].messages)
  expect(receipt).toContain('工作流回执')
  expect(receipt).not.toContain('data:image/')
  if (check) {
    expect(f.requests[2].tools ?? []).toHaveLength(0)
    for (const frame of frames) expect(JSON.stringify(f.requests[2].messages)).toContain(frame)
    const review = JSON.stringify(f.requests[2].messages)
    for (const handoff of [review, receipt]) {
      expect(handoff).toContain('WORKER_ONLY 3')
      expect(handoff).toContain('WORKER_ONLY 4')
    }
    expect(review).toContain('<!DOCTYPE html>')
    expect(f.requests[2].messages.at(-2)?.role).toBe('assistant')
    expect(receipt).not.toContain('<!DOCTYPE html>')
    expect(receipt).toContain(mode === 'interrupted' ? '作者复看未完成' : '两帧中前爪位置一致')
    if (mode === 'recheck') {
      for (const frame of frames) expect(JSON.stringify(f.requests[4].messages)).toContain(frame)
      const final = JSON.stringify(f.requests[5].messages)
      expect(final).toContain('仍在原处，无需改动')
      expect(final).not.toContain('未确认保存')
      expect(run.tools.filter(t => t.call.name === 'file.save')).toHaveLength(1)
    }
  }
})

it('packages the live CSV and text notice selected by the single-page author without saving or echoing them', async () => {
  const body = '<!doctype html><meta charset="utf-8"><p></p><script type="module">'
    + 'import rows from "./场次.csv?raw";import notice from "./许可.txt?raw";'
    + 'document.querySelector("p").textContent=rows+notice</script>'
  const { host, workspaceRoot, send, requests } = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'produce', input: { action: 'create', to: 'index.html', sources: ['场次.csv', '许可.txt'] } }
    if (turn === 2) return body
    return '已交付。'
  }, undefined, true, preview, true)
  await host.files.registerRoot(workspaceRoot)
  const source = join(workspaceRoot, '许可.txt')
  await writeFile(join(workspaceRoot, '场次.csv'), '日期,剧名\n初六,春台')
  await writeFile(source, '旧公告')
  const { documentId, epoch, revision } = await host.internalAPI.open(source)
  await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: '保留手改许可' } } })
  const run = await send('交一份单页，同时公开全部场次和许可。')
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  expect(requests[1].tools ?? []).toHaveLength(0)
  expect(JSON.stringify(requests[1].messages)).toContain('?raw')
  const saved = await readFile(join(workspaceRoot, 'index.html'), 'utf8')
  expect(saved).toContain('初六,春台')
  expect(saved).toContain('保留手改许可')
  expect(saved).not.toContain('旧公告')
  expect(saved).toContain('type="importmap"')
  expect(requests).toHaveLength(2)
  expect(run.messages[run.deliveryReplyIndex!].content).not.toContain('保留手改许可')
  expect(await host.internalAPI.read(documentId)).toMatchObject({ dirty: true })
  expect(await readFile(source, 'utf8')).toBe('旧公告')
})

it('merges a disjoint edit made during production and leaves the new human draft unsaved', async () => {
  const f = await creationWorkspace(async turn => {
    if (turn === 1) return { name: 'produce', input: { action: 'edit', to: 'index.html' } }
    if (turn !== 2) return '已修改，保留在未存稿。'
    await f.host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source: hand } } })
    return JSON.stringify([{ old: 'WORKER_ONLY 3', text: 'WORKER_ONLY 4' }])
  }, undefined, true, preview, true)
  const file = join(f.workspaceRoot, 'index.html'), hand = html.replace('已手改', '又改过')
  await writeFile(file, html)
  const { documentId, epoch, revision } = await f.host.open(file)
  const end = await f.send('把 3 改为 4。')
  expect(await f.host.internalAPI.read(documentId)).toMatchObject({ dirty: true, model: { source: hand.replace('3', '4') } })
  expect(await readFile(file, 'utf8')).toBe(html)
  expect(end.tools.some(t => t.call.name === 'file.save')).toBe(false)
  expect(JSON.stringify(f.requests[2].messages)).toContain('合入了新的手改')
})

it.each(['read', 'file.read'])('keeps a requested handoff lookup separate from the earlier folder search (%s)', async lookup => {
  const f = await creationWorkspace(n => {
    if (n === 1) return { name: 'read', input: { from: '.' } }
    if (n === 2) return { name: 'produce', input: { action: 'create', to: 'index.html', sources: ['notes.txt'], reply: true } }
    if (n === 3) return html
    if (n === 4) return lookup === 'read' ? { name: 'read', input: { from: 'index.html', find: ['WORKER_ONLY'] } }
      : { name: 'tools.load', input: { names: ['file.read'] } }
    if (n === 5 && lookup === 'file.read') return { name: 'file.read', input: { path: 'index.html' } }
    return '说明在页面正文。'
  }, undefined, true, preview)
  await writeFile(join(f.workspaceRoot, 'notes.txt'), 'CURRENT_SOURCE')
  await writeFile(join(f.workspaceRoot, 'old.notes.txt'), 'UNRELATED_ARCHIVE')
  const end = await f.send('用目录内本届说明做网页，告诉我在哪改文字。')
  expect(end.status).toBe('completed')
  expect(JSON.stringify(f.requests[1].messages)).toContain('old.notes.txt')
  expect(JSON.stringify(f.requests[2].messages)).not.toContain('old.notes.txt')
  expect(f.requests).toHaveLength(lookup === 'read' ? 5 : 6)
  if (lookup === 'file.read') {
    expect(f.requests[4].tools?.map(t => t.name)).toContain('file.read')
    const loaded = JSON.stringify(f.requests[4].messages)
    expect(loaded).toContain('工作流回执')
    expect(loaded).not.toContain('old.notes.txt')
    expect(loaded).not.toContain('WORKER_ONLY')
  }
  const last = JSON.stringify(f.requests.at(-1)!.messages)
  expect(last).not.toContain('old.notes.txt')
  expect(last).toContain('工作流回执')
  expect(last).toContain('WORKER_ONLY')
})

it('passes a fixed inline attachment and a prior choice once, without the discussion', async () => {
  const f = await creationWorkspace(n => n === 1 ? { name: 'produce', input: {
    action: 'create', to: 'index.html', issue: '用已选北极星，消息八字',
  } } : n === 2 ? html : '完成。', undefined, true, preview)
  const attachment = await f.materials.receiveBytes({ name: '细则.txt', source: { kind: 'file' }, bytes: Buffer.from('当晚开放四场') })
  const end = await f.send('用刚才定的方案做一个网页。', [], [], [
    { attachmentId: attachment.id, representationId: 'original-text', delivery: 'inline', role: 'reference' },
  ], [{ message: { role: 'user', content: '讨论过日出和北极星，选北极星八字。' }, provenance: { kind: 'history', id: 'turn' } }])
  expect(end.status).toBe('completed')
  expect(f.requests).toHaveLength(2)
  const worker = JSON.stringify(f.requests[1].messages)
  expect(worker.split('当晚开放四场')).toHaveLength(2)
  expect(worker).toContain('已选北极星')
  expect(worker).not.toContain('日出')
})

it.each(['create', 'edit'])('keeps the optional %s explanation in the receipt, outside the work', async action => {
  const f = await creationWorkspace(n => n === 1 ? { name: 'produce', input: { action, to: 'index.html', reply: true } }
    : n === 2 ? '<delivery-note>在 CATALOG 修改标题。</delivery-note>\r\n' + (action === 'create' ? html
      : JSON.stringify([{ old: 'WORKER_ONLY 3', text: 'WORKER_ONLY 4' }])) : '在 CATALOG 修改标题。', undefined, true, preview)
  const file = join(f.workspaceRoot, 'index.html')
  if (action === 'edit') await writeFile(file, html)
  const run = await f.send('完成网页，告诉我改哪里。')
  expect(run.status).toBe('completed')
  expect(await readFile(file, 'utf8')).toBe(action === 'create' ? html : html.replace('3','4'))
  expect(f.requests).toHaveLength(3)
  const receipt = JSON.stringify(f.requests[2].messages)
  expect(receipt).toContain('在 CATALOG 修改标题。')
  expect(receipt).not.toContain('WORKER_ONLY')
  expect(receipt).toContain('加载状态 complete')
})
