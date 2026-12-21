// @vitest-environment node
import { join } from 'node:path'
import sharp from 'sharp'
import { expect, it, vi } from 'vitest'
import { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import { imageProvenance } from '../../src/main/workbench/images/imageRoute'
import type { ImageModelSelection } from '../../src/shared/workbench/images'
import { glxOfficeSession } from '../helpers/glxOfficeSession'

vi.mock('electron', () => ({ app: {}, dialog: {} }))
const selection: ImageModelSelection = { imageModel: 'fixture', connection: {
  id: 'fixture', revision: 1, provider: 'openai', protocol: 'chatgpt-responses',
  baseURL: 'https://chatgpt.com/backend-api/codex', accountId: 'fixture',
  auth: { kind: 'oauth', credentialRef: 'fixture' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'unknown', vision: 'unknown', stream: 'unknown', reasoning: 'unknown' },
} }
const png = async (background: string) => Uint8Array.from(await sharp({ create: {
  width: 12, height: 8, channels: 4, background,
} }).png().toBuffer())

it('applies web and block image changes independently and rechecks the captured block immediately before commit', async () => {
  const original = await png('#699c35'), replacement = await png('#135b9c'), late = await png('#a64a32')
  const asset = 'files/shared.png', path = 'index.html'
  const selected = '<img id="selected" src="' + asset + '">'
  const source = '<style>img{width:100px}</style>' + selected + '<img src="' + asset + '"><button>原互动</button>'
  const blocks = ['native-picture', 'sibling'].map((id, i) => ({ id, pageId: 'start', path: asset, shared: true,
    frame: { x: 10 + 130 * i, y: 40, w: 120, h: 80, z: i }, image: { fit: 'cover', crop: { left: .1, right: .2, top: 0, bottom: 0 } } }))
  const scope = await glxOfficeSession({ [asset]: original, [path]: source,
    '.guoling/canvas.json': JSON.stringify({ blocks, cameras: [], states: [] }) })
  const { root, owner, host, documentId, session } = scope
  const inputs: Uint8Array[] = []
  const images = new ImageGenerationService({ directory: join(root, 'images'), provider: {
    async generate(request, refs) {
      inputs.push(refs[0].bytes)
      const bytes = inputs.length === 1 ? replacement : late
      return { status: 'completed', images: [{ bytes, mimeType: 'image/png', filename: 'edited.png' }],
        provenance: imageProvenance(request, refs) }
    },
  } })
  const gateway = host.tools
  gateway.configureHostServices({ images: { selection: () => selection, run: images.run.bind(images),
    read: images.read.bind(images), stop: images.stop.bind(images), readResource: images.readResource.bind(images),
    readReadyResourceFromJob: images.readReadyResourceFromJob.bind(images) } })
  const { runId, tool } = await scope.gateway()
  const observe = () => gateway.issueTarget(runId, documentId,
    { kind: 'course-instance', surfaceId: 'start', instanceId: 'native-picture' })
  const replace = (target: string, reference: string) => tool('image.edit', {
    prompt: '改变底色', references: [reference], application: { mode: 'replace', target },
  })
  const before = owner.read()
  expect(await replace(await observe(), 'not-a-resource')).toMatchObject({ kind: 'error' })
  expect(inputs).toHaveLength(0)
  expect(owner.read().model).toEqual(before.model)
  expect(owner.read().undoDepth).toBe(0)

  const entry = { source: 'project', path }
  const observed = await tool('file.read', entry)
  if (observed.kind !== 'read') throw Error('Expected an HTML source')
  const url = 'data:image/png;base64,' + Buffer.from(replacement).toString('base64')
  const next = selected.replace(asset, url)
  expect(await tool('file.patch', { ...entry, expectedVersion: (observed.data as { version: string }).version,
    oldText: selected, newText: next })).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  const afterWeb = scope.snapshot()
  expect(afterWeb.files[path]).toBe(source.replace(selected, next))
  expect(afterWeb.files[asset]).toEqual(original)
  expect(afterWeb.canvas.blocks).toEqual(blocks)
  expect(owner.read().undoDepth).toBe(1)

  const target = await observe()
  const applied = await replace(target, target)
  expect(applied, JSON.stringify(applied)).toMatchObject({ kind: 'read', data: { status: 'ready', application: { status: 'applied' } } })
  expect(inputs).toEqual([original])
  const after = scope.snapshot()
  const changed = after.canvas.blocks[0].path
  expect(changed).not.toBe(asset)
  expect(after.canvas.blocks).toEqual([{ ...blocks[0], path: changed }, blocks[1]])
  expect(after.files[asset]).toEqual(original)
  expect(after.files[changed]).toEqual(replacement)
  expect(after.files[path]).toBe(afterWeb.files[path])
  expect(owner.read().undoDepth).toBe(2)
  expect(await scope.history('undo')).toEqual(afterWeb)
  expect(await scope.history('redo')).toEqual(after)
  const reopened = await scope.save()
  expect(structuredClone(reopened.files)).toEqual(after.files)
  expect(reopened.canvas).toEqual(after.canvas)

  const fresh = await observe(), prior = owner.read()
  const execute = owner.executeGlx.bind(owner)
  // Interleave a manual change after decoding, just before the Session commit.
  const race = vi.spyOn(owner, 'executeGlx').mockImplementationOnce(async (request, prepare) => {
    expect(request.actor).toBe('agent')
    const edited = scope.snapshot()
    edited.canvas.blocks[0].path = asset
    await session.commit(edited, session.revision)
    return execute(request, prepare)
  })
  try {
    const result = await replace(fresh, fresh)
    expect(result, JSON.stringify(result)).toMatchObject({ kind: 'read', data: {
      status: 'ready', application: { status: 'not_applied', code: 'target-conflict' },
    } })
    expect(inputs).toEqual([original, replacement])
    expect(race).toHaveBeenCalledTimes(2)
    expect(scope.snapshot().canvas.blocks).toEqual(blocks)
    expect(scope.snapshot().files).toEqual(after.files)
    expect(owner.read().undoDepth).toBe(prior.undoDepth + 1)
    expect(owner.read().undoHead?.actor).toBe('human')
  } finally { race.mockRestore() }
}, 25_000)
