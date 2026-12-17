// @vitest-environment node
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { HTML_PROGRAM_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { localProgramVersion } from '../../src/core/course/embeddedProgram'
import { WorkspaceFiles, type WorkspaceFilesDependencies } from '../../src/main/workbench/WorkspaceFiles'
import { WorkspaceFilesDesktopService } from '../../src/main/workbench/workspaceFilesDesktopService'
import { expandProgramOriginal } from '../../src/renderer/composition/programOriginal'
import { resourceContentSha256 } from '../../src/shared/resourceContent'

const entry = '地图/路线.html'
const html = '\uFEFF<!doctype html>\r\n<link rel="stylesheet" href="../style.css"><img src="插图/地图.png">'
const css = 'body { color: green }'
const image = Uint8Array.of(137, 80, 78, 71, 0, 255)

async function fixture(dependencies: WorkspaceFilesDependencies = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'program-checkout-'))
  const service = new WorkspaceFilesDesktopService(new WorkspaceFiles(dependencies))
  onTestFinished(async () => { service.dispose(); await rm(directory, { recursive: true, force: true }) })
  const root = await service.authorizeRoot(directory)
  const project = createBlankCourseProjectV10()
  const assets = { entry: new TextEncoder().encode(html), css: new TextEncoder().encode(css), image }
  const files = [{ path: entry, assetId: 'entry' }, { path: 'style.css', assetId: 'css' },
    { path: '地图/插图/地图.png', assetId: 'image' }]
  for (const [id, bytes] of Object.entries(assets)) {
    project.assets[id] = { id, path: 'program-sources/' + id + '.bin', programFileVersion: resourceContentSha256(bytes) }
  }
  project.instances.web = { id: 'web', definitionId: HTML_PROGRAM_DEFINITION.id, data: { html: '<p>后来在工程里编辑</p>' },
    authoring: { programOriginal: { entry, version: 'adopted', files } } }
  const target = { project, resources: { assets, components: {} } }
  return { directory, target, expand: () => expandProgramOriginal(target, 'web', service.operate, root) }
}

it('creates an independent source tree with the adopted files, preserving existing files and folders', async () => {
  const { directory, expand } = await fixture()
  const occupied = join(directory, '路线（源码）')
  await mkdir(occupied)
  await Promise.all([writeFile(join(occupied, 'style.css'), '已有内容'), writeFile(occupied + ' (2)', '已有文件')])
  const folder = '路线（源码） (3)'
  expect(await expand()).toEqual({ path: folder + '/' + entry, count: 3 })
  const [source, style, picture, initial, existing, other] = await Promise.all([
    readFile(join(directory, folder, entry), 'utf8'), readFile(join(directory, folder, 'style.css'), 'utf8'),
    readFile(join(directory, folder, '地图/插图/地图.png')), readdir(occupied),
    readFile(join(occupied, 'style.css'), 'utf8'), readFile(occupied + ' (2)', 'utf8'),
  ])
  expect(source).toBe(html)
  expect(style).toBe(css)
  expect(picture).toEqual(Buffer.from(image))
  expect(initial).toEqual(['style.css'])
  expect(existing).toBe('已有内容')
  expect(other).toBe('已有文件')
})

it('keeps a partial copy without returning a linkable entry, then retries in a new directory', async () => {
  let denyStyle = true
  const { directory, expand } = await fixture({ aroundMutation: async (action, perform) => {
    if (denyStyle && action.kind === 'create-file' && action.target?.resolvedPath.endsWith('style.css'))
      throw new Error('style.css 写入失败')
    return perform()
  } })
  await expect(expand()).rejects.toThrow(/未关联.*副本保留在「路线（源码）」.*style.css 写入失败/)
  expect(await readFile(join(directory, '路线（源码）', entry), 'utf8')).toBe(html)
  denyStyle = false
  expect(await expand()).toEqual({ path: '路线（源码） (2)/' + entry, count: 3 })
  expect(await readdir(join(directory, '路线（源码）'))).not.toContain('style.css')
})

it('validates every retained source before creating a folder', async () => {
  const { directory, target, expand } = await fixture()
  target.resources.assets.image = Uint8Array.of(0)
  await expect(expand()).rejects.toThrow(/缺少完整的「地图\/插图\/地图.png」/)
  expect(await readdir(directory)).toEqual([])
})

it('checks out a script corrected in the GLX while preserving the adopted author files', async () => {
  const { directory, target, expand } = await fixture()
  const instance = target.project.instances.web
  const before = '<h1>活动</h1><script>const next=1</script>'
  const corrected = before.replace('next=1', 'proceed=2')
  const bytes = target.resources.assets.entry = new TextEncoder().encode('\uFEFF' + before)
  target.project.assets.entry.programFileVersion = resourceContentSha256(bytes)
  instance.authoring!.programOriginal!.adopted = localProgramVersion({ ...instance, data: { html: before } }, {})
  instance.data = { html: corrected }
  const result = await expand()
  expect(result.projected).toBe(true)
  expect(await readFile(join(directory, result.path), 'utf8')).toBe('\uFEFF' + corrected)
  expect(new TextDecoder().decode(target.resources.assets.entry)).toBe(before)
})
