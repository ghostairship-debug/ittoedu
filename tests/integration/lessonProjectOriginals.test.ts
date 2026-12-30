// @vitest-environment node
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

it('collects the original images referenced by existing styles and scripts beside a new lesson', async () => {
  const cssFile = '课程/vendor/theme.css', scriptFile = '课程/vendor/theme.js'
  const f = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'produce', input: {
      action: 'create', project: true, lesson: true, to: '课程/index.html', offline: '放映.html',
      sources: [cssFile, scriptFile],
    } }
    if (turn === 2) return '<<<file 课程/lesson.css>>>\n@import "./vendor/theme.css";\n'
      + '<<<file 课程/index.html>>>\n<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="lesson.css">'
      + '<h1>读图课</h1><script src="vendor/theme.js"></script>'
    return '已交付。'
  }, undefined, true, undefined, true)
  const root = f.workspaceRoot
  const css = 'body{background-image:url("../assets/地形.png")}'
  const script = 'const img=new Image();img.src="assets/示意.png";document.body.append(img)'
  await mkdir(join(root, '课程/vendor'), { recursive: true })
  await writeFile(join(root, cssFile), css)
  await writeFile(join(root, scriptFile), script)
  const pictures = await Promise.all(['地形.png', '示意.png'].map(async (name, i) => {
    const width = 16 + i
    const bytes = await sharp({ create: { width, height: 12, channels: 3, background: '#ee7733' } }).png().toBuffer()
    const photo = await f.materials.receiveBytes({ name, source: { kind: 'file' }, bytes })
    return { name, width, url: 'data:image/png;base64,' + bytes.toString('base64'), attachmentId: photo.id }
  }))
  const run = await f.send('沿用课程里的样式与脚本，用两张附图做可换图的工程，另交独立放映页。', [], [],
    pictures.map(({ attachmentId }) => ({ attachmentId, representationId: 'original-image', role: 'reference', delivery: 'inline' })))
  expect(run.status, JSON.stringify([run.failure, run.remainingGoal, run.tools.map(t =>
    [t.call.name, t.result?.kind === 'error' && t.result.message])])).toBe('completed')
  expect(await readFile(join(root, cssFile), 'utf8')).toBe(css)
  expect(await readFile(join(root, scriptFile), 'utf8')).toBe(script)
  const page = await readFile(join(root, '放映.html'), 'utf8')
  for (const { name, width, url } of pictures) {
    expect(await sharp(join(root, '课程/assets', name)).metadata()).toMatchObject({ width, height: 12 })
    expect(page).toContain(url)
  }
})
