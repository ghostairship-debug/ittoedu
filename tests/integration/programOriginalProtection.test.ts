// @vitest-environment node
import type { BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'
import { HTML_PROGRAM_DEFINITION, type WebData } from '../../src/components/web/data'
import { InMemoryComponentCompilation } from '../../src/core/components/compilation/InMemoryComponentCompilation'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { boundAssets, localProgramVersion, planProgramAdoption, planProgramLink,
  preparedProgramVersion, programAdoptedVersion } from '../../src/core/course/embeddedProgram'
import { SourceLinkConflict } from '../../src/core/course/embeddedSourceLink'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { buildPublishedCourseV4 } from '../../src/core/publish/componentPlatform/buildPublishedCourseV3'
import { createEsbuildComponentCompiler } from '../../src/main/workbench/contentApply/compilation/esbuildComponentCompiler'
import { prepareWorkspaceProgram } from '../../src/main/workbench/contentApply/workspaceProgram'
import { saveIndependentCourseCopy } from '../../src/main/workbench/independentCourseCopy'
import type { DocumentModel, DocumentSnapshot } from '../../src/shared/workbench/document'
import type { WorkspaceProgramSource } from '../../src/shared/workbench/workspaceLinks'

const destination = vi.hoisted(() => ({ bytes: new Uint8Array() as Uint8Array }))
vi.mock('../../src/main/fileDialogs', () => ({
  async saveProjectFile(_window: BrowserWindow, { bytes }: { bytes: Uint8Array }) {
    destination.bytes = bytes
    return { path: '独立.glx' }
  },
}))
vi.mock('../../src/main/workbench/workspaceFilesDesktopService', () => ({ operateWorkspaceFiles: vi.fn() }))

type Course = Extract<DocumentModel, { kind: 'course-v10' }>
const driver = new CourseV10Driver()
const input = { path: '交接/路线.html', mode: 'manual' as const }
const card = (model: Course) => model.project.instances.card
const apply = (model: Course, edits: ReturnType<typeof planProgramLink>) =>
  driver.apply(model, captureComponentOperation(model.project, edits, [], { resources: model.resources })) as Course
const reopen = (model: Course) => driver.load(driver.serialize(model)) as Course
const bytes = (value: string) => new TextEncoder().encode(value)

async function read(model: Course, n: number): Promise<WorkspaceProgramSource> {
  const html = '<h1 id="title">原题</h1><img src="地图.svg"><script type="module" src="vote.js"></script>'
  const siblingFiles = new Map([['vote.js', bytes('export const finish=' + n)],
    ['地图.svg', bytes('<svg width="8" height="8" xmlns="http://www.w3.org/2000/svg"/>')]])
  const instance = card(model)
  const prepared = await prepareWorkspaceProgram({ html, siblingFiles, instance, assetVersions: boundAssets(instance, model.resources.assets) })
  const files = [...siblingFiles].map(([path, bytes]) => ({ path, bytes }))
  return { ...prepared, version: String(n), paths: ['交接/vote.js', '交接/地图.svg'],
    original: { entry: '路线.html', files: [{ path: '路线.html', bytes: bytes(html) }, ...files] } }
}
async function initial(linked: boolean) {
  const project = createBlankCourseProjectV10()
  project.definitions[HTML_PROGRAM_DEFINITION.id] = HTML_PROGRAM_DEFINITION
  project.instances.card = { id: 'card', definitionId: HTML_PROGRAM_DEFINITION.id, data: { html: '' } }
  project.instances[project.rootIds[0]].childIds = ['card']
  const model: Course = { kind: 'course-v10', project, resources: { assets: {}, components: {} } }
  const source = await read(model, 3)
  return apply(model, planProgramAdoption(model, card(model), { input: linked ? input : undefined, source }).edits)
}
const edit = (model: Course) => apply(model, [{ type: 'data.set', instanceId: 'card',
  path: ['modules', 'vote.js'], value: 'export const finish=4' }])
const adopt = (model: Course, source: WorkspaceProgramSource, overwrite = false) =>
  apply(model, planProgramLink(model, 'card', { action: 'adopt', input, source, overwrite }))

it('keeps embedded originals editable across relinking without leaking their adopted fingerprint to readers', async () => {
  const embedded = reopen(await initial(false))
  const baseline = localProgramVersion(card(embedded), embedded.resources.assets)
  expect(card(embedded).authoring?.programOriginal?.adopted).toBe(baseline)
  const next = adopt(embedded, await read(embedded, 5))
  expect(card(next).authoring?.programOriginal).not.toHaveProperty('adopted')
  expect(card(next).authoring?.programLink?.adopted).toBe(localProgramVersion(card(next), next.resources.assets))

  const local = edit(next)
  const detached = reopen(apply(local, planProgramLink(local, 'card', { action: 'unlink' })))
  expect(programAdoptedVersion(card(detached))).toBe(programAdoptedVersion(card(next)))
  for (const n of [5, 6]) {
    const candidate = await read(detached, n)
    expect(() => adopt(detached, candidate)).toThrow(SourceLinkConflict)
  }
  const { payload } = await buildPublishedCourseV4({ project: detached.project, assetBytes: detached.resources.assets },
    { compilation: new InMemoryComponentCompilation(createEsbuildComponentCompiler()) })
  const output = JSON.stringify(payload)
  expect(output).not.toMatch(/programOriginal|program_file_|"adopted"|programLink/)
  expect(output).not.toContain(programAdoptedVersion(card(detached))!)
  expect((card(detached).data as WebData).modules?.['vote.js']).toContain('finish=4')
})

it('copies the accepted baseline rather than blessing later local edits when saving an independent GLX', async () => {
  const linked = edit(await initial(true))
  const snapshot: DocumentSnapshot = { documentId: 'doc', epoch: 'epoch', model: linked, revision: linked.project.revision,
    binding: { kind: 'untitled', suggestedName: '来源.glx' }, dirty: true, saving: false, recoverable: true, undoDepth: 1, redoDepth: 0 }
  await saveIndependentCourseCopy({} as BrowserWindow, { read: async () => snapshot }, 'doc', 'epoch')
  const copy = driver.load(destination.bytes) as Course
  expect(card(copy).authoring?.programLink).toBeUndefined()
  expect(card(copy).authoring?.programOriginal?.adopted).toBe(card(linked).authoring?.programLink?.adopted)
  expect(card(linked).authoring?.programOriginal).not.toHaveProperty('adopted')
  const candidate = await read(copy, 5)
  expect(() => adopt(copy, candidate)).toThrow(SourceLinkConflict)
  expect((card(adopt(copy, candidate, true)).data as WebData).modules?.['vote.js']).toContain('finish=5')
})

it('uses a recovered legacy baseline only for a program with a saved original', async () => {
  const legacy = await initial(false)
  delete card(legacy).authoring!.programOriginal!.adopted
  const originalAdopted = preparedProgramVersion(await read(legacy, 3), boundAssets(card(legacy), legacy.resources.assets))
  const source = { ...await read(legacy, 5), originalAdopted }
  expect(programAdoptedVersion({ ...card(legacy), authoring: {} }, originalAdopted)).toBeUndefined()
  expect(card(adopt(legacy, source)).authoring?.programLink?.version).toBe('5')
  const local = edit(legacy)
  expect(() => adopt(local, source)).toThrow(SourceLinkConflict)
  expect(() => adopt(local, { ...source, originalAdopted: undefined })).toThrow(SourceLinkConflict)
})
