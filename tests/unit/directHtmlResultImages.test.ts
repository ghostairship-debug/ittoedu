// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { expect, it, onTestFinished } from 'vitest'
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import { collectPageFiles } from '../../src/main/workbench/execution/directHtml'

const png = (width: number) => sharp({ create: { width, height: 12, channels: 3, background: '#468' } }).png().toBuffer()

it.each(['submitted stylesheet', 'previous iframe'])('keeps the original picture used by a %s alongside a new result', async kind => {
  const prior = kind === 'previous iframe'
  const original = await png(23)
  const added = await png(49)
  const entry = prior ? '<iframe src="旧课.html"></iframe>' : '<link rel="stylesheet" href="assets/style.css"><main>原图</main>'
  const dependency = prior ? '旧课.html' : 'assets/style.css'
  const text = prior ? '<img src="assets/result-1.png">' : 'main{background-image:url(result-1.png)}'
  const old = { [dependency]: Buffer.from(text), 'assets/result-1.png': original }
  const directory = await mkdtemp(join(tmpdir(), 'original-result-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const materials = new AttachmentService({ directory })
  const earlier = async () => Promise.all(Object.entries(old).map(async ([path, bytes]) => {
    const card = await materials.receiveBytes({ name: path.replace(/^assets\//, ''), bytes, source: { kind: 'file' } })
    return { attachmentId: card.id, representationId: card.representations[0]!.id,
      delivery: path === dependency ? 'source' as const : 'inline' as const, role: 'reference' as const }
  }))
  const handle = prior ? 'job@image_' + 'a'.repeat(64) : 'cw-result:artwork'
  const page = await collectPageFiles(entry + '<img src="' + handle + '">', [], materials, true,
    async () => ({ bytes: added, mimeType: 'image/png' }), prior ? earlier : undefined,
    undefined, prior ? undefined : { assets: old, components: {} })
  expect(page.missing).toEqual([])
  expect(page.source).toBe(entry + '<img src="assets/result-2.png">')
  expect(new TextDecoder().decode(page.resources.assets[dependency])).toBe(text)
  expect((await sharp(page.resources.assets['assets/result-1.png']).metadata()).width).toBe(23)
  expect((await sharp(page.resources.assets['assets/result-2.png']).metadata()).width).toBe(49)
})
