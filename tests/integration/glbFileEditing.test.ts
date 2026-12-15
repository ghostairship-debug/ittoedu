// @vitest-environment node
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { prepareMediaFileContent } from '../../src/main/workbench/mediaFiles/MediaFilesService'
import { MediaFileDraft } from '../../src/renderer/documentFiles/media/mediaFileDraft'
import { makeGlb } from './fixtures/makeGlb'

function scene(bytes: Uint8Array) {
  const file = Buffer.from(bytes)
  const end = 20 + file.readUInt32LE(12)
  expect(file.readUInt32LE(8)).toBe(file.length)
  expect(end % 4).toBe(0)
  const source = file.toString('utf8', 20, end)
  return { data: JSON.parse(source), source, tail: file.subarray(end) }
}

function modelWith(json: string) {
  const original = makeGlb(), { tail } = scene(original)
  const padded = Buffer.alloc(Math.ceil(Buffer.byteLength(json) / 4) * 4, 32)
  padded.write(json)
  const file = Buffer.concat([original.subarray(0, 20), padded, tail])
  file.writeUInt32LE(file.length, 8)
  file.writeUInt32LE(padded.length, 12)
  return file
}

it('moves one shared-mesh instance through preview, undo, redo, publish and a fresh file owner', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'glb-move-'))
  onTestFinished(async () => { await fs.rm(root, { recursive: true, force: true, maxRetries: 3 }) })
  const file = path.join(root, '场景.glb')
  const original = makeGlb()
  await fs.writeFile(file, original)
  const owner = new DocumentHostService(path.join(root, 'journal')).artifacts
  const { media } = owner, initial = await media.open(await owner.bind(file))
  expect(initial.content).toMatchObject({ kind: 'glb', mimeType: 'model/gltf-binary', editable: true })
  const draft = new MediaFileDraft(initial, {
    preview: (binding, edits) => media.preview(binding, edits),
    reload: binding => media.open(binding),
    save: (binding, edits) => media.save(binding, edits),
  })
  const translation = [1.25, 3.5, -0.125] as [number, number, number]
  await draft.apply({ type: 'glb.move', node: 1, translation })
  const edited = draft.read().preview.content.bytes
  expect(scene(new Uint8Array(edited.slice().buffer)).data.nodes[1].translation).toEqual(translation)
  await draft.undo()
  expect(scene(draft.read().preview.content.bytes).data.nodes).toEqual(scene(original).data.nodes)
  await draft.redo()
  expect(scene(await fs.readFile(file)).data.nodes).toEqual(scene(original).data.nodes)
  expect(await draft.save()).not.toBeNull()
  draft.dispose()
  const fresh = new DocumentHostService(path.join(root, 'reopen')).artifacts
  const reopened = scene((await fresh.media.open(await fresh.bind(file))).content.bytes)
  const expected = scene(original)
  expected.data.nodes[1].translation = translation
  expect(reopened.data).toEqual(expected.data)
  expect(reopened.tail).toEqual(expected.tail)
})

it('sets parent-space translation without rewriting a matrix basis, shared geometry or precise vendor IDs', async () => {
  const original = scene(makeGlb()).data
  const matrix = [0, 2, 0, 0, -3, 0, 0, 0, 0, 0, 4, 0, -2, 0, 1, 1]
  const rotation = [0, 0, 0, 1], scale = [1, 2, 3]
  original.nodes = [{ name: '相同', mesh: 0, matrix }, { name: '相同', mesh: 0, rotation, scale }]
  original.materials = [{ name: '金属' }]
  original.meshes[0].primitives[0].material = 0
  original.extras = { id: 'vendor', label: '%PDF-' }
  const file = modelWith(JSON.stringify(original).replace('"vendor"', '9007199254740993'))
  const moved = scene((await prepareMediaFileContent(file, [
    { type: 'glb.move', node: 1, translation: [1, 1, 1] },
    { type: 'glb.move', node: 0, translation: [1, 2, 3] },
    { type: 'glb.move', node: 1, translation: [-1, 4, 8] },
  ])).bytes)
  expect(moved.data.nodes).toEqual([
    { ...original.nodes[0], matrix: [...matrix.slice(0, 12), 1, 2, 3, 1] },
    { ...original.nodes[1], translation: [-1, 4, 8] },
  ])
  expect(moved.data.materials).toEqual(original.materials)
  expect(moved.source).toContain('9007199254740993')
  expect(moved.tail).toEqual(scene(file).tail)
})

it('reports a position track only on its own node and leaves rotation tracks available', async () => {
  const original = scene(makeGlb()).data
  original.animations = [{ channels: [
    { target: { node: 0, path: 'translation' } },
    { target: { node: 1, path: 'rotation' } },
  ] }]
  const file = modelWith(JSON.stringify(original))
  await expect(prepareMediaFileContent(file, [{ type: 'glb.move', node: 0, translation: [0, 0, 0] }]))
    .rejects.toThrow(/左翼.*动画/)
  const other = await prepareMediaFileContent(file, [{ type: 'glb.move', node: 1, translation: [1, 0, 0] }])
  expect(scene(other.bytes).data.animations).toEqual(original.animations)
  expect(scene(other.bytes).data.nodes[1].translation).toEqual([1, 0, 0])
})
