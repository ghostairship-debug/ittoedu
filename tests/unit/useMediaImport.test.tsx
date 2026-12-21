// @vitest-environment node
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { exportGlxOriginal } from '../../src/main/workbench/glx/GlxDelivery'
import { encodeImageTransformPng } from '../../src/shared/imageTransform'
import { wavFixture } from '../helpers/glxMediaResources'
import { glxOfficeSession } from '../helpers/glxOfficeSession'

const picker = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ app: {}, dialog: { showOpenDialog: picker } }))
beforeEach(() => { picker.mockReset() })

async function harness() {
  const h = await glxOfficeSession({ 'index.html': '<p>原工程</p>' })
  const insert = (epoch = h.epoch) => operateGlx(h.host, {} as Electron.BrowserWindow, {
    type: 'insert', documentId: h.documentId, epoch, baseRevision: h.session.revision, pageId: 'start',
  })
  const chooseLater = async (filename: string) => {
    let release!: () => void
    picker.mockReturnValueOnce(new Promise(resolve => {
      release = () => resolve({ canceled: false, filePaths: [join(h.root, filename)] })
    }))
    const pending = insert()
    await vi.waitFor(() => expect(picker).toHaveBeenCalledOnce())
    return { pending, release }
  }
  return { ...h, insert, chooseLater }
}

it.each(['photo.png', 'movie.webm', 'voice.wav'])('inserts %s once through the picker and can immediately save and recover its original', async name => {
  const h = await harness()
  const bytes = name === 'voice.wav' ? wavFixture() : name === 'movie.webm'
    ? await readFile('tests/fixtures/r18CommonTasks/materials/motion.webm')
    : encodeImageTransformPng({ width: 20, height: 10, data: new Uint8Array(20 * 10 * 4) })
  const path = join(h.root, name)
  await writeFile(path, bytes)
  picker.mockResolvedValueOnce({ canceled: false, filePaths: [path] })
  await h.insert()
  expect(picker).toHaveBeenCalledOnce()
  const inserted = h.owner.read()
  expect(inserted.undoDepth).toBe(1)
  // Subsequent edits to the external file must not change the inserted original.
  await writeFile(path, 'changed after import')
  const project = await h.save()
  expect(project.canvas.blocks).toHaveLength(1)
  const [block] = project.canvas.blocks
  expect(block.pageId).toBe('start')
  expect(block.path.endsWith('/' + name)).toBe(true)
  const height = name === 'voice.wav' ? 54 : 360
  expect(block.frame).toMatchObject({ x: 320, y: (720 - height) / 2, w: 640, h: height })
  const recovered = join(h.root, 'recovered-' + name)
  await exportGlxOriginal(h.owner, h.owner.read(), block.path, recovered)
  expect(await readFile(recovered)).toEqual(Buffer.from(bytes))
})

it.each(['empty.wav', 'empty.webm'])('rejects %s without adding an attachment or history entry', async name => {
  const h = await harness()
  const before = h.owner.read()
  const path = join(h.root, name)
  await writeFile(path, '')
  picker.mockResolvedValueOnce({ canceled: false, filePaths: [path] })
  await expect(h.insert()).rejects.toThrow('非空普通文件')
  expect(h.owner.read()).toEqual(before)
})

it('cancels a picker or rejects an expired target without touching the project or entering history', async () => {
  const h = await harness()
  const before = h.owner.read()
  picker.mockResolvedValueOnce({ canceled: true, filePaths: [] })
  await expect(h.insert()).resolves.toBeNull()
  await expect(h.insert('previous-epoch')).rejects.toThrow('工程已关闭或重新打开')
  expect(picker).toHaveBeenCalledOnce()
  expect(h.owner.read()).toEqual(before)
})

it.each(['closed', 'edited'])('does not redirect a pending picker after the captured document is %s', async condition => {
  const h = await harness()
  await writeFile(join(h.root, 'voice.wav'), wavFixture())
  const { pending, release } = await h.chooseLater('voice.wav')
  const other = await h.host.createGlx(createGlxModel({ title: '另一个工程' }))
  if (condition === 'closed') {
    await h.host.operate({ type: 'close', documentId: h.documentId, discardDirty: true })
  } else {
    const project = h.snapshot()
    project.files['index.html'] = '<p>已手改</p>'
    await h.session.commit(project, h.session.revision)
  }
  release()
  await expect(pending).rejects.toThrow()
  expect(h.host.registry.get(other.documentId).read().model).toEqual(other.model)
  expect(h.host.registry.get(other.documentId).read().undoDepth).toBe(0)
  if (condition === 'edited') {
    expect(h.snapshot().files['index.html']).toBe('<p>已手改</p>')
    expect(h.owner.read().undoDepth).toBe(1)
    expect(h.snapshot().canvas.blocks).toEqual([])
  }
})

it('keeps both audio sources and the original HTML together in the captured project through insertion and undo', async () => {
  const h = await harness()
  const before = h.owner.read()
  const source = '<audio controls src="a.wav"></audio><audio controls src="b.wav"></audio>'
  await writeFile(join(h.root, 'sounds.html'), source)
  await writeFile(join(h.root, 'a.wav'), wavFixture())
  await writeFile(join(h.root, 'b.wav'), wavFixture())
  const { pending, release } = await h.chooseLater('sounds.html')
  const other = await h.host.createGlx(createGlxModel({ title: '另一份原稿' }))
  release()
  await pending
  expect(h.owner.read().undoDepth).toBe(1)
  const project = h.snapshot()
  expect(project.canvas.blocks).toHaveLength(1)
  const html = project.canvas.blocks[0].path
  expect(project.files[html]).toBe(source)
  const names = ['a.wav', 'b.wav'].map(name => html.replace('sounds.html', name))
  expect(project.manifest.media?.slice().sort()).toEqual(names)
  for (const path of names) expect(h.owner.readMediaRef(path)?.mime).toBe('audio/wav')
  await h.history('undo')
  expect(h.owner.read()).toMatchObject({ undoDepth: 0, model: before.model })
  for (const path of names) expect(h.owner.readMediaRef(path)).toBeUndefined()
  expect(h.host.registry.get(other.documentId).read()).toMatchObject({ undoDepth: 0, model: other.model })
})
