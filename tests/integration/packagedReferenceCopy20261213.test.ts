// @vitest-environment node
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { workbenchReferenceLibrary } from '../../src/main/workbench/referenceLibrary'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'

it('copies a GLX next to its original under the preflight name without staging a folder or overwriting', async () => {
  const output = await fs.mkdtemp(path.join(process.env.GUOLING_TEST_WORKSPACE_PARENT ?? tmpdir(), 'guoling-flagship-'))
  const host = new DocumentHostService(path.join(output, 'journal'))
  try {
    const workspaceRoot = path.join(output, 'workspace')
    await fs.mkdir(workspaceRoot)
    const source = path.join(workspaceRoot, '母稿.glx'), target = path.join(workspaceRoot, '改编稿.glx')
    await fs.copyFile(path.resolve('creative-reference/samples/自然馆原稿.glx'), source)
    const files = host.agentFiles
    const context = { runId: 'copy-as', workspaceRoot, permission: 'workspace' as const }
    const request = { sources: ['母稿.glx'], destination: '.', name: '改编稿.glx' }
    expect(await files.preflightMutation(context, 'file.copy', request)).toEqual({ paths: [source, target], outside: false })
    expect((await files.execute(context, 'file.copy', request, 'copy')).data).toMatchObject({
      operation: { status: 'success', affectedPaths: [source, target], items: [{ sourcePath: source, targetPath: target }] },
    })
    const result = await files.execute(context, 'file.read', { path: target }, 'open')
    expect(result.opened).toMatchObject({ writable: true })
    expect(result.data).toMatchObject({ kind: 'glx-v2', path: target, project: { pages: [{ id: 'start' }] } })
    expect((await files.execute(context, 'file.copy', request, 'collision')).data).toMatchObject({
      operation: { status: 'failed', items: [{ targetPath: target, error: { code: 'same-name-conflict' } }] },
    })
    await expect(files.preflightMutation(context, 'file.copy', { ...request, name: '../越界.glx' })).rejects.toThrow('文件名无效')
    await expect(files.preflightMutation(context, 'file.copy', { ...request, sources: [source, target] })).rejects.toThrow('单个源')
    expect((await fs.readdir(workspaceRoot)).sort()).toEqual(['母稿.glx', '改编稿.glx'].sort())
  } finally {
    await closeTestDocuments(host)
    await fs.rm(output, { recursive: true, force: true, maxRetries: 3 })
  }
})

it('copies installed references into another workspace root and edits only the copy', async () => {
  const installation = await fs.mkdtemp(path.join(tmpdir(), 'guoling-flagship-'))
  // The installation and workspace can use different volumes on Windows.
  const output = await fs.mkdtemp(path.join(process.env.GUOLING_TEST_WORKSPACE_PARENT ?? tmpdir(), 'guoling-flagship-'))
  try {
    const resourcesPath = path.join(installation, 'resources'), workspaceRoot = path.join(output, 'workspace')
    const library = path.join(resourcesPath, 'reference-library'), folder = path.join(library, 'edition')
    const file = path.join(folder, 'lesson.docx'), copy = path.join(workspaceRoot, 'revision.docx')
    await fs.mkdir(folder, { recursive: true })
    await fs.mkdir(workspaceRoot)
    const original = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: 'Original' }] })
    await fs.writeFile(file, original.bytes)
    const location = workbenchReferenceLibrary({ isPackaged: true, resourcesPath, appPath: path.join(resourcesPath, 'app.asar') })
    const open = () => new DocumentHostService(path.join(output, 'journal'), {}, { readOnlyFileRoots: location.readOnlyRoots }).agentFiles
    const files = open(), context = { runId: 'installed-reference', workspaceRoot, permission: 'workspace' as const }
    const request = { sources: [file], destination: '.', sourceVersion: 'disk', name: 'revision.docx' }
    expect(await files.preflightMutation(context, 'file.copy', request)).toMatchObject({ paths: [file, copy], outside: true })
    await expect(files.execute({ ...context, permission: 'read-only' }, 'file.copy', request, 'read-only')).rejects.toThrow('只读')
    expect((await files.execute(context, 'file.copy', request, 'copy')).data).toMatchObject({
      operation: { status: 'success', items: [{ targetPath: copy }] },
    })
    expect((await files.executeOffice(context, 'office.inspect', { path: copy }, 'inspect')).data).toMatchObject({
      writable: true, inspection: { paragraphs: [{ text: 'Original' }] },
    })
    await files.executeOffice(context, 'office.edit', { path: copy,
      content: { format: 'docx', edits: [{ type: 'paragraph', index: 0, text: 'Edited' }] } }, 'edit')
    expect((await files.execute(context, 'file.copy', request, 'collision')).data).toMatchObject({
      operation: { status: 'failed', items: [{ error: { code: 'same-name-conflict' } }] },
    })
    const reopened = open()
    expect((await reopened.executeOffice(context, 'office.inspect', { path: copy }, 'reopen')).data).toMatchObject({
      writable: true, inspection: { paragraphs: [{ text: 'Edited' }] },
    })
    expect((await reopened.executeOffice(context, 'office.inspect', { path: file }, 'reference')).data).toMatchObject({
      writable: false, inspection: { paragraphs: [{ text: 'Original' }] },
    })
    expect((await files.execute(context, 'file.copy', { sources: [folder], destination: '.' }, 'folder')).data)
      .toMatchObject({ operation: { status: 'success', items: [{ targetPath: path.join(workspaceRoot, 'edition') }] } })
    if (path.parse(file).root !== path.parse(copy).root) {
      const other = path.join(installation, 'other.txt')
      await fs.writeFile(other, 'ordinary readable file')
      await expect(files.execute({ ...context, boundPaths: [other] }, 'file.copy', { sources: [other], destination: '.' }, 'ordinary'))
        .rejects.toThrow('跨磁盘')
    }
  } finally {
    for (const root of [installation, output]) await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
})
