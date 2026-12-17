// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { IMAGE_DEFINITION, createImageData } from '../../src/components/image'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { createCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { WorkspaceFiles } from '../../src/main/workbench/WorkspaceFiles'
import { WorkspaceFilesDesktopService } from '../../src/main/workbench/workspaceFilesDesktopService'
import { operateWorkspaceVersions } from '../../src/main/workbench/workspaceVersions'
import { compareWorkspaceCourses } from '../../src/main/workbench/workspaceCourseDiff'

it('tracks ordinary image placements and archives their sources separately from program dependencies', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-image-links-'))
  const folder = path.join(base, '工作空间')
  const files = new WorkspaceFiles(), desktop = new WorkspaceFilesDesktopService(files)
  try {
    const image = (color: string) => Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><circle r="4" fill="' + color + '"/></svg>')
    const original = image('red'), edited = image('blue')
    await fs.mkdir(path.join(folder, '素材'), { recursive: true })
    await Promise.all([
      fs.writeFile(path.join(folder, '素材/封面.SVG'), original),
      fs.writeFile(path.join(folder, '地图.svg'), original),
      fs.writeFile(path.join(folder, '网页图.svg'), edited),
      fs.writeFile(path.join(folder, 'index.html'), '<!doctype html><img src="网页图.svg">'),
    ])
    const { workspaceId, rootEntryId } = await desktop.authorizeRoot(folder)
    const type = 'workspace-links' as const
    const choices = await desktop.operate({ type, workspaceId, request: { action: 'sources', format: 'image' } })
    expect(choices.sort()).toEqual(['素材/封面.SVG', '地图.svg', '网页图.svg'].sort())
    const source = await desktop.operate({ type, workspaceId, request: { action: 'read', path: '素材/封面.SVG' } })
    expect(Buffer.from(source.bytes)).toEqual(original)
    const project = createBlankCourseProjectV10()
    project.definitions[IMAGE_DEFINITION.id] = IMAGE_DEFINITION
    project.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
    const assets = { cover: original, map: edited, pinned: original, old: original, processed: edited, unused: original }
    for (const id of Object.keys(assets)) {
      const link = id === 'cover' ? { path: source.path, mode: 'live' as const }
        : id === 'map' ? { path: '地图.svg', mode: 'manual' as const }
        : id === 'pinned' ? { path: '固定.svg', mode: 'pinned' as const, commit: 'a'.repeat(40) }
        : { path: id + '.svg', mode: 'live' as const }
      project.assets[id] = { id, path: 'assets/' + id + '.svg', mimeType: 'image/svg+xml',
        ...(id !== 'processed' && { workspaceLink: { ...link, version: source.version } }) }
    }
    for (const id of ['cover', 'second', 'map', 'pinned', 'processed']) {
      const data = createImageData(id === 'second' ? 'cover' : id)
      if (id === 'processed') data.originalAssetId = 'old'
      project.instances[id] = { id, name: id, definitionId: IMAGE_DEFINITION.id, data }
    }
    project.instances.page = { id: 'page', definitionId: WEB_DEFINITION.id, data: { html: '<div></div>' },
      authoring: { programLink: { path: 'index.html', mode: 'live', adopted: 'saved', version: 'saved', paths: ['网页图.svg'] } } }
    project.instances[project.rootIds[0]].childIds = ['cover', 'second', 'map', 'pinned', 'processed', 'page']
    const saved = createCourseProjectV10Archive({ project, resources: { assets, components: {} } })
    await fs.writeFile(path.join(folder, '展厅.glx'), saved)
    const copy = structuredClone(project)
    delete copy.assets.cover.workspaceLink
    const detached = createCourseProjectV10Archive({ project: copy, resources: { assets: { ...assets, cover: edited }, components: {} } })
    const changes = compareWorkspaceCourses(saved, detached).changes
    expect(changes.filter(row => row.change === '图片内容')).toHaveLength(1)
    expect(changes.filter(row => row.change === '图片来源' && row.after === '独立内嵌')).toHaveLength(2)
    async function entry(name: string, directoryEntryId = rootEntryId) {
      const page = await files.listChildren({ workspaceId, directoryEntryId })
      const match = page.entries.find(item => item.name === name)
      if (match?.status !== 'accessible') throw new Error('Missing fixture: ' + name)
      return match.entryId
    }
    const inspect = (entryId: string) => desktop.operate({ type, workspaceId, request: { action: 'inspect', entryId } })
    const glx = await entry('展厅.glx'), cover = await entry('封面.SVG', await entry('素材'))
    const [overview, usage, web] = await Promise.all([inspect(glx), inspect(cover), inspect(await entry('网页图.svg'))])
    const images = overview.internal?.filter(item => item.format === 'image')
    expect(images?.map(item => item.id).sort()).toEqual(['cover', 'map', 'pinned'])
    expect(images?.find(item => item.id === 'cover')?.views.map(view => view.instanceId)).toEqual(['cover', 'second'])
    expect(usage.references.map(item => item.state)).toEqual(['current', 'current'])
    expect(overview.references.find(item => item.source === '地图.svg')?.state).toBe('local')
    expect(overview.references.find(item => item.source === '固定.svg')?.state).toBe('pinned')
    expect(web.references).toHaveLength(1)
    expect(web.references[0].location).toContain('经 index.html')
    await fs.writeFile(path.join(folder, source.path), edited)
    expect((await inspect(cover)).references.map(item => item.state)).toEqual(['changed', 'changed'])
    const version = await operateWorkspaceVersions(files, { type: 'workspace-versions', workspaceId,
      request: { action: 'create', name: '含来源', entryIds: [glx], includeSources: true } }, path.join(base, 'storage'))
    expect(version.files.map(item => item.path).sort()).toEqual(['展厅.glx', 'index.html', '网页图.svg', '地图.svg', source.path].sort())
  } finally {
    desktop.dispose()
    await fs.rm(base, { recursive: true, force: true })
  }
}, 15_000)
