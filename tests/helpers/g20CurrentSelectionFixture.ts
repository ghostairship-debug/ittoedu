import { join } from 'node:path'
import sharp from 'sharp'
import { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import { imageProvenance } from '../../src/main/workbench/images/imageRoute'
import type { ImageModelSelection } from '../../src/shared/workbench/images'
import { block } from './glxProgramSession'
import { glxOfficeSession } from './glxOfficeSession'

const selection: ImageModelSelection = { imageModel: 'local-image-fixture', connection: {
  id: 'fixture', revision: 1, provider: 'openai', protocol: 'openai-chat', imageProtocol: 'openai-images',
  baseURL: 'https://fixture.invalid', accountId: 'fixture',
  auth: { kind: 'api-key', credentialRef: 'fixture' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'unknown', vision: 'unknown', stream: 'unknown', reasoning: 'unknown' },
} }

export async function createCurrentSelectionFixture(generate?: () => Promise<void>) {
  const pixel = async (color: string, width: number) => new Uint8Array(await sharp({ create: {
    width, height: 12, channels: 4, background: color,
  } }).png().toBuffer())
  const image = await pixel('#125694', 12), replacement = await pixel('#994410', 18)
  const blocks = [block('caption', 'caption.html'), { ...block('picture', 'photo.png'), frame: { x: 100, y: 180, w: 150, h: 70, z: 2 } },
    { ...block('sibling', 'photo.png'), frame: { x: 400, y: 300, w: 200, h: 100, z: 3 } }]
  const states = [
    { id: 'a', pageId: 'start', name: '展示', initial: true, visibleBlockIds: ['picture', 'caption'] },
    { id: 'b', pageId: 'start', name: '另一张', visibleBlockIds: ['sibling'] },
  ]
  const h = await glxOfficeSession({
    'page.html': '<button>进入</button><img src="photo.png">', 'caption.html': '<h2>原有标题</h2><p>先看图</p>',
    'photo.png': image, '.guoling/canvas.json': JSON.stringify({ blocks, states,
      cameras: [{ id: 'explain', name: '聚焦', pageId: 'start', blockId: 'picture' }] }),
  })
  let calls = 0
  const images = new ImageGenerationService({ directory: join(h.root, 'images'), provider: {
    async generate(request, refs) {
      calls++
      await generate?.()
      return { status: 'completed', images: [{ bytes: replacement, mimeType: 'image/png', filename: 'new.png' }],
        provenance: imageProvenance(request, refs) }
    },
  } })
  const tools = h.host.tools
  tools.configureHostServices({ images: { selection: () => selection, run: images.run.bind(images),
    read: images.read.bind(images), stop: images.stop.bind(images), readResource: images.readResource.bind(images),
    readReadyResourceFromJob: images.readReadyResourceFromJob.bind(images) } })
  return { ...h, ...await h.gateway(), tools, calls: () => calls, image }
}
