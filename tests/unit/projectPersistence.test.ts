// @vitest-environment node
import os from 'node:os'
import path from 'node:path'
import { promises as fs } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listRecentProjects, recordRecentProject } from '../../src/main/projectPersistence'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { createBlankGlxBytes, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { createGlxProjectSession, modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'

const electronState = vi.hoisted(() => ({ userDataPath: '' }))
vi.mock('electron', () => ({ app: { getPath: () => electronState.userDataPath } }))

async function writeProjectFile(filename: string, title: string) {
  await fs.writeFile(filename, await createBlankGlxBytes(title))
}

describe('projectPersistence', () => {
  let testRoot = ''

  beforeEach(async () => {
    testRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-persistence-'))
    electronState.userDataPath = testRoot
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    electronState.userDataPath = ''
    if (testRoot) await fs.rm(testRoot, { recursive: true, force: true })
  })

  it('最近工程去重、按最近时间排序并限制为十二项', async () => {
    const projects = Array.from({ length: 14 }, (_, index) =>
      path.join(testRoot, `lesson-${index}.glx`),
    )
    await Promise.all(
      projects.map((filePath, index) => writeProjectFile(filePath, String(index))),
    )

    let timestamp = 1_800_000_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => ++timestamp)
    for (const filePath of projects) await recordRecentProject(filePath)
    await recordRecentProject(projects[5]!)

    const recent = await listRecentProjects()
    expect(recent).toHaveLength(12)
    expect(recent[0]?.path).toBe(projects[5])
    expect(new Set(recent.map((entry) => entry.path)).size).toBe(12)
    expect(recent.map((entry) => entry.lastOpenedAt)).toEqual(
      [...recent.map((entry) => entry.lastOpenedAt)].sort((a, b) => b - a),
    )

    const persisted = JSON.parse(
      await fs.readFile(
        path.join(testRoot, 'project-data', 'recent-projects.json'),
        'utf8',
      ),
    ) as { projects: unknown[] }
    expect(persisted.projects).toHaveLength(12)
  })

  it('过滤已经缺失的工程，并同步清理持久化列表', async () => {
    const existingPath = path.join(testRoot, 'existing.glx')
    const missingPath = path.join(testRoot, 'missing.glx')
    await writeProjectFile(existingPath, 'existing')
    await writeProjectFile(missingPath, 'missing')
    await recordRecentProject(existingPath)
    await recordRecentProject(missingPath)
    await fs.unlink(missingPath)

    expect(await listRecentProjects()).toEqual([
      expect.objectContaining({ path: existingPath, name: 'existing.glx' }),
    ])

    const persisted = JSON.parse(
      await fs.readFile(
        path.join(testRoot, 'project-data', 'recent-projects.json'),
        'utf8',
      ),
    ) as { projects: Array<{ path: string }> }
    expect(persisted.projects.map((entry) => entry.path)).toEqual([existingPath])
  })

  it('外部覆盖已打开工程时保留磁盘版本，并可通过另存为保存内存稿', async () => {
    const filename = path.join(testRoot, 'original.glx'), copy = path.join(testRoot, 'draft.glx')
    await writeProjectFile(filename, '原稿')
    const host = new DocumentHostService(path.join(testRoot, 'journal'))
    const { documentId, revision } = await host.open(filename)
    const session = host.registry.get(documentId)
    const project = createGlxProjectSession(session, { actor: 'human' })
    const draft = project.snapshot()
    draft.manifest.title = '本地修改'
    await project.commit(draft, revision)
    await writeProjectFile(filename, '外部修改')
    await expect(host.saveToPath(documentId)).rejects.toThrow()
    expect(session.read().dirty).toBe(true)
    expect(modelToProjectData(await readGlxModel(filename)).manifest.title).toBe('外部修改')
    await host.saveToPath(documentId, copy)
    expect(modelToProjectData(await readGlxModel(copy)).manifest.title).toBe('本地修改')
    expect(session.read().dirty).toBe(false)
  })
})
