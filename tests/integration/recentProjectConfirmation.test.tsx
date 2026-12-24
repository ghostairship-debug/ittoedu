// @vitest-environment node
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { listRecentProjects, rememberSavedProject } from '../../src/main/projectPersistence'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { saveIndependentCourseCopy } from '../../src/main/workbench/independentCourseCopy'
import { glxProjectGateway } from '../helpers/glxProjectGateway'

const selected = vi.hoisted(() => ({ path: '', profile: '' }))
vi.mock('electron', () => ({ app: { getPath: () => selected.profile },
  dialog: { showSaveDialog: async () => ({ canceled: false, filePath: selected.path }) } }))
const window = {} as Electron.BrowserWindow

it('打开和另存同名工程时按实际文件路径记录，移除记录不影响磁盘文件', async () => {
  const h = await glxProjectGateway()
  selected.profile = join(h.root, 'profile')
  const a = join(h.root, '甲', '课堂.glx'), b = join(h.root, '乙', '课堂.glx')
  await Promise.all(['甲', '乙'].map(name => mkdir(join(h.root, name))))
  const stop = h.host.subscribeSaves(rememberSavedProject)
  try {
    await h.host.saveGlx(h.documentId, a)
    await h.host.saveGlx(h.documentId, b)
    const recent = (forget?: string) => operateGlx(h.host, window, { type: 'recent-projects', forget })
    expect(await recent()).toMatchObject([{ path: b }, { path: a }])
    await operateGlx(h.host, window, { type: 'open', path: a })
    expect(await recent()).toMatchObject([{ path: a }, { path: b }])
    expect(await recent(b)).toMatchObject([{ path: a }])
    expect(await h.host.open(b)).toMatchObject({ documentId: h.documentId })
  } finally { stop() }
})

it('rejects an invalid archive before opening and reselects the same recent document with its unsaved history', async () => {
  const h = await glxProjectGateway()
  selected.profile = join(h.root, 'profile')
  const broken = join(h.root, '损坏.glx')
  await writeFile(broken, 'bad archive')
  await expect(operateGlx(h.host, window, { type: 'open', path: broken })).rejects.toThrow(/GLX|打开/)
  expect(h.host.registry.list()).toHaveLength(1)
  expect(await listRecentProjects()).toEqual([])

  selected.path = join(h.root, '作品.glx')
  await saveIndependentCourseCopy(window, h.host, h.documentId, h.epoch)
  const recent = await listRecentProjects()
  expect(recent.map(item => item.path)).toEqual([selected.path])
  const open = () => operateGlx(h.host, window, { type: 'open', path: recent[0].path })
  const snapshot = await open()
  if (!snapshot || typeof snapshot !== 'object' || !('documentId' in snapshot)) throw Error('未打开已保存的工程')
  const { documentId, epoch, revision } = snapshot
  expect(documentId).not.toBe(h.documentId)
  await operateGlx(h.host, window, { type: 'source', documentId, epoch, baseRevision: revision, path: 'index.html', source: '保留手改' })
  expect(await open()).toMatchObject({ documentId, epoch, dirty: true, undoDepth: 1 })
  const doc = h.host.registry.get(documentId)
  expect(modelToProjectData(doc.read().model).files['index.html']).toBe('保留手改')
  await doc.execute({ documentId, epoch, actor: 'human', baseRevision: doc.readIdentity().revision,
    operationId: 'undo', mutation: { type: 'undo' } })
  expect(modelToProjectData(doc.read().model).files['index.html']).toBe(h.snapshot().files['index.html'])
  expect(h.host.registry.list()).toHaveLength(2)
})

it('keeps both the editable original and a published copy when only recent registration fails', async () => {
  const h = await glxProjectGateway()
  await h.humanWrite('index.html', '保留当前稿')
  selected.profile = join(h.root, 'unavailable')
  await writeFile(selected.profile, 'cannot create userData here')
  selected.path = join(h.root, '可用副本.glx')
  const failure = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    expect(await saveIndependentCourseCopy(window, h.host, h.documentId, h.epoch)).toMatchObject({ path: selected.path })
    expect(failure).toHaveBeenCalledWith('更新最近工程列表失败', expect.any(Error))
  } finally { failure.mockRestore() }
  const copy = await h.host.open(selected.path)
  expect(modelToProjectData(copy.model).files['index.html']).toBe('保留当前稿')
  await h.humanWrite('index.html', '继续编辑')
  expect(h.owner.read()).toMatchObject({ dirty: true, undoDepth: 2 })
  expect(modelToProjectData((await h.host.open(selected.path)).model).files['index.html']).toBe('保留当前稿')

  selected.profile = join(h.root, 'profile')
  selected.path = join(h.root, '后续副本.glx')
  await saveIndependentCourseCopy(window, h.host, h.documentId, h.epoch)
  expect(await listRecentProjects()).toMatchObject([{ path: selected.path }])
})
