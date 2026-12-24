// @vitest-environment node
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { sharedPageImport } from '../../src/core/v2/sharedPageImport'
import { buildToc } from '../../src/core/v2/guolingProject'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { operateGlxExternal } from '../../src/main/workbench/glx/GlxExternal'
import { importGlxMedia } from '../../src/main/workbench/glx/GlxInsert'
import { readTransferSource } from '../../src/main/workbench/glx/GlxTransfer'
import { desktopGlxMedia } from '../../src/main/workbench/media/GlxMediaRangeProtocol'
import * as workspaceFiles from '../../src/main/workbench/workspaceFilesDesktopService'
import { GlxPageRail } from '../../src/renderer/glx/GlxPageRail'
import { GlxTransferDialog } from '../../src/renderer/glx/GlxTransferDialog'
import { slotKey, templateDraft, templateParts } from '../../src/renderer/glx/glxTemplateDraft'
import type { RailEdit } from '../../src/renderer/glx/glxPageOperations'
import { testDocumentHosts } from '../helpers/closeTestDocuments'
import { glxOfficeSession } from '../helpers/glxOfficeSession'

vi.mock('electron', () => ({ app: {}, dialog: {} }))

async function setup(model: Awaited<ReturnType<typeof readGlxModel>>) {
  const dir = await mkdtemp(path.join(tmpdir(), 'glx-template-'))
  const hosts = testDocumentHosts()
  const host = hosts.track(new DocumentHostService(path.join(dir, 'draft')))
  onTestFinished(async () => {
    await hosts.close()
    if (path.dirname(dir) !== path.resolve(tmpdir())) throw new Error('Unexpected test path')
    await rm(dir, { recursive: true, force: true })
  })
  const project = modelToProjectData(model)
  const { documentId, epoch, revision: baseRevision } = await host.createGlx(model)
  const edit: RailEdit = async (operations, changes) => {
    const scope = { documentId, epoch, baseRevision, operations }
    await operateGlx(host, {} as Electron.BrowserWindow, changes?.length
      ? { type: 'sources', ...scope, changes } : { type: 'project', ...scope })
  }
  async function saveAndUndo() {
    const snapshot = await host.internalAPI.read(documentId)
    expect(snapshot.undoDepth).toBe(1)
    const file = path.join(dir, '副本.glx')
    await host.saveGlx(documentId, file)
    const cold = hosts.track(new DocumentHostService(path.join(dir, 'cold')))
    const reopened = modelToProjectData((await cold.open(file)).model)
    await host.internalAPI.dispatch({ documentId, epoch, actor: 'human', baseRevision: snapshot.revision,
      operationId: crypto.randomUUID(), mutation: { type: 'undo' } })
    expect(modelToProjectData((await host.internalAPI.read(documentId)).model).deck.pages).toEqual(project.deck.pages)
    return reopened
  }
  return { project, edit, saveAndUndo }
}

it('参考共享网页中的一页生成副本时只复制当前页，模板不列出整份网页的文字', async () => {
  const source = '<main><section class="slide" id="sea"><h2>海</h2></section>' +
    '<section class="slide" id="sky"><h2>天</h2></section></main>'
  const model = createGlxModel({ title: '观察' })
  const base = modelToProjectData(model)
  const first = base.deck.pages[0]
  base.files[first.path] = source
  base.deck.pages = sharedPageImport(first, source)!
  base.deck.toc = buildToc(base.deck.pages)
  const { project, edit, saveAndUndo } = await setup(projectDataToGlxModel(base, model))
  const selected = project.deck.pages[1]
  const parts = templateParts(project, selected, '参考本页')
  expect(parts).toEqual([])
  const draft = templateDraft(project, selected, '参考本页', parts, {}, '观察云层')
  await edit(draft.operations, draft.changes)
  const saved = await saveAndUndo()
  expect(saved.deck.pages.map(page => page.path)).toEqual([first.path, first.path, first.path])
  expect(saved.deck.pages[2]).toMatchObject({title:'观察云层', view: { index: 2 }})
  expect(String(saved.files[first.path]).match(/<section\b/g)).toHaveLength(3)
})

async function uiTools() {
  const { window } = new JSDOM('<!DOCTYPE html>')
  for (const key of ['window', 'document', 'HTMLElement', 'XMLSerializer'] as const) vi.stubGlobal(key, window[key])
  const tools = await import('@testing-library/react/pure')
  onTestFinished(() => { tools.cleanup(); window.close(); vi.unstubAllGlobals() })
  return tools
}

it('套用纸桥实验室参考页，改写一个标题后生成独立网页并直达副本，保留原图与交互', async () => {
  const { project, edit, saveAndUndo } = await setup(await readGlxModel('creative-reference/samples/纸桥实验室.glx'))
  const { render, fireEvent, waitFor } = await uiTools()
  const onPage = vi.fn(), onError = vi.fn()
  const page = project.deck.pages[0]
  const ui = render(<GlxPageRail project={project} pageId={page.id} onEdit={edit}
    onPage={onPage} onAdd={async () => {}} onError={onError} />)
  fireEvent.click(ui.getByLabelText('页面选项 · ' + page.title))
  fireEvent.click(ui.getByText('套用模板'))
  const title = '试一试 <纸> & 桥'
  fireEvent.change(ui.getByLabelText('新页名称'), { target: { value: '实验二' } })
  fireEvent.change(ui.getByDisplayValue('同一张纸，怎么搭桥更能承重？'), { target: { value: title } })
  const preview = ui.getByLabelText('静态预览').querySelector('img')!
  expect(decodeURIComponent(preview.src)).toContain('试一试 &lt;纸&gt; &amp; 桥')
  fireEvent.click(ui.getByText('生成新页'))
  await waitFor(() => { expect(onError).not.toHaveBeenCalled(); expect(onPage).toHaveBeenCalledOnce() })
  const reopened = await saveAndUndo()
  const copy = reopened.deck.pages[1]
  expect(copy).toMatchObject({ id: onPage.mock.calls[0][0], title: '实验二' })
  expect(copy.path).not.toBe(page.path)
  expect(reopened.files[page.path]).toBe(project.files[page.path])
  expect(reopened.files[copy.path]).toContain('试一试 &lt;纸&gt; &amp; 桥')
  expect(reopened.files[copy.path]).toContain('src="lab.js"')
  const images = (id: string) => reopened.canvas.blocks.filter(b => b.pageId === id).map(b => b.path)
  expect(images(copy.id)).toEqual(images(page.id))
})

it('从未打开的纸桥工程选页复用，刷新时审阅最新未存稿，来源和目标相互独立', async () => {
  const h = await glxOfficeSession({ 'index.html': '<h1>今天做实验</h1>' })
  const filename = path.join(h.root, '纸桥实验室.glx')
  await copyFile('creative-reference/samples/纸桥实验室.glx', filename)
  const files = new workspaceFiles.WorkspaceFilesDesktopService(h.host.files)
  const grant = vi.spyOn(workspaceFiles, 'assertAuthorizedWorkspacePath').mockImplementation(file => files.assertAuthorizedPath(file))
  onTestFinished(() => { grant.mockRestore() })
  const scope = { documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision }
  const glx = (command: unknown) => operateGlx(h.host, {} as Electron.BrowserWindow, command)
  await expect(glx({ type: 'transfer-source', ...scope, path: filename })).rejects.toThrow()
  const { render, fireEvent, waitFor } = await uiTools()
  Reflect.set(window, 'desktopAPI', { glx, pickWorkspaceFile: () => files.authorizeSelectedFile(filename) })
  const ui = render(<GlxTransferDialog api={h.host.internalAPI} project={h.snapshot()} scope={scope} pageId="start"
    onClose={() => {}} onApply={async request => { await glx({ ...scope, type: 'transfer', request }) }} />)
  await waitFor(() => expect(ui.getByText('选择 GLX')).toBeEnabled())
  fireEvent.click(ui.getByText('选择 GLX'))
  const search = await ui.findByLabelText('搜索可复用内容')
  fireEvent.change(search, { target: { value: '说发现' } })
  fireEvent.click(ui.getByText('全选结果'))
  fireEvent.change(search, { target: { value: '' } })
  fireEvent.click(ui.getByText('全选'))
  fireEvent.click(ui.getByText('插入页面副本'))
  await waitFor(() => expect(h.snapshot().deck.pages).toHaveLength(4))
  expect(h.host.registry.listIdentities()).toHaveLength(1)
  const [, result, guess, record] = h.snapshot().deck.pages
  expect([result.title, guess.title, record.title]).toEqual(['说发现', '先猜猜', '看记录'])
  const original = await h.host.open(filename)
  await glx({ type: 'source', documentId: original.documentId, epoch: original.epoch,
    baseRevision: original.revision, path: 'guess.html',
    source: (modelToProjectData(original.model).files['guess.html'] as string).replace('同一张纸', '刚刚改过的纸') })
  const inspect = await operateGlxExternal(null!, h.host, h.owner, h.owner.read(), { action: 'inspect' })
  const sessionId = inspect.sessions.find(s => s.material)!.sessionId
  const incoming = await operateGlxExternal(null!, h.host, h.owner, h.owner.read(), { action: 'refresh', sessionId })
  expect(incoming.review?.items.map(item => item.path)).toContain(guess.path)
  expect(h.snapshot().files[guess.path]).toContain('同一张纸')
  await operateGlxExternal(null!, h.host, h.owner, h.owner.read(), { action: 'apply', reviewId: incoming.review!.reviewId, decisions: [] })
  expect(h.snapshot().files[guess.path]).toContain('刚刚改过的纸')
})

it('两次使用同一网页，分别替换同文，不改原件、全局层、动态读数或可执行代码', async () => {
  const model = createGlxModel({ title: '测量' })
  const data = modelToProjectData(model)
  const owner = data.deck.pages[0].id
  data.files['label.html'] = '<p>值<b>值</b></p><span id="live">0</span><script>document.getElementById("live").textContent = String(Date.now())</script>'
  for (const id of ['a', 'b', 'global']) data.canvas.blocks.push({
    id, pageId: owner, path: 'label.html', shared: true, frame: { x: 0, y: 0, w: 60, h: 30, z: 1 },
    ...(id === 'global' && { global: { mode: 'all' as const, layer: 'front' as const } }),
  })
  data.canvas.states.push({ id: 'reveal', pageId: owner, name: '揭晓', initial: true, visibleBlockIds: ['b'] })
  data.deck.pages[0].thumbnail = { kind: 'state', id: 'reveal' }
  const { project, edit, saveAndUndo } = await setup(projectDataToGlxModel(data, model))
  const page = project.deck.pages[0]
  const parts = templateParts(project, page, '参考本页').filter(p => p.blockId)
  expect(parts.map(p => p.slots.map(s => s.value))).toEqual([['值', '值'], ['值', '值']])
  const result = templateDraft(project, page, '参考本页', parts, {
    [slotKey(parts[0], parts[0].slots[1])]: '左',
    [slotKey(parts[1], parts[1].slots[0])]: '右',
  }, '独立副本')
  await edit(result.operations, result.changes)
  const reopened = await saveAndUndo()
  expect(reopened.files['label.html']).toBe(data.files['label.html'])
  const copies = reopened.canvas.blocks.filter(b => b.pageId === result.pageId)
  const state = reopened.canvas.states.find(s => s.pageId === result.pageId)!
  expect(state).toMatchObject({ name: '揭晓', visibleBlockIds: [copies[1].id], sourceIds: ['reveal'] })
  expect(reopened.deck.pages[1].thumbnail).toEqual({ kind: 'state', id: state.id })
  expect(copies.map(b => b.shared)).toEqual([false, false])
  expect(copies.map(b => reopened.files[b.path])).toEqual([
    expect.stringContaining('<p>值<b>左</b></p>'), expect.stringContaining('<p>右<b>值</b></p>'),
  ])
  expect(reopened.files[copies[1].path]).toContain('String(Date.now())')
})

it('取材文件变化时重新预览，再流式带入选中的媒体，来源关闭后仍可读取', async () => {
  const h = await glxOfficeSession({ 'index.html': '<p>课堂</p>' })
  const source = await glxOfficeSession({ 'video.html': '<p>录像</p>' })
  const filename = path.join(source.root, '素材.glx')
  const files = new workspaceFiles.WorkspaceFilesDesktopService(h.host.files)
  const grant = vi.spyOn(workspaceFiles, 'assertAuthorizedWorkspacePath').mockImplementation(file => files.assertAuthorizedPath(file))
  onTestFinished(() => { grant.mockRestore() })
  await source.host.saveGlx(source.documentId, filename)
  const chosen = await files.authorizeSelectedFile(filename)
  const select = async () => {
    const { documentId, epoch, revision } = await readTransferSource(h.host, chosen)
    return { type: 'transfer', documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision,
      request: { pageId: 'start', sourceFile: chosen, pages: ['start'],
        source: { documentId, epoch, baseRevision: revision, pageId: 'start', blockIds: [] } } }
  }
  const old = await select()
  const video = path.join(source.root, 'motion.webm')
  await copyFile('tests/fixtures/r18CommonTasks/materials/motion.webm', video)
  await importGlxMedia(source.owner, video, { epoch: source.epoch,
    baseRevision: source.session.revision, pageId: 'start' })
  await source.host.saveGlx(source.documentId, filename)
  await source.host.operate({ type: 'close', documentId: source.documentId })
  await expect(operateGlx(h.host, null!, old)).rejects.toThrow('来源工程已变化')
  await operateGlx(h.host, null!, await select())
  const block = h.snapshot().canvas.blocks[0]
  const response = await desktopGlxMedia.handle(new Request(desktopGlxMedia.previewUrl(h.owner, block.path),
    { headers: { Range: 'bytes=20-99' } }))
  expect(response.status).toBe(206)
  expect(response.headers.get('Content-Type')).toBe('video/webm')
  expect((await response.arrayBuffer()).byteLength).toBe(80)
})

it('模板写入普通 HTML，例题与揭示用可离线操作的原生折叠区', async () => {
  const { project, edit, saveAndUndo } = await setup(createGlxModel({ title: '课堂' }))
  const page = project.deck.pages[0]
  for (const layout of ['封面', '概念', '例题', '揭示'] as const) {
    const parts = templateParts(project, page, layout)
    const heading = parts[0].slots.find(slot => slot.label === '标题')!
    const draft = templateDraft(project, page, layout, parts, { [slotKey(parts[0], heading)]: '关于桥梁' }, layout)
    expect(draft.changes[0].after).toContain('<h1>关于桥梁</h1>')
    if (layout === '例题' || layout === '揭示') expect(draft.changes[0].after).toContain('<details><summary>')
    if (layout !== '揭示') continue
    await edit(draft.operations, draft.changes)
    const reopened = await saveAndUndo()
    const { window } = new JSDOM(reopened.files[reopened.deck.pages[1].path] as string)
    try {
      const details = window.document.querySelector('details')!
      expect(details.open).toBe(false)
      details.querySelector('summary')!.click()
      expect(details.open).toBe(true)
    } finally { window.close() }
  }
})
