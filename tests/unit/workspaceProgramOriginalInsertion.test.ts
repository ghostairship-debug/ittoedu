// @vitest-environment node
import { writeFile, rm, mkdir } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { expect, it } from 'vitest'
import { glxOfficeSession } from '../helpers/glxOfficeSession'
import { addGlxPage, insertGlxOriginal } from '../../src/main/workbench/glx/GlxInsert'

it.each(['page', 'block'])('inserts a complete HTML source as a %s without replacing the existing program', async kind => {
  const existing = '<button>原有程序</button>'
  const scope = await glxOfficeSession({ 'index.html': existing, 'style.css': 'h1 {color:teal}' })
  const directory = join(scope.root, '活动'), filename = join(directory, '入口.html')
  const html = '<meta charset="utf-8"><link rel="stylesheet" href="style.css"><h1>春游</h1><script src="app.js"></script>'
  const css = 'h1 {color:green}', js = 'document.querySelector("h1").onclick=()=>alert("报名")'
  await mkdir(directory)
  for (const [file, content] of [['入口.html', html], ['style.css', css], ['app.js', js], ['无关.txt', '无关内容']])
    await writeFile(join(directory, file), content)
  const target = { pageId: 'start', epoch: scope.epoch, baseRevision: scope.session.revision }
  if (kind === 'page') await addGlxPage(scope.owner, { ...target, filename }, scope.host)
  else await insertGlxOriginal(scope.host, scope.owner, { path: filename }, target, async file => {
    expect(file).toBe(filename)
    return file
  })
  await rm(directory, { recursive: true })
  const check = (project: ReturnType<typeof scope.snapshot>) => {
    expect(project.deck.pages[0]).toMatchObject({ path: 'index.html', id: 'start' })
    expect(project.files['index.html']).toBe(existing)
    expect(project.files['style.css']).toBe('h1 {color:teal}')
    const path = kind === 'page' ? project.deck.pages[1].path : project.canvas.blocks[0].path
    expect(project.files[path]).toBe(html)
    expect(project.files[posix.join(posix.dirname(path), 'style.css')]).toBe(css)
    expect(project.files[posix.join(posix.dirname(path), 'app.js')]).toBe(js)
    expect(Object.keys(project.files).some(file => file.includes('无关.txt'))).toBe(false)
  }
  check(scope.snapshot())
  const prior = await scope.history('undo')
  expect(Object.keys(prior.files).sort()).toEqual(['index.html', 'style.css'])
  check(await scope.history('redo'))
  check(await scope.save())
}, 30000)
