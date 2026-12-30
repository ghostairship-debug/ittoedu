// @vitest-environment node
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

it.each(['open', 'pinned', 'conflict'])('keeps all four selected photos when creating a new project (%s)', async mode => {
  const old = '旧课/index.html', entry = '新课/index.html'
  const photos = ['器材.png', '器材-2.png', '器材-3.png', '器材-4.png']
  const image = (name: string) => '<img src="assets/' + name + '">'
  const original = '<!doctype html><meta charset="utf-8"><h1>读图课</h1>' + photos.slice(0, 2).map(image).join('')
  const f = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'produce', input: {
      action: 'create', lesson: true, project: true, to: entry, offline: '放映.html', sources: [old],
    } }
    if (turn === 2) return '<<<file 新课/start.js>>>\ndocument.title="四图对比"\n<<<file 新课/index.html>>>\n'
      + original + photos.slice(2).map(image).join('') + '<script src="start.js"></script>'
    return '已交付。'
  }, undefined, true, undefined, true)
  const root = f.workspaceRoot
  const png = (width: number) => sharp({ create: { width, height: 10, channels: 3, background: '#ee7733' } }).png().toBuffer()
  await mkdir(join(root, '旧课/assets'), { recursive: true })
  await mkdir(join(root, '新课'))
  await writeFile(join(root, old), original)
  await writeFile(join(root, '旧课/assets/器材.png'), await png(11))
  await writeFile(join(root, '旧课/assets/器材-2.png'), await png(22))
  const source = mode === 'pinned' ? undefined : await f.host.open(join(root, old))
  const existing = join(root, '新课/assets/器材.png')
  if (mode === 'conflict') {
    await mkdir(join(root, '新课/assets'))
    await writeFile(existing, await png(61))
  }
  const pictures = await Promise.all([33, 44].map(async width => {
    const photo = await f.materials.receiveBytes({ name: '器材.png', source: { kind: 'file' }, bytes: await png(width) })
    return { attachmentId: photo.id, representationId: 'original-image', role: 'reference', delivery: 'inline' } as const
  }))
  const run = await f.send('保留旧课，另做一份工程，在原图后依次追加两张附图，另交独立放映页。', source ? [] : [old], source ? [
    { documentId: source.documentId, epoch: source.epoch, revision: source.revision, writable: [{ kind: 'document' }] },
  ] : [], pictures)
  expect(await readFile(join(root, old), 'utf8')).toBe(original)
  expect(JSON.stringify(f.requests[1]!.messages)).toContain('assets/器材-4.png')
  if (mode === 'conflict') {
    expect(run.status).toBe('partial')
    expect(run.remainingGoal?.join(' ')).toContain(entry)
    expect((await sharp(existing).metadata()).width).toBe(61)
    await expect(readFile(join(root, '放映.html'))).rejects.toMatchObject({ code: 'ENOENT' })
    return
  }
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  const widths = await Promise.all(photos.map(async name => (await sharp(join(root, '新课/assets', name)).metadata()).width))
  expect(widths).toEqual([11, 22, 33, 44])
  const { window } = new JSDOM(await readFile(join(root, '放映.html'), 'utf8'), { runScripts: 'dangerously' })
  try {
    expect(window.document.title).toBe('四图对比')
    const images = Array.from(window.document.images)
    expect(await Promise.all(images.map(async img => (await sharp(Buffer.from(img.src.split(',')[1]!, 'base64')).metadata()).width)))
      .toEqual(widths)
  } finally { window.close() }
})

it.each([false, true])('uses a different destination script only when it was also selected (%s)', async chosen => {
  const html = '<!doctype html><title>旧课</title><script src="board.js"></script>'
  const script = 'document.title="目标课"'
  const f = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'produce', input: { action: 'create', project: true,
      to: 'new/index.html', offline: 'show.html', sources: chosen ? ['old/index.html', 'new/board.js'] : ['old/index.html'] } }
    if (turn === 2) return '<<<file new/index.html>>>\n' + html.replace('旧课', '新课')
    return '已交稿。'
  }, undefined, true, undefined, true)
  const root = f.workspaceRoot
  await mkdir(join(root, 'old'))
  await mkdir(join(root, 'new'))
  await writeFile(join(root, 'old/index.html'), html)
  await writeFile(join(root, 'old/board.js'), 'document.title="旧课讲评"')
  await writeFile(join(root, 'new/board.js'), script)
  const run = await f.send(chosen ? '沿用原入口，换用新课的脚本。' : '另做一份，保留旧课讲评。')
  expect(await readFile(join(root, 'new/board.js'), 'utf8')).toBe(script)
  if (chosen) {
    expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
    expect(await readFile(join(root, 'show.html'), 'utf8')).toContain('目标课')
  } else {
    expect(run.status).toBe('partial')
    expect(run.remainingGoal?.join(' ')).toContain('new/index.html')
    await expect(readFile(join(root, 'show.html'))).rejects.toMatchObject({ code: 'ENOENT' })
  }
})

it.each(['pinned', 'other open'])('keeps the selected map and script together in a standalone lesson (%s)', async mode => {
  const photo = '<img src="assets/底图.png">'
  const contents = photo + '<script src="board.js"></script>'
  const f = await creationWorkspace(turn => turn === 1
    ? { name: 'produce', input: { action: 'create', to: 'new/index.html',
      ...(mode === 'other open' && { sources: ['old/index.html'] }) } }
    : turn === 2 ? '<!doctype html><title>新版</title>' + contents : '已交付。', undefined, true, undefined, true)
  const root = f.workspaceRoot
  const map = (width: number) => sharp({ create: { width, height: 12, channels: 3, background: '#8af' } }).png().toBuffer()
  const original = await map(52), local = await map(29)
  await mkdir(join(root, 'old/assets'), { recursive: true })
  await mkdir(join(root, 'new/assets'), { recursive: true })
  await writeFile(join(root, 'old/index.html'), '<!doctype html>' + contents)
  await writeFile(join(root, 'old/board.js'), 'document.title="所选地图"')
  await writeFile(join(root, 'old/assets/底图.png'), original)
  await writeFile(join(root, 'new/assets/底图.png'), local)
  await writeFile(join(root, 'new/other.html'), '<!doctype html>' + photo)
  const current = mode === 'other open' && await f.host.open(join(root, 'new/other.html'))
  const run = await f.send('保留 old/index.html 的底图和脚本，另做一个离线单页。', current ? [] : ['old/index.html'],
    current ? [{ documentId: current.documentId, epoch: current.epoch, revision: current.revision, writable: [{ kind: 'document' }] }] : [])
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  const html = await readFile(join(root, 'new/index.html'), 'utf8')
  expect(html).toContain(original.toString('base64'))
  const { window } = new JSDOM(html, { runScripts: 'dangerously' })
  try { expect(window.document.title).toBe('所选地图') }
  finally { window.close() }
  expect((await sharp(join(root, 'new/assets/底图.png')).metadata()).width).toBe(29)
})
