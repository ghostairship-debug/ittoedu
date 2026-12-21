// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { transformImageAsset } from '../../src/renderer/project/imageTransform'
import { decodeImageTransformPng, encodeImageTransformPng } from '../../src/shared/imageTransform'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

vi.mock('electron', () => ({ app: {}, dialog: {} }))

const source = '<svg xmlns="http://www.w3.org/2000/svg" width="72" height="88"><text y="24">集合点</text></svg>'
const svg = (label: string) => new TextEncoder().encode(source.replace('集合点', label))

async function setup(original: string, bytes: Uint8Array, privateCopy?: string) {
  const directory = await mkdtemp(path.join(tmpdir(), 'guoling-a0-captured-'))
  const host = new DocumentHostService(path.join(directory, 'recovery'))
  const cold = new DocumentHostService(path.join(directory, 'cold'))
  onTestFinished(async () => {
    await closeTestDocuments(cold)
    await closeTestDocuments(host)
    if (!path.resolve(directory).startsWith(path.resolve(tmpdir()) + path.sep)) throw new Error('Unexpected fixture directory')
    await rm(directory, { recursive: true, force: true })
  })

  const model = createGlxModel({ title: '集合点', files: { [original]: bytes } })
  const project = modelToProjectData(model)
  if (privateCopy) project.files[privateCopy] = bytes.slice()
  const image = { crop: { left: .1, top: 0, right: 0, bottom: 0 } }
  project.canvas.blocks.push(
    { pageId: 'start', id: 'first', path: original, shared: true, frame: { x: 20, y: 40, w: 72, h: 88, z: 1 }, image },
    { pageId: 'start', id: 'second', path: privateCopy ?? original, shared: !privateCopy, frame: { x: 120, y: 40, w: 72, h: 88, z: 2 }, image },
  )
  project.canvas.states.push(
    { pageId: 'start', id: 'show', name: '开场', initial: true, visibleBlockIds: ['first'] },
    { pageId: 'start', id: 'reveal', name: '揭示', visibleBlockIds: ['second'] },
  )
  const initial = await host.createGlx(projectDataToGlxModel(project, model))
  const { documentId, epoch, revision: baseRevision } = initial
  const scope = { documentId, epoch, baseRevision }
  const replace = (blockId: string, filename: string, mimeType: string, bytes: Uint8Array) =>
    operateGlx(host, {} as Electron.BrowserWindow, { ...scope, type: 'image', pageId: 'start', blockId,
      change: { kind: 'replace', filename, mimeType, bytes } })
  async function saveAndUndo() {
    const changed = await host.internalAPI.read(documentId)
    expect(changed.undoDepth).toBe(1)
    const filename = path.join(directory, '集合点.glx')
    await host.saveGlx(documentId, filename)
    const reopened = await cold.open(filename)
    expect(reopened.model).toEqual(changed.model)
    expect(await host.internalAPI.dispatch({ documentId, epoch, actor: 'human', baseRevision: changed.revision,
      operationId: crypto.randomUUID(), mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
    expect((await host.internalAPI.read(documentId)).model).toEqual(initial.model)
    return modelToProjectData(reopened.model)
  }
  return { host, initial, scope, project, replace, saveAndUndo }
}

it('replaces only the selected SVG, preserves its crop and rejects a stale second edit', async () => {
  const original = 'assets/pin.svg'
  const { project, replace, saveAndUndo } = await setup(original, svg('集合点'))
  await replace('second', 'pin.svg', 'image/svg+xml', svg('东门'))
  await expect(replace('second', 'pin.svg', 'image/svg+xml', svg('西门'))).rejects.toThrow('工程已更新')
  const saved = await saveAndUndo()
  const edited = saved.canvas.blocks.find(block => block.id === 'second')!
  expect(edited.path).not.toBe(original)
  expect(saved.canvas.blocks).toEqual([project.canvas.blocks[0], { ...project.canvas.blocks[1], path: edited.path }])
  expect(saved.files[original]).toBe(source)
  expect(saved.files[edited.path]).toBe(source.replace('集合点', '东门'))
})

it('requires an editable live selection and validates display properties and replacement pixels', async () => {
  const { host, scope, initial, replace } = await setup('assets/pin.svg', svg('集合点'))
  const session = host.registry.get(scope.documentId)
  const display = (patch: unknown, blockId = 'first') => operateGlx(host, {} as Electron.BrowserWindow, {
    type: 'image', ...scope, pageId: 'start', blockId, change: { kind: 'display', patch },
  })
  await expect(display({ flipX: true }, 'unknown')).rejects.toThrow('请在目标页选择一张图片')
  await expect(display({ filter: 'url(https://example.invalid/)' })).rejects.toThrow()
  await expect(replace('first', 'bad.png', 'image/png', svg('西门'))).rejects.toThrow('真实字节不匹配')
  session.setHumanEditingGuard(() => true)
  await expect(display({ rotation: 90 })).rejects.toThrow('当前可只读预览')
  expect(session.read()).toMatchObject({ model: initial.model, revision: initial.revision, undoDepth: 0 })
})

it('duplicates shared and private image blocks with page-local visibility in one undo entry', async () => {
  const original = 'assets/pin.svg', local = 'assets/local.svg'
  const { host, scope, project, saveAndUndo } = await setup(original, svg('集合点'), local)
  await operateGlx(host, {} as Electron.BrowserWindow, { type: 'project', ...scope,
    operations: [{ op: 'page.duplicate', pageId: 'start', newPageId: 'copy', path: 'copy.html' }] })
  const saved = await saveAndUndo()
  expect(saved.canvas.blocks.filter(block => block.pageId === 'start')).toEqual(project.canvas.blocks)
  expect(saved.canvas.states.filter(state => state.pageId === 'start')).toEqual(project.canvas.states)
  const blocks = saved.canvas.blocks.filter(block => block.pageId === 'copy')
  expect(blocks).toHaveLength(2)
  const shared = blocks.find(block => block.shared)!, independent = blocks.find(block => !block.shared)!
  expect(shared.path).toBe(original)
  expect([original, local]).not.toContain(independent.path)
  expect(saved.files[independent.path]).toBe(source)
  expect(saved.canvas.states.filter(state => state.pageId === 'copy')).toMatchObject([
    { name: '开场', initial: true, visibleBlockIds: [shared.id] },
    { name: '揭示', visibleBlockIds: [independent.id] },
  ])
})

it('applies a pixel transform to its captured document and block without changing alpha or named visibility', async () => {
  const original = 'assets/original.png'
  const bytes = encodeImageTransformPng({ width: 2, height: 1, data: Uint8Array.from([255, 0, 0, 127, 0, 0, 255, 255]) })
  const { host, initial, project, replace, saveAndUndo } = await setup(original, bytes)
  const pending = transformImageAsset(initial.model.resources.assets[original]!, 'image/png', {
    sourceAssetId: original, operations: [{ kind: 'replace-color', sourceColor: '#ff0000', targetColor: '#00ff00', tolerance: 0 }],
  })
  const other = await host.createGlx(createGlxModel({ title: '另一份工程' }))
  await replace('first', '改色.png', 'image/png', (await pending).bytes)
  expect((await host.internalAPI.read(other.documentId)).model).toEqual(other.model)
  const saved = await saveAndUndo()
  const edited = saved.canvas.blocks.find(block => block.id === 'first')!
  expect(edited.path).not.toBe(original)
  expect(saved.canvas.blocks).toEqual([{ ...project.canvas.blocks[0], path: edited.path }, project.canvas.blocks[1]])
  expect(saved.canvas.states).toEqual(project.canvas.states)
  expect(saved.files[original]).toEqual(bytes)
  const output = saved.files[edited.path]
  if (!(output instanceof Uint8Array)) throw new Error('Missing PNG image')
  expect([...decodeImageTransformPng(output).data]).toEqual([0, 255, 0, 127, 0, 0, 255, 255])
})
