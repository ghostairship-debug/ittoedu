// @vitest-environment node
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { unzipSync, strFromU8 } from 'fflate'
import { expect, it } from 'vitest'
import { HTML_PROGRAM_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { planProgramLink } from '../../src/core/course/embeddedProgram'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { InMemoryComponentCompilation } from '../../src/core/components/compilation/InMemoryComponentCompilation'
import { buildPublishedCourseV4 } from '../../src/core/publish/componentPlatform/buildPublishedCourseV3'
import { createEsbuildComponentCompiler } from '../../src/main/workbench/contentApply/compilation/esbuildComponentCompiler'
import { readWorkspaceProgramSource } from '../../src/main/workbench/workspaceLinks'
import { WorkspaceFiles } from '../../src/main/workbench/WorkspaceFiles'
import { packProgramOriginal } from '../../src/renderer/composition/programOriginal'
import type { DocumentModel } from '../../src/shared/workbench/document'

it('takes an adopted directory through unlink and cold open without shipping source originals to readers', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'adopted-web-'))
  const entry = '草案/地图/路线.html', code = '草案/票数.js'
  const html = '\uFEFF<!doctype html>\r\n<p id="votes">投票</p><script src="../票数.js"></script>'
  const js = 'document.querySelector("#votes").textContent = "满三票胜出"'
  await mkdir(join(workspace, '草案/地图'), { recursive: true })
  await Promise.all([writeFile(join(workspace, entry), html), writeFile(join(workspace, code), js),
    writeFile(join(workspace, '草案/未采用.txt'), '不要收入')])
  const files = new WorkspaceFiles(), { workspaceId } = await files.registerRoot(workspace)
  const project = createBlankCourseProjectV10()
  project.definitions[HTML_PROGRAM_DEFINITION.id] = HTML_PROGRAM_DEFINITION
  const instance = project.instances.card = { id: 'card', definitionId: HTML_PROGRAM_DEFINITION.id, data: { html: '' } }
  project.instances[project.rootIds[0]].childIds = ['card']
  const source = await readWorkspaceProgramSource(files, workspaceId, { action: 'program', path: entry, instance })
  const driver = new CourseV10Driver()
  type Course = Extract<DocumentModel, { kind: 'course-v10' }>
  let model: Course = { kind: 'course-v10', project, resources: { assets: {}, components: {} } }
  const apply = (edits: ReturnType<typeof planProgramLink>) => {
    model = driver.apply(model, captureComponentOperation(model.project, edits)) as Course
  }
  apply(planProgramLink(model, 'card', { action: 'adopt', source, input: { path: entry, mode: 'live' } }))
  await writeFile(join(workspace, code), '新版')
  apply(planProgramLink(model, 'card', { action: 'unlink' }))
  apply([{ type: 'data.set', instanceId: 'card', path: ['html'], value: '<h1>后来在工程中修改</h1>' }])
  const cold = driver.load(driver.serialize(model)) as Course
  const original = cold.project.instances.card.authoring?.programOriginal
  expect(original?.entry).toBe('地图/路线.html')
  expect(cold.project.instances.card.authoring?.programLink).toBeUndefined()
  const extracted = unzipSync((await packProgramOriginal(cold, 'card')).bytes)
  expect(Object.keys(extracted).sort()).toEqual(['地图/路线.html', '票数.js'])
  expect(strFromU8(extracted['票数.js'])).toBe(js)
  expect(Buffer.from(extracted['地图/路线.html']).toString('utf8')).toBe(html)
  const { payload } = await buildPublishedCourseV4({ project: cold.project, assetBytes: cold.resources.assets },
    { compilation: new InMemoryComponentCompilation(createEsbuildComponentCompiler()) })
  expect(payload.assets).toEqual({})
  const output = JSON.stringify(payload)
  expect(output).toContain('后来在工程中修改')
  expect(output).not.toMatch(/programOriginal|program_file_|票数\.js|满三票胜出/)
  cold.resources.assets[original!.files[0].assetId] = Uint8Array.of(0)
  await expect(packProgramOriginal(cold, 'card')).rejects.toThrow(/缺少完整/)
})
