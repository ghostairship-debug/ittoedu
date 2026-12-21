// @vitest-environment node
import sharp from 'sharp'
import { documentDigest } from '../../../../src/core/documents/documentDigest'
import { prepareGlxImage } from '../../../../src/core/v2/glxImage'
import { expect, it } from 'vitest'
import { htmlBlock, withProject } from '../glxFixture'

it('retains a broken image on save and lets a teacher repair its block without replacing the program or frame', async () => {
  const image = htmlBlock('broken.png')
  const program = '<details><summary>问题</summary>答案</details>'
  const raw = Buffer.from([137, 80, 78, 71, 0])
  await withProject({ 'index.html': program, [image.path]: raw,
    '.guoling/canvas.json': JSON.stringify({ blocks: [image], states: [], cameras: [] }) }, async ({ history, reopen, inspect, host, initial }) => {
    const saved = await reopen()
    expect(Buffer.from(saved.files[image.path])).toEqual(raw)
    const fixed = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#fafafa' } }).png().toBuffer()
    const { documentId, epoch } = initial
    const session = host.registry.get(documentId)
    const result = await session.executeGlx({ documentId, epoch, actor: 'human', operationId: 'repair-image', requestDigest: documentDigest({ image, fixed }) }, current =>
      prepareGlxImage(current.model, { pageId: image.pageId, blockId: image.id },
        { width: 8, height: 8, mimeType: 'image/png', bytes: fixed }, 'replacement'))
    expect(result).toMatchObject({ status: 'applied' })
    const project = await inspect()
    expect(project.canvas.blocks).toEqual([{ ...image, path: 'files/replacement.png' }])
    expect(Buffer.from(project.files['files/replacement.png'])).toEqual(fixed)
    expect(project.files['index.html']).toBe(program)
    await history('undo')
    expect((await inspect()).canvas.blocks).toEqual([image])
  })
})
