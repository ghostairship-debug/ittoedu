// @vitest-environment node
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import type { BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { saveIndependentCourseCopy } from '../../src/main/workbench/independentCourseCopy'
import { createGlxProjectSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { executeGlxSourceTool } from '../../src/main/workbench/glx/GlxSourceTools'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

const selected = vi.hoisted(() => ({ path: '', profile: '' }))
vi.mock('electron', () => ({ app: { getPath: () => selected.profile },
  dialog: { showSaveDialog: async () => ({ canceled: false, filePath: selected.path }) } }))

it('preserves the editable program, checks its current source version and keeps authoring versions out of readers', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-program-'))
  selected.profile = path.join(root, 'profile')
  selected.path = path.join(root, '独立.glx')
  const host = new DocumentHostService(path.join(root, 'journal'))
  try {
    const html = '<h1 id="title">原题</h1><img src="地图.svg"><script type="module" src="vote.js"></script>'
    const image = '<svg width="8" height="8" xmlns="http://www.w3.org/2000/svg"/>'
    const program = (n: number) => 'export const finish=' + n
    const { documentId, epoch } = await host.createGlx(createGlxModel({ title: '课堂', files: {
      'index.html': Buffer.from(html), '地图.svg': Buffer.from(image), 'vote.js': Buffer.from(program(3)),
    } }))
    const owner = createGlxProjectSession(host.registry.get(documentId), { actor: 'human' })
    const version = async (session: typeof owner) => {
      const result = await executeGlxSourceTool(session, { name: 'file.read', input: { source: 'project', path: 'vote.js' } })
      if (result.kind !== 'read') throw new Error('读取脚本失败')
      return (result.data as { version: string }).version
    }
    const replace = (session: typeof owner, n: number, expectedVersion?: string) =>
      executeGlxSourceTool(session, { name: 'file.write', input: { source: 'project', path: 'vote.js',
        mode: 'replace', content: program(n), expectedVersion } })
    const accepted = await version(owner)
    await expect(replace(owner, 4)).resolves.toMatchObject({ code: 'version-required' })
    await expect(replace(owner, 4, accepted)).resolves.toMatchObject({ data: { status: 'applied' } })
    await expect(replace(owner, 5, accepted)).resolves.toMatchObject({ code: 'version-conflict' })

    const current = await version(owner)
    await saveIndependentCourseCopy({} as BrowserWindow, host, documentId, epoch)
    const copy = createGlxProjectSession(host.registry.get((await host.open(selected.path)).documentId), { actor: 'human' })
    expect(copy.snapshot().files).toMatchObject({ 'index.html': html, 'vote.js': program(4) })
    expect(Buffer.from(copy.snapshot().files['地图.svg']).toString()).toEqual(image)
    await expect(replace(copy, 5, current)).resolves.toMatchObject({ code: 'version-conflict' })
    const branch = await version(copy)
    await expect(replace(copy, 5, branch)).resolves.toMatchObject({ data: { status: 'applied' } })
    expect(copy.snapshot().files['vote.js']).toEqual(program(5))
    expect(owner.snapshot().files['vote.js']).toEqual(program(4))
    const reader = await compileDelivery(copy.snapshot())
    expect(reader.html).not.toMatch(/programOriginal|program_file_|"adopted"|programLink/)
    for (const value of [accepted, current, branch]) expect(reader.html).not.toContain(value)
  } finally {
    await closeTestDocuments(host)
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
})
