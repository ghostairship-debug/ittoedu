// @vitest-environment node
import { expect, it } from 'vitest'
import { adoptSource, planSourceLink, SourceLinkConflict } from '../../src/core/office/linkage'
import { prepareGlxImage } from '../../src/core/v2/glxImage'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { glxOfficeSession } from '../helpers/glxOfficeSession'

it('replaces just one shared picture, preserving other blocks, HTML and independent history after reopen', async () => {
  const html = '<img src="files/original.svg">'
  const scope = await glxOfficeSession({ 'index.html': html })
  const pageId = 'start'
  const image = (color: string) => ({ bytes: new TextEncoder().encode(
    '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10" fill="' + color + '"/></svg>'),
    width: 10, height: 10, mimeType: 'image/svg+xml' })
  const model = prepareGlxImage(scope.owner.read().model, { pageId }, image('red'), 'original')
  const shared = modelToProjectData(model)
  const [first] = shared.canvas.blocks
  shared.canvas.blocks.push({ ...first, id: 'copy', frame: { ...first.frame, x: 10, z: first.frame.z + 1 } })
  await scope.session.commit(shared, scope.session.revision)
  const replace = (id: string, blockId = 'copy') => prepareGlxImage(projectDataToGlxModel(scope.snapshot(), model),
    { pageId, blockId }, image('green'), id)
  expect(() => replace('original')).toThrow('已存在')
  expect(() => replace('other', 'missing')).toThrow('选择一张图片')
  await scope.session.commit(modelToProjectData(replace('revised')), scope.session.revision)
  const saved = await scope.save()
  expect(saved.files['index.html']).toBe(html)
  expect(saved.canvas.blocks.map(b => b.path)).toEqual(['files/original.svg', 'files/revised.svg'])
  expect(saved.canvas.blocks.map(b => b.frame)).toEqual(shared.canvas.blocks.map(b => b.frame))
  const read = (path: string) => typeof saved.files[path] === 'string' ? saved.files[path] : new TextDecoder().decode(saved.files[path])
  expect(read('files/original.svg')).toContain('red')
  expect(read('files/revised.svg')).toContain('green')
  const prior = await scope.history('undo')
  expect(prior.canvas.blocks.map(b => b.path)).toEqual(['files/original.svg', 'files/original.svg'])
  expect(prior.files['files/revised.svg']).toBeUndefined()
})

it('protects an edited picture when its source changes and detaches without replacing local pixels', () => {
  const asset = { id: 'poster', path: 'files/poster.png', kind: 'image' as const,
    workspaceLink: { path: '原图.png', version: 'original', mode: 'manual' as const } }
  const local = Uint8Array.of(10), next = Uint8Array.of(20)
  const change = planSourceLink(asset, local, { action: 'refresh', bytes: next })
  if ('edits' in change) throw Error('应先核对原件')
  expect(() => adoptSource(asset, local, change, 'received', 'drawn')).toThrow(SourceLinkConflict)
  const unlink = planSourceLink(asset, local, { action: 'unlink' })
  if (!('edits' in unlink)) throw Error('解除关联无需再次读取外部图片')
  expect(unlink.edits[0].asset.workspaceLink).toBeUndefined()
  expect(unlink.edits[0].bytes).toBe(local)
})
