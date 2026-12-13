// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { readInlinePageDraftInput } from '../../src/main/workbench/projectFiles/componentPlatformFileInput'

it('keeps the pages and their editable text when the presentation names an absent asset folder', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'glx-page-materials-'))
  const host = new DocumentHostService(path.join(root, 'author'))
  const grant = { runId: randomUUID(), permission: 'workspace' as const, workspaceRoot: root }
  try {
    const image = path.join(root, '雾港.png')
    await sharp({ create: { width: 21, height: 13, channels: 3, background: '#275667' } }).png().toFile(image)
    const script = [
      '# 来电', '```html', '<p style="background-image:url(雾港.png)">夜班来电</p>', '```',
      '# 核稿', '```html', '<p>核对班次</p>', '```',
      '# 更正', '```html', '<img src="缺图.png"><p>保留更正</p>', '```',
    ].join('\n')
    await writeFile(path.join(root, '呈现.md'), script)
    await host.tools.beginRun({ runId: grant.runId, actor: 'agent', documents: [],
      fileAccess: { ...grant, boundPaths: { 'material:0': image } } })
    const created = await host.agentFiles.execute(grant, 'file.create', { kind: 'course-v10', name: '夜报.glx' }, randomUUID())
    const opened = await host.tools.completeOpenedDocument(grant.runId, created.opened!, { selection: 'select', includeCourseSurfaces: true })
    const result = await host.tools.execute(grant.runId, randomUUID(), { name: 'project.apply', input: {
      project: opened.target, path: 'pages', intent: 'surface.add', firstPage: opened.course!.surfaces[0]!.path,
      pagesFrom: '呈现.md', assetBase: '未建立的目录',
    } })
    expect(result).toMatchObject({ kind: 'read', data: { commit: 'committed',
      pageDiagnostics: expect.arrayContaining([
        expect.objectContaining({ code: 'missing-relative-resource', reference: '雾港.png', path: expect.stringContaining('来电'),
          message: expect.stringContaining('assetBase') }),
        expect.objectContaining({ reference: '缺图.png', repairable: true,
          path: expect.stringContaining('更正'), message: expect.stringContaining('未建立的目录') }),
      ]) } })
    await host.saveToPath(opened.documentId)
    await rm(image)
    const cold = await new DocumentHostService(path.join(root, 'reader')).open(path.join(root, '夜报.glx'))
    if (cold.model.kind !== 'course-v10') throw new Error('Expected a course')
    const { project, resources } = cold.model
    expect(project.rootIds).toHaveLength(3)
    for (const [index, text] of ['夜班来电', '核对班次', '保留更正'].entries()) {
      const children = project.instances[project.rootIds[index]!]!.childIds!
      expect(JSON.stringify(children.map(id => project.instances[id]!.data))).toContain(text)
    }
    expect(Object.keys(resources.assets)).toEqual([])
  } finally {
    await host.tools.stop(grant.runId)
    await host.settleSaveObservations()
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
})

it('does not substitute an open SVG or a lesson-store original.png for an unresolved image', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'glx-page-bindings-'))
  try {
    const svg = path.join(root, '雾港.svg'), original = path.join(root, 'materials', 'lesson-1', 'original.png')
    await mkdir(path.dirname(original), { recursive: true })
    await writeFile(svg, '<svg xmlns="http://www.w3.org/2000/svg" width="6" height="8"/>')
    await sharp({ create: { width: 5, height: 3, channels: 3, background: '#203242' } }).png().toFile(original)
    const read = (content: string, assetBase = '误写的目录') =>
      readInlinePageDraftInput({ content, assetBase, fileAccess: { permission: 'workspace', workspaceRoot: root,
        boundPaths: { doc: svg, 'material:0': svg, 'material:1': original } } })
    expect((await read('<p>只有正文</p>')).diagnostics).toEqual([])
    const html = '<img src="雾港.svg"><img src="original.png">'
    const draft = await read(html)
    expect(draft.siblingFiles?.size).toBe(0)
    for (const reference of ['雾港.svg', 'original.png']) expect(draft.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'missing-relative-resource', reference, repairable: true }))
    expect([...(await read(html, '.')).siblingFiles!.keys()]).toEqual(['雾港.svg'])
    await expect(read(html, '../越界目录')).rejects.toThrow(/授权工作空间外/)
  } finally { await rm(root, { recursive: true, force: true }) }
})
