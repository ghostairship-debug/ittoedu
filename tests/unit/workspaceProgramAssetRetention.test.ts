// @vitest-environment node
import { writeFile, mkdir } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { expect, it } from 'vitest'
import { glxOfficeSession } from '../helpers/glxOfficeSession'
import { insertGlxFile } from '../../src/main/workbench/glx/GlxInsert'
import { prepareProjectEdit } from '../../src/core/v2/projectEdit'

it('isolates two imports of one directory, preserving manual files and shared dependencies while copies change', async () => {
  const image = (color: string) => '<svg xmlns="http://www.w3.org/2000/svg"><rect width="100" height="100" fill="' + color + '"/></svg>'
  const scope = await glxOfficeSession({ 'index.html': '<img src="art.svg">', 'art.svg': image('black') })
  const filename = join(scope.root, 'index.html')
  await mkdir(join(scope.root, 'styles'))
  await writeFile(filename, '<meta charset="utf-8"><link rel="stylesheet" href="styles/main.css"><script src="app.js"></script>')
  await writeFile(join(scope.root, 'styles', 'main.css'), 'body {background: url("../art.svg")}')
  const insert = async (color: string) => {
    await writeFile(join(scope.root, 'art.svg'), image(color))
    await writeFile(join(scope.root, 'app.js'), 'const theme="' + color + '"')
    await insertGlxFile(scope.owner, filename, { pageId: 'start', epoch: scope.epoch, baseRevision: scope.session.revision })
  }
  await insert('red')
  const edit = scope.snapshot()
  const { path: first, id } = edit.canvas.blocks[0]
  const sibling = (file: string, name: string) => posix.join(posix.dirname(file), name)
  edit.files[sibling(first, 'app.js')] = 'const theme="人工修改"'
  const { next } = prepareProjectEdit(edit, scope.session.revision, { operationId: 'shared', expectedRevision: scope.session.revision,
    operations: [{ op: 'block.duplicate', blockId: id, newBlockId: 'copy' }] })
  await scope.session.commit(next, scope.session.revision)
  await insert('blue')
  const [a, b, c] = scope.snapshot().canvas.blocks
  expect(a.path).toBe(b.path)
  expect(a.path).not.toBe(c.path)
  const prior = await scope.history('undo')
  expect(prior.files[sibling(c.path, 'app.js')]).toBeUndefined()
  expect(prior.files[sibling(first, 'art.svg')]).toBe(image('red'))
  await scope.history('redo')
  const current = scope.snapshot()
  const remove = prepareProjectEdit(current, scope.session.revision, { operationId: 'remove', expectedRevision: scope.session.revision,
    operations: [{ op: 'block.remove', blockId: id }] })
  await scope.session.commit(remove.next, scope.session.revision)
  const saved = await scope.save()
  expect(saved.canvas.blocks.map(block => block.path)).toEqual([first, c.path])
  expect(saved.files['art.svg']).toBe(image('black'))
  expect(saved.files[sibling(first, 'app.js')]).toBe('const theme="人工修改"')
  expect(saved.files[sibling(first, 'art.svg')]).toBe(image('red'))
  expect(saved.files[sibling(c.path, 'app.js')]).toBe('const theme="blue"')
  expect(saved.files[sibling(c.path, 'art.svg')]).toBe(image('blue'))
}, 30000)
