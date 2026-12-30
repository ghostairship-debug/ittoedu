// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

async function referenceImage({ materials }: Awaited<ReturnType<typeof creationWorkspace>>) {
  const bytes = await sharp({ create: { width: 16, height: 12, channels: 3, background: '#eb8024' } }).png().toBuffer()
  const photo = await materials.receiveBytes({ name: '实验示意.png', source: { kind: 'file' }, bytes })
  return { image: { attachmentId: photo.id, representationId: 'original-image', delivery: 'inline', role: 'reference' } as const,
    url: 'data:image/png;base64,' + bytes.toString('base64') }
}

it('embeds the selected image under its supplied name even when a different disk file shares it', async () => {
  const f = await creationWorkspace(turn => turn === 1
    ? { name: 'produce', input: { action: 'create', lesson: true, to: 'index.html' } }
    : turn === 2 ? '<!doctype html><meta charset=utf-8><img alt="地形" src="assets/实验示意.png"><button>标出路线</button>'
      : '已交付。', undefined, true, undefined, true)
  const { image, url } = await referenceImage(f)
  const folder = join(f.workspaceRoot, 'assets'), prior = join(folder, '实验示意.png')
  await mkdir(folder)
  await sharp({ create: { width: 12, height: 10, channels: 3, background: '#003377' } }).png().toFile(prior)
  const run = await f.send('在这张图上标出路线。只交单文件课件。', [], [], [image])
  expect(run.status, JSON.stringify(run.failure)).toBe('completed')
  expect(f.requests).toHaveLength(3)
  expect(JSON.stringify(f.requests[1]?.messages)).toContain('assets/实验示意.png')
  const html = await readFile(join(f.workspaceRoot, 'index.html'), 'utf8')
  expect(html).toContain(url)
  expect(await sharp(prior).metadata()).toMatchObject({ width: 12, height: 10 })
  expect(html).toContain('标出路线')
  expect(JSON.stringify(f.requests[2]?.messages)).not.toContain(url)
})

it.each(['file.write', 'file.patch'])('resolves an original by name in a direct single-file %s', async method => {
  const photo = '<img src="assets/实验示意.png">'
  const f = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'file.write', input: {
      mode: 'create', path: 'index.html', inlineImages: true,
      content: '<!doctype html><h1>实验</h1>' + (method === 'file.write' ? photo : '<p>待补图</p>'),
    } }
    if (turn === 2 && method === 'file.patch') return { name: 'file.patch', input: {
      path: 'index.html', oldText: '<p>待补图</p>', newText: photo,
    } }
    return '已保存。'
  }, undefined, false, undefined, true)
  const { image, url } = await referenceImage(f)
  const run = await f.send('把实验示意图放在标题下，交一份单文件网页。', [], [], [image])
  expect(run.status, JSON.stringify(run.tools.map(t => [t.call.name, t.result?.kind === 'error' && t.result.code]))).toBe('completed')
  const page = await readFile(join(f.workspaceRoot, 'index.html'), 'utf8')
  expect(page).toContain(url)
  expect(page).toContain('<h1>实验</h1>')
})

it('keeps referenced originals editable beside the project and includes them in the offline page', async () => {
  const f = await creationWorkspace((turn, request) => {
    if (turn === 1 && request.tools?.some(t => t.name === 'produce'))
      return { name: 'produce', input: { action: 'create', project: true, to: 'index.html', offline: 'show.html' } }
    if (turn === 2) return '<<<file trial.js>>>\ndocument.title = "图示实验"\n<<<file index.html>>>\n'
      + '<!doctype html><meta charset=utf-8><h1>先预测再观察</h1><img src="assets/实验示意.png"><script src="trial.js"></script>'
    return '收到。'
  }, undefined, true, undefined, true)
  const { image, url } = await referenceImage(f)
  const notes = await f.materials.receiveBytes({ name: '要求.txt', source: { kind: 'file' }, bytes: Buffer.from('先预测再观察') })
  const unused = await f.materials.receiveBytes({ name: '备选.png', source: { kind: 'file' },
    bytes: await sharp({ create: { width: 10, height: 10, channels: 3, background: '#002255' } }).png().toBuffer() })
  const run = await f.send('参考图文做实验课件，交分件原稿和离线 show.html。', [], [], [image,
    { ...image, attachmentId: unused.id },
    { attachmentId: notes.id, representationId: 'original-text', role: 'reference' }])
  expect(f.requests[0].tools?.map(t => t.name)).toEqual(expect.arrayContaining(['produce', 'write']))
  expect(run.status, JSON.stringify(run.failure)).toBe('completed')
  expect(f.requests).toHaveLength(3)
  const worker = JSON.stringify(f.requests[1].messages)
  expect(worker.split(url)).toHaveLength(2)
  expect(worker.split('先预测再观察')).toHaveLength(2)
  expect(worker).toContain('assets/实验示意.png')
  expect(worker).not.toMatch(/用户画面选区|指定片中时刻/)
  expect(JSON.stringify(f.requests[2].messages)).not.toContain(url)
  const receipt = f.requests[2].messages.find(m => typeof m.content === 'string' && m.content.includes('工作流回执'))
  expect(receipt?.content).toMatch(/已保存 .*实验示意\.png/)
  expect(receipt?.content).not.toContain('备选.png')
  const entry = run.tools.find(t => t.call.name === 'file.write' && (t.call.input as { path?: string }).path === 'index.html')
  expect(entry?.effectPaths).toEqual([join(f.workspaceRoot, 'index.html'), join(f.workspaceRoot, 'assets', '实验示意.png')])
  const folder = join(f.workspaceRoot, 'assets')
  expect(await readdir(folder)).toEqual(['实验示意.png'])
  expect(await sharp(join(folder, '实验示意.png')).metadata()).toMatchObject({ width: 16, height: 12 })
  expect(await readFile(join(f.workspaceRoot, 'index.html'), 'utf8')).toContain('src="assets/实验示意.png"')
  const page = await readFile(join(f.workspaceRoot, 'show.html'), 'utf8')
  expect(page).toContain(url)
  expect(page).toContain('图示实验')
  expect(page).toContain('先预测再观察')
})

it.each(['project', 'single', 'css', 'same-name', 'dynamic'])('keeps both the open page photo and a new attachment in a new folder (%s)', async mode => {
  const project = mode === 'project' || mode === 'css'
  const oldName = mode === 'same-name' ? '实验示意.png' : '原图.png'
  const newName = mode === 'same-name' ? '实验示意-2.png' : '实验示意.png'
  const oldImage = `<img src="assets/${oldName}">`
  const style = mode === 'css' ? '<<<file new/lesson.css>>>\nbody{background:url("assets/原图.png")}\n' : ''
  const markup = mode === 'dynamic'
    ? '<!doctype html><script>function photo(name){const img=new Image();img.src="assets/"+name;return img.src}</script>'
    : '<!doctype html>' + (style ? '<link rel="stylesheet" href="lesson.css">' : oldImage)
      + `<img src="assets/${newName}">`
  const f = await creationWorkspace(turn => turn === 1
    ? { name: 'produce', input: { action: 'create', project, to: 'new/index.html', sources: ['old/index.html'] } }
    : turn === 2 ? style + (project ? '<<<file new/index.html>>>\n' : '') + markup : '已完成。', undefined, true, undefined, true)
  const { image, url } = await referenceImage(f)
  const original = await sharp({ create: { width: 12, height: 10, channels: 3, background: '#003377' } }).png().toBuffer()
  const old = join(f.workspaceRoot, 'old'), target = join(f.workspaceRoot, 'new')
  await mkdir(join(old, 'assets'), { recursive: true })
  await mkdir(target)
  await writeFile(join(old, 'assets', oldName), original)
  const source = join(old, 'index.html')
  await writeFile(source, '<!doctype html>' + oldImage)
  const { documentId, epoch, revision } = await f.host.open(source)
  const run = await f.send('保留底图，和附图并排，另交到 new/index.html。', [], [
    { documentId, epoch, revision, writable: [{ kind: 'document' }] },
  ], [image])
  expect(run.status, JSON.stringify(run.tools.map(t => [t.call.name, t.result?.kind === 'error' && t.result.message]))).toBe('completed')
  const page = await readFile(join(target, 'index.html'), 'utf8')
  expect(JSON.stringify(f.requests[1]?.messages)).toContain('assets/' + oldName)
  expect(JSON.stringify(f.requests[1]?.messages)).toContain('assets/' + newName)
  if (project) {
    expect(page).toContain(style ? 'lesson.css' : oldImage)
    expect(await sharp(join(target, 'assets', '原图.png')).metadata()).toMatchObject({ width: 12, height: 10 })
    expect(await sharp(join(target, 'assets', '实验示意.png')).metadata()).toMatchObject({ width: 16, height: 12 })
  } else {
    if (mode === 'dynamic') {
      const script = page.match(/<script>([\s\S]*?)<\/script>/)![1]
      const photo = new Function('Image', script + ';return photo')(class {})
      expect(photo(newName)).toBe(url)
      expect(photo(oldName)).toBe('data:image/png;base64,' + original.toString('base64'))
    }
    expect(page).toContain('data:image/png;base64,' + original.toString('base64'))
    expect(page).toContain(url)
    expect(await readdir(target)).toEqual(['index.html'])
  }
})

it('reports the missing entry when a sibling was saved but its photo conflicts', async () => {
  const f = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'produce', input: { action: 'create', project: true, to: 'new/index.html' } }
    if (turn === 2) return '<<<file new/lesson.js>>>\ndocument.title = "山脊"\n<<<file new/index.html>>>\n'
      + '<!doctype html><img src="assets/实验示意.png"><script src="lesson.js"></script>'
    return '已完成。'
  }, undefined, true, undefined, true)
  const folder = join(f.workspaceRoot, 'new'), existing = join(folder, 'assets', '实验示意.png')
  await mkdir(join(folder, 'assets'), { recursive: true })
  await sharp({ create: { width: 12, height: 10, channels: 3, background: '#003377' } }).png().toFile(existing)
  const { image } = await referenceImage(f)
  const run = await f.send('用附图做可换图的分件课件。', [], [], [image])
  expect(await readFile(join(folder, 'lesson.js'), 'utf8')).toContain('山脊')
  expect(await readdir(folder)).not.toContain('index.html')
  expect(await sharp(existing).metadata()).toMatchObject({ width: 12, height: 10 })
  const receipt = f.requests[2].messages.find(m => typeof m.content === 'string' && m.content.includes('工作流回执'))
  expect(run.status, JSON.stringify(receipt?.content)).toBe('partial')
  expect(receipt?.content).toContain('lesson.js')
  expect(receipt?.content).toMatch(/new\/index\.html.*不同附件/)
  expect(run.remainingGoal?.join(' ')).toContain('new/index.html')
})

it('still lets the main conversation edit a live lesson directly beside a reference image', async () => {
  const f = await creationWorkspace(turn => turn === 1
    ? { name: 'write', input: { body: [{ old: '黄灯', text: '橙灯' }], finish: true } } : '已保存。', undefined, true, undefined, true)
  const file = join(f.workspaceRoot, 'index.html')
  const html = '<!doctype html><h1>实验课</h1><p>黄灯</p>'
  const current = html.replace('实验课', '老师手改')
  await writeFile(file, html)
  const { documentId, epoch, revision } = await f.host.open(file)
  await f.host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: current } } })
  const { image } = await referenceImage(f)
  const run = await f.send('按照图示把黄灯改成橙灯。', [], [
    { documentId, epoch, revision: revision + 1, writable: [{ kind: 'document' }] },
  ], [image])
  expect(f.requests[0].tools?.find(t => t.name === 'produce')?.description).toContain('参考图')
  expect(run.status, JSON.stringify([run.failure, run.remainingGoal, run.tools])).toBe('completed')
  expect(run.tools.filter(t => t.origin !== 'host').map(t => t.call.name)).toEqual(['file.patch'])
  expect(await readFile(file, 'utf8')).toBe(current.replace('黄灯', '橙灯'))
})

it.each(['target', 'source'])('keeps a %s image on the ordinary material path', async kind => {
  const f = await creationWorkspace(() => '收到。', undefined, true)
  const { image } = await referenceImage(f)
  await f.send('聊聊实验设计。', [], [], [kind === 'target' ? { ...image, role: 'target' } : { ...image, delivery: 'source' }])
  expect(f.requests[0].tools?.map(t => t.name)).not.toContain('produce')
})
