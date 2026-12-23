import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WorkspaceFilesDesktopService } from '../../src/main/workbench/workspaceFilesDesktopService'
import { LessonDirectoryTree } from '../../src/renderer/lessonWorkspace/view/LessonDirectoryTree'
import { LessonWorkspaceShell, type LessonWorkspaceShellHandle } from '../../src/renderer/lessonWorkspace/LessonWorkspaceShell'
import type { RecoverableDocumentFilePort } from '../../src/renderer/documentFiles/documentFileSession'
import type { LessonDesktopRequest } from '../../src/shared/lessonDesktopContract'
import type { RegisteredWorkspaceRoot, WorkspaceListItem } from '../../src/shared/workbench/workspaceFiles'
import { createMarkdownTestHost } from '../helpers/markdownDocumentHost'
import { pptxImportFixture } from '../fixtures/pptxImport'
import { importGlxOriginal, insertGlxOriginal } from '../../src/main/workbench/glx/GlxInsert'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import type { GlxDesktopRequest, GlxImportSource } from '../../src/shared/workbench/glxDesktop'
import { strFromU8, unzipSync } from 'fflate'

beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }) })
const roots: string[] = []
const services: WorkspaceFilesDesktopService[] = []
afterEach(async () => {
  cleanup(); localStorage.clear(); vi.unstubAllGlobals()
  for (const service of services.splice(0)) service.dispose()
  for (const root of roots.splice(0)) {
    if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep) || !path.basename(root).startsWith('g20-m21-pptx-'))
      throw new Error('Invalid temp root')
    await fs.rm(root, { recursive: true, force: true })
  }
})

async function workspace() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-m21-pptx-'))
  roots.push(directory)
  const { host, documents } = createMarkdownTestHost(path.join(directory, 'journal'))
  const service = new WorkspaceFilesDesktopService(host.files)
  services.push(service)
  const root = await service.authorizeRoot(directory)
  return { directory, service, root, host, documents }
}

async function contentImports({ prepared, cancelPick }: { prepared?: Promise<void>; cancelPick?: boolean } = {}) {
  // The live main-process journal and structuredClone use Node's byte view.
  vi.stubGlobal('Uint8Array', Object.getPrototypeOf(Buffer.prototype).constructor)
  const { directory, host, documents } = await workspace()
  const pathToDeck = path.join(directory, '第一课.pptx')
  const bytes = pptxImportFixture({ unsupported: true })
  await fs.writeFile(pathToDeck, bytes)
  const close = vi.spyOn(documents, 'close')
  const importDeck = vi.fn((source: GlxImportSource) =>
    importGlxOriginal(host, source, async name => name))
  const glx = vi.fn(async (request: GlxDesktopRequest) => {
    if (request.type === 'pick-original') return cancelPick ? null : pathToDeck
    if (request.type === 'preview') return 'about:blank'
    if (request.type === 'protection') return false
    if (request.type !== 'import') throw new Error('Unexpected GLX operation')
    const snapshot = await importDeck(request.source)
    await prepared
    return snapshot
  })
  vi.stubGlobal('desktopAPI', { glx, documents })
  const operation = vi.fn(async (request: LessonDesktopRequest) => {
    switch (request.operation) {
      case 'recent-workspaces': return { recent: [] }
      case 'list-lessons': return { lessons: [] }
      case 'list-projects': return { projects: [] }
      case 'choose-workspace': return { directory: '/workspace/later' }
      case 'list-directory': return { entries: [] }
      default: throw new Error(`Unexpected ${request.operation}`)
    }
  })
  const port: RecoverableDocumentFilePort = { documents, openDocument: vi.fn(), watchDocument: () => () => {}, saveDocument: vi.fn() }
  render(<LessonWorkspaceShell lessonOperation={operation} documentPort={port} />)
  const home = within(screen.getByRole('region', { name: '没有打开的文件' }))
  fireEvent.click(home.getByRole('button', { name: '用已有文件新建果铃工程' }))
  if (cancelPick) await waitFor(() => expect(home.getByRole('button', { name: '用已有文件新建果铃工程' })).toBeEnabled())
  else {
    await waitFor(() => expect(glx).toHaveBeenCalledWith({ type: 'import', source: { path: pathToDeck } }))
    await act(async () => { await importDeck.mock.results[0].value })
  }
  return { glx, documents, close, bytes }
}

it('keeps creation in folder/MD/TXT/course order and removes the explorer-only PPT writer', async () => {
  const { directory, service } = await workspace()
  const bytes = pptxImportFixture()
  await fs.writeFile(path.join(directory, '第一课.pptx'), bytes)
  const onFile = vi.fn()
  render(<LessonDirectoryTree directory={directory} files={service.operate} operation={async () => ({})} onFile={onFile} onDirectory={vi.fn()} />)
  const file = await screen.findByRole('button', { name: '第一课.pptx' })
  const create = document.querySelector('.workspace-files-create-options') as HTMLElement
  expect(within(create).getAllByRole('menuitem').map(button => button.getAttribute('aria-label')))
    .toEqual(['新建文件夹', '新建 MD 文档', '新建 TXT 文档', '新建 果铃工程'])
  fireEvent.contextMenu(file)
  const menu = screen.getByRole('menu', { name: '文件菜单' })
  expect(within(menu).queryByRole('menuitem', { name: /导入为.*果铃工程/ })).toBeNull()
  expect(within(menu).queryByRole('menuitem', { name: /从 PPT 新建/ })).toBeNull()
  expect(onFile).not.toHaveBeenCalled()
  expect((await fs.readdir(directory)).filter(name => name.endsWith('.glx'))).toEqual([])
  expect(new Uint8Array(await fs.readFile(path.join(directory, '第一课.pptx')))).toEqual(bytes)
})

it('imports a complete PPTX into a real GLX v2 tab without converting its contents', async () => {
  const fixture = await contentImports()
  expect(await screen.findByRole('tab', { name: /\.glx/ })).toHaveAttribute('aria-selected', 'true')
  const [project] = await fixture.documents.list()
  const snapshot = await fixture.documents.read(project.documentId)
  expect(snapshot.model.resources.glx).toBeDefined()
  const original = snapshot.model.resources.assets['files/第一课.pptx']
  expect(Buffer.from(original)).toEqual(Buffer.from(fixture.bytes))
  const packageFiles = unzipSync(original)
  const xml = (name: string) => new DOMParser().parseFromString(strFromU8(packageFiles[name]), 'application/xml')
  const deck = xml('ppt/presentation.xml'), page = xml('ppt/slides/slide1.xml')
  expect(deck.getElementsByTagNameNS('*', 'sldId')).toHaveLength(1)
  const size = deck.getElementsByTagNameNS('*', 'sldSz')[0]
  expect([size.getAttribute('cx'), size.getAttribute('cy')]).toEqual(['12192000', '6858000'])
  const shapes = Array.from(page.getElementsByTagNameNS('*', 'sp'))
  expect(shapes.map(shape => shape.getElementsByTagNameNS('*', 'cNvPr')[0].getAttribute('name'))).toEqual(['课题', '基础图形'])
  expect(shapes[0].textContent).toContain('知识 😀')
  expect(shapes[1].getElementsByTagNameNS('*', 'prstGeom')[0].getAttribute('prst')).toBe('ellipse')
  expect(page.getElementsByTagNameNS('*', 'graphicFrame')).toHaveLength(1)
  expect(screen.queryByRole('alertdialog')).toBeNull()
})

it('places the unsaved Markdown draft from the tree and locates an existing GLX block without replacing that draft', async () => {
  vi.stubGlobal('Uint8Array', Object.getPrototypeOf(Buffer.prototype).constructor)
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  const { directory, service, host, documents } = await workspace()
  try {
    const filename = path.join(directory, '讲解.md')
    const deck = path.join(directory, '第一课.pptx')
    const project = path.join(directory, '示范.glx')
    await fs.writeFile(filename, '原稿')
    await fs.writeFile(deck, pptxImportFixture({ unsupported: true }))
    const initial = await importGlxOriginal(host, { path: deck }, path => service.assertAuthorizedPath(path))
    await host.saveGlx(initial.documentId, project)
    const session = host.registry.get(initial.documentId)
    const first = modelToProjectData(session.read().model).canvas.blocks[0]
    const glx = vi.fn(async (request: GlxDesktopRequest) => {
      if (request.type === 'preview') return 'about:blank'
      if (request.type === 'protection') return false
      if (request.type === 'insert' && request.source)
        return insertGlxOriginal(host, session, request.source, request, async () => { throw new Error('Unexpected disk fallback') })
      throw new Error('Unexpected GLX command ' + request.type)
    })
    vi.stubGlobal('desktopAPI', { glx, documents })
    const port: RecoverableDocumentFilePort = { documents, openDocument: vi.fn(), watchDocument: () => () => {}, saveDocument: vi.fn() }
    const handle = createRef<LessonWorkspaceShellHandle>()
    const ui = render(<LessonWorkspaceShell ref={handle} documentPort={port} workspaceFiles={service.operate}
      lessonOperation={async request => request.operation === 'choose-workspace' ? { directory } : { lessons: [], projects: [] }} />)
    fireEvent.click(screen.getByLabelText('切换工作空间'))
    fireEvent.click(screen.getByRole('button', { name: '选择其他工作空间文件夹…' }))
    const row = await screen.findByRole('button', { name: '讲解.md' })
    fireEvent.doubleClick(row)
    await screen.findByText('原稿')
    const source = (await documents.list()).find(item => item.model.kind === 'markdown')!
    await act(async () => {
      await documents.dispatch({ documentId: source.documentId, epoch: source.epoch, baseRevision: source.revision,
        actor: 'human', operationId: 'edit', mutation: { type: 'command', command: { type: 'markdown.replace', source: '未存讲解' } } })
      await handle.current!.focusDocument(initial.documentId)
    })
    await screen.findByRole('button', { name: '插入原件' })
    fireEvent.contextMenu(row)
    fireEvent.click(screen.getByRole('menuitem', { name: '放入当前 GLX' }))
    await waitFor(() => expect(modelToProjectData(session.read().model).canvas.blocks).toHaveLength(2))
    const after = modelToProjectData(session.read().model)
    const added = after.canvas.blocks.find(block => block.id !== first.id)!
    expect(after.files[added.path]).toBe('未存讲解')
    expect(glx).toHaveBeenCalledWith(expect.objectContaining({ type: 'insert', documentId: initial.documentId,
      source: { documentId: source.documentId, epoch: source.epoch }, pageId: first.pageId }))
    const selected = (id: string) => document.querySelector('[data-block-id="' + id + '"]')?.getAttribute('data-selected')
    await waitFor(() => expect(selected(added.id)).toBe('true'))
    const explorer = within(screen.getByRole('navigation', { name: '工作空间导航' }))
    fireEvent.contextMenu(explorer.getByRole('button', { name: '示范.glx' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '文件关联' }))
    const details = await screen.findByText(/第一课\.pptx/, { selector: '.workspace-links__internal summary' })
    fireEvent.click(details)
    fireEvent.click(await screen.findByRole('button', { name: /定位 第一课\.pptx/ }))
    await waitFor(() => expect(selected(first.id)).toBe('true'))
    expect(selected(added.id)).toBe('false')
    expect(await documents.read(source.documentId)).toMatchObject({ dirty: true, model: { source: '未存讲解' } })
    expect(await fs.readFile(filename, 'utf8')).toBe('原稿')
    ui.unmount()
  } finally {
    cleanup()
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
    await closeTestDocuments(host)
  }
})

it('leaves the workbench and document registry unchanged when the picker is cancelled', async () => {
  const fixture = await contentImports({ cancelPick: true })
  expect(fixture.glx).toHaveBeenCalledExactlyOnceWith({ type: 'pick-original' })
  expect(await fixture.documents.list()).toEqual([])
  expect(screen.getByRole('region', { name: '没有打开的文件' })).toBeInTheDocument()
})

it('cancels a pending original import and drops its late result after later workspace navigation', async () => {
  let release!: () => void
  const fixture = await contentImports({ prepared: new Promise<void>(resolve => { release = resolve }) })
  fireEvent.click(screen.getByRole('button', { name: '取消导入' }))
  expect(screen.queryByText('正在导入原件…')).toBeNull()
  fireEvent.click(screen.getByLabelText('切换工作空间'))
  fireEvent.click(screen.getByRole('button', { name: '选择其他工作空间文件夹…' }))
  await waitFor(() => expect(screen.getByLabelText('切换工作空间')).toHaveAttribute('title', '/workspace/later'))
  const resources = within(screen.getByRole('navigation', { name: '工作空间导航' })).getByRole('button', { name: '收起资源管理器' })
  fireEvent.click(resources)
  expect(resources).toHaveAttribute('aria-expanded', 'false')
  await act(async () => release())
  await waitFor(() => expect(fixture.close).toHaveBeenCalledWith(expect.any(String), true))
  expect(screen.getByLabelText('切换工作空间')).toHaveAttribute('title', '/workspace/later')
  expect(resources).toHaveAttribute('aria-expanded', 'false')
  expect(screen.getByRole('region', { name: '没有打开的文件' })).toBeInTheDocument()
  expect(document.querySelector('.lesson-workspace-error')).toBeNull()
})

it('main still writes only a valid native course archive and reads actual PPTX bytes', async () => {
  const { directory, service, root } = await workspace()
  const deck = pptxImportFixture()
  await fs.writeFile(path.join(directory, 'deck.pptx'), deck)
  await fs.writeFile(path.join(directory, 'notes.txt'), 'x')
  const listed = await service.operate({ type: 'list', workspaceId: root.workspaceId, directoryEntryId: root.rootEntryId })
  const entry = (name: string) => listed.entries.find((item): item is Extract<WorkspaceListItem, { status: 'accessible' }> => item.status === 'accessible' && item.name === name)!
  const scope = (value: RegisteredWorkspaceRoot) => ({ workspaceId: value.workspaceId })
  await expect(service.operate({ type: 'create-course', operationId: 'not-a-course', ...scope(root), targetDirectoryId: root.rootEntryId,
    name: 'bad.glx', archive: new Uint8Array([1, 2, 3]) })).rejects.toThrow('请选择可直接打开的 GLX v2 工程，原文件未修改。')
  await expect(fs.stat(path.join(directory, 'bad.glx'))).rejects.toThrow()
  await expect(service.operate({ type: 'read-pptx', ...scope(root), entryId: entry('notes.txt').entryId })).rejects.toThrow('只能把 .pptx 文件导入为 果铃工程')
  const read = await service.operate({ type: 'read-pptx', ...scope(root), entryId: entry('deck.pptx').entryId })
  expect(read.name).toBe('deck.pptx')
  expect(read.bytes).toEqual(deck)
})
