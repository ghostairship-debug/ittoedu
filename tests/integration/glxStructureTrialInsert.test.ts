// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { extractComponentLibraryEntry, prepareComponentLibraryInsertion } from '../../src/core/components/library'
import { openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { readGlxTrialFigure, editGlxTrialFigure } from '../../src/renderer/documentFiles/html/glxTrialFigure'
import { componentDefinitionBuiltinKey } from '../../src/shared/contracts/component-platform/project'

// The two real authoring outputs live outside the checkout. Use a new output directory on each run.
const { GLX_MIXED_DECK: deck, GLX_MIXED_TRIAL: trial, GLX_MIXED_OUTPUT: out } = process.env
it.runIf(Boolean(deck && trial && out))('inserts the Excel trial program after slide two and cold-opens the mixed GLX', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'glx-mixed-'))
  const title = '混排验收', copy = join(scratch, title + '.glx')
  const [sourceBytes] = await Promise.all([readFile(trial!), copyFile(deck!, copy, constants.COPYFILE_EXCL)])
  const source = openCourseProjectV10Archive(sourceBytes)
  const sourceId = source.project.entry!.rootInstanceId, original = source.project.instances[sourceId]!
  const host = new DocumentHostService(join(scratch, 'session'))
  const initial = await host.internalAPI.open(copy)
  if (initial.model.kind !== 'course-v10') throw new Error('Expected a GLX deck')
  const before = initial.model.project, second = before.rootIds[1]!
  expect(before.instances[second].container?.kind).toBe('slide')
  const extracted = extractComponentLibraryEntry(source.project, source.resources, {
    id: 'library_' + randomUUID(), title: source.project.title, kind: 'objects', rootIds: [sourceId],
  })
  const insert = prepareComponentLibraryInsertion(before, extracted.entry, {
    container: { kind: 'surface', surfaceId: second }, placement: 'root', index: 0,
  })
  const diagnostics = [...extracted.diagnostics, ...insert.diagnostics]
  const importedId = insert.identities.instances.get(sourceId)!
  expect(importedId).not.toBe(sourceId)
  const command = captureComponentOperation(before, [{ type: 'project.title.set', title }, ...insert.command.edits])
  const receipt = await host.internalAPI.dispatch({
    documentId: initial.documentId, epoch: initial.epoch, baseRevision: initial.revision,
    actor: 'human', operationId: 'insert-trial', mutation: { type: 'command', command },
  })
  expect(receipt).toMatchObject({ status: 'applied' })
  const saved = await host.internalAPI.save(initial.documentId, copy)
  expect(saved.dirty).toBe(false)
  await host.registry.close(initial.documentId)

  const workspace = join(out!, 'workspace'), file = join(workspace, title + '.glx')
  await mkdir(workspace, { recursive: true })
  await copyFile(copy, file, constants.COPYFILE_EXCL)
  const cold = await new DocumentHostService(join(scratch, 'cold')).internalAPI.open(file)
  if (cold.model.kind !== 'course-v10') throw new Error('Expected the saved GLX')
  expect(cold.dirty).toBe(false)
  const project = cold.model.project, imported = project.instances[importedId]!
  expect(project.title).toBe(title)
  expect(project.entry).toEqual(before.entry)
  expect(project.rootIds).toEqual([...before.rootIds.slice(0, 2), importedId, ...before.rootIds.slice(2)])
  for (const [id, instance] of Object.entries(before.instances)) expect(project.instances[id]).toEqual(instance)
  for (const [id, definition] of Object.entries(before.definitions)) expect(project.definitions[id]).toEqual(definition)
  expect(imported.container).toBeUndefined()
  expect(imported.definitionId).toBe(insert.identities.definitions.get(original.definitionId))
  expect(componentDefinitionBuiltinKey(project.definitions[imported.definitionId])).toBe('guoling.html-program')
  expect(imported.data).toEqual(original.data)
  const html = (imported.data as { html: string }).html
  const figure = readGlxTrialFigure(html, '')
  expect(figure).toMatchObject({ input: 'C3', original: 23, value: 23, minimum: 0, maximum: 40 })
  // Exercise the actual property editor on a separate value, keeping the saved example at 23.
  const edited = readGlxTrialFigure(editGlxTrialFigure(html, '', figure!.id, { value: 24 }), '')
  expect(edited).toMatchObject({ id: figure!.id, original: 23, value: 24 })
  const identities = Object.fromEntries(Object.entries(insert.identities).map(([key, map]) => [key, Object.fromEntries(map)]))
  await writeFile(join(out!, 'session.json'), JSON.stringify({
    deck, trial, file, identities, diagnostics, receipt: receipt.status, revision: cold.revision, dirty: cold.dirty,
    entry: project.entry, originalRoots: before.rootIds, originalInstances: Object.keys(before.instances).length,
    roots: project.rootIds.map(id => ({ id, name: project.instances[id].name, kind: project.instances[id].container?.kind ?? 'program' })),
    savedTrial: figure, editorProbeInMemory: edited,
  }, null, 2), { flag: 'wx' })
}, 30_000)
