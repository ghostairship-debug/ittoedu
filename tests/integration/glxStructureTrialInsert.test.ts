// @vitest-environment node
import { constants } from 'node:fs'
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { exportGlxOriginal } from '../../src/main/workbench/glx/GlxDelivery'
import { addGlxPage } from '../../src/main/workbench/glx/GlxInsert'
import { createGlxProjectSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { readGlxTrialFigure, editGlxTrialFigure } from '../../src/renderer/documentFiles/html/glxTrialFigure'
import { inlineProject, registrationTrial } from '../helpers/glxInlineSource'

// A pair of external GLX v2 documents can still be supplied for acceptance.
// By default build both real files locally, including the source workbook results.
const { GLX_MIXED_DECK: deck, GLX_MIXED_TRIAL: trial, GLX_MIXED_OUTPUT: out } = process.env

it('inserts the Excel trial page after slide two, keeps the other pages intact and cold-opens the mixed GLX', async () => {
  const { root, host, begin, reopen } = await inlineProject()
  const title = '混排验收', copy = join(root, title + '.glx')
  const create = await begin([])
  if (deck) {
    await copyFile(deck, copy, constants.COPYFILE_EXCL)
  } else {
    const slides = ['集合', '报名人数', '行前准备'].map(name => '<!doctype html><h1>' + name + '</h1>')
    const { session } = await create({ slides }, title + '.glx')
    await host.saveGlx(session.documentId, copy)
    await host.operate({ type: 'close', documentId: session.documentId })
  }
  const sourceFile = trial ?? join(root, '试算.glx')
  if (!trial) {
    const source = await host.createGlx(createGlxModel({ title: '报名结果', files: {
      'index.html': Buffer.from(await registrationTrial()),
    } }))
    await host.saveGlx(source.documentId, sourceFile)
    await host.operate({ type: 'close', documentId: source.documentId })
  }
  const source = await host.open(sourceFile)
  const original = modelToProjectData(source.model)
  const entry = original.manifest.entry
  const html = original.files[entry] as string
  const filename = join(root, '报名试算.html')
  await exportGlxOriginal(host.registry.get(source.documentId), source, entry, filename)
  await host.operate({ type: 'close', documentId: source.documentId })

  const initial = await host.open(copy)
  const session = host.registry.get(initial.documentId)
  const port = createGlxProjectSession(session, { actor: 'human' })
  const before = port.snapshot()
  const second = before.deck.pages[1]
  expect(second).toBeDefined()
  if (before.manifest.title !== title) {
    const renamed = port.snapshot()
    renamed.manifest.title = title
    await port.commit(renamed, port.revision)
  }
  const position = { epoch: initial.epoch, pageId: second.id, baseRevision: port.revision, filename }
  const inserted = await addGlxPage(session, position, host)
  expect(inserted.revision).toBe(position.baseRevision + 1)
  const page = port.snapshot().deck.pages[2]
  expect(page).toMatchObject({ title: '报名试算', width: second.width, height: second.height })
  expect(page.id).not.toBe(original.deck.pages[0].id)
  expect(before.deck.pages.some(item => item.id === page.id || item.path === page.path)).toBe(false)
  await expect(addGlxPage(session, position, host)).rejects.toThrow(/已改变/)
  expect(port.revision).toBe(inserted.revision)
  await rm(filename)
  const { project, snapshot, live } = await reopen(session.documentId, copy)
  expect(snapshot.dirty).toBe(false)
  expect(project.manifest).toMatchObject({ title, projectId: before.manifest.projectId, entry: before.manifest.entry })
  expect(project.deck.pages).toEqual([...before.deck.pages.slice(0, 2), page, ...before.deck.pages.slice(2)])
  expect(project.canvas).toEqual(before.canvas)
  expect(project.bindings).toEqual(before.bindings)
  expect(project.files).toEqual({ ...before.files, [page.path]: html })

  const figure = readGlxTrialFigure(html, '')!
  expect(figure).toMatchObject({ input: 'C3', original: 23, value: 23, minimum: 0, maximum: 40 })
  const editor = createGlxProjectSession(live, { actor: 'human' })
  const edit = editor.snapshot()
  edit.files[page.path] = editGlxTrialFigure(edit.files[page.path] as string, '', figure.id, { value: 24 })
  await editor.commit(edit, editor.revision)
  const edited = readGlxTrialFigure(editor.snapshot().files[page.path] as string, '')
  expect(edited).toMatchObject({ id: figure.id, original: 23, value: 24 })
  expect(readGlxTrialFigure(project.files[page.path] as string, '')).toEqual(figure)

  if (deck && trial && out) {
    const workspace = join(out, 'workspace'), file = join(workspace, title + '.glx')
    await mkdir(workspace, { recursive: true })
    await copyFile(copy, file, constants.COPYFILE_EXCL)
    await writeFile(join(out, 'session.json'), JSON.stringify({
      deck, trial, file, revision: snapshot.revision, dirty: snapshot.dirty, entry: project.manifest.entry,
      originalPages: before.deck.pages, pages: project.deck.pages, sourcePath: entry, inserted: page,
      savedTrial: figure, editorProbeInMemory: edited,
    }, null, 2), { flag: 'wx' })
  }
}, 30_000)
