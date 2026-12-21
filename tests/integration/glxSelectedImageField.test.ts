// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { programSession } from '../helpers/glxProgramSession'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'

vi.mock('electron', () => ({ app: {}, dialog: {} }))

const path = 'index.html', image = 'files/photo.svg'
const svg = (fill: string) => '<svg xmlns="http://www.w3.org/2000/svg" width="3" height="4"><rect width="3" height="4" fill="' + fill + '"/></svg>'
const source = '<button>月亮</button><img id="cover" style="translate:34px" src="' + image + '"><img src="' + image
  + '"><script>document.querySelector("button").onclick = () => 1</script>'
const replacement = 'data:image/svg+xml;base64,' + Buffer.from(svg('navy')).toString('base64')

async function harness() {
  const blocks = ['picture', 'sibling'].map((id, i) => ({ id, pageId: 'start', path: image, shared: true,
    frame: { x: 34 + i * 300, y: 40, w: 240, h: 320, z: i }, image: { flipX: true, opacity: .75 } }))
  const scope = await programSession({ [path]: source, [image]: svg('orange'),
    '.guoling/canvas.json': JSON.stringify({ blocks, cameras: [], states: [] }) })
  const current = () => scope.snapshot().files[path] as string
  const observed = async () => {
    const data = await scope.file('read', { path })
    const from = data.content.indexOf(image)
    expect(from).toBeGreaterThan(0)
    return { path, expectedVersion: data.version, oldText: image, newText: replacement, range: { from, to: from + image.length } }
  }
  return { ...scope, blocks, current, observed }
}

it('replaces the selected HTML image after a human edit, preserving the script, sibling and GLX history', async () => {
  const h = await harness()
  await h.author(path, '月亮', '今夜的月亮')
  const before = h.current()
  const selected = await h.host.tools.issueTarget(h.runId, h.documentId, { kind: 'course-asset', assetId: image })
  const original = await h.host.tools.readImageResource(h.runId, h.documentId, selected)
  expect(new TextDecoder().decode(original.bytes)).toBe(svg('orange'))
  expect(await h.file('patch', await h.observed())).toMatchObject({ status: 'applied' })
  const after = before.replace(image, replacement)
  expect(h.current()).toBe(after)
  expect(h.owner.read().undoDepth).toBe(2)
  const saved = await h.save()
  expect(saved.files[path]).toBe(after)
  expect(saved.files[image]).toBe(svg('orange'))
  expect(saved.canvas.blocks).toEqual(h.blocks)
  expect((await h.history('undo')).files[path]).toBe(before)
  expect((await h.history('redo')).files[path]).toBe(after)
})

it('rebinds a selected image block without rewriting its geometry, display properties or HTML source', async () => {
  const h = await harness()
  await operateGlx(h.host, {} as Electron.BrowserWindow, { type: 'image', documentId: h.documentId, epoch: h.epoch,
    pageId: 'start', blockId: 'picture', baseRevision: h.session.revision,
    change: { kind: 'replace', filename: 'cover.svg', mimeType: 'image/svg+xml', bytes: Buffer.from(svg('navy')) } })
  const { files, canvas } = h.snapshot(), changed = canvas.blocks[0].path
  expect(changed).not.toBe(image)
  expect(canvas.blocks).toEqual([{ ...h.blocks[0], path: changed }, h.blocks[1]])
  expect(files[path]).toBe(source)
  expect(files[image]).toBe(svg('orange'))
  expect(files[changed]).toBe(svg('navy'))
  const handle = await h.host.tools.issueTarget(h.runId, h.documentId,
    { kind: 'course-instance', surfaceId: 'start', instanceId: 'picture' })
  expect(new TextDecoder().decode((await h.host.tools.readImageResource(h.runId, h.documentId, handle)).bytes)).toBe(svg('navy'))
})

it('rejects wider grants, ambiguous URLs and stale replacements without importing orphan bytes', async () => {
  const h = await harness(), tools = h.host.tools
  const target = { kind: 'course-instance' as const, surfaceId: 'start', instanceId: 'picture' }
  await tools.beginRun({ runId: 'narrow', actor: 'agent', documents: [{ documentId: h.documentId, writable: [target] }] })
  try {
    expect(await tools.issueWritableTargetWithinGrant('narrow', h.documentId, target)).toEqual(expect.any(String))
    expect(await tools.issueWritableTargetWithinGrant('narrow', h.documentId, { ...target, instanceId: 'sibling' })).toBeNull()
    expect(await tools.issueWritableTargetWithinGrant('narrow', h.documentId, { kind: 'course-surface', surfaceId: 'start' })).toBeNull()
  } finally { await tools.stop('narrow') }
  const selected = await h.observed()
  expect(await h.raw('patch', { path, oldText: image, newText: replacement })).toMatchObject({ kind: 'error', code: 'patch-conflict' })
  expect(h.owner.read().undoDepth).toBe(0)
  await h.author(path, image, 'files/manual.svg')
  const current = h.owner.read()
  expect(await h.raw('patch', selected)).toMatchObject({ kind: 'error' })
  expect(h.owner.read().model).toEqual(current.model)
  expect(h.owner.read()).toMatchObject({ undoDepth: current.undoDepth, revision: current.revision })
})

it('tracks both UTF-16 ranges when a preceding label shifts the selected image in one patch', async () => {
  const h = await harness()
  const { expectedVersion, oldText, newText, range } = await h.observed()
  const from = source.indexOf('月亮'), label = '🌙 今夜的月亮'
  const result = await h.file('patch', { path, expectedVersion, edits: [
    { range: { from, to: from + 2 }, oldText: '月亮', newText: label }, { oldText, newText, range },
  ] })
  const current = await h.file('read', { path, version: result.version })
  expect(current.content).toBe(source.replace('月亮', label).replace(image, replacement))
  const { matches } = await h.file('grep', { path, query: [label, replacement] })
  expect(matches.map(hit => current.content.slice(hit.range.from, hit.range.to))).toEqual([label, replacement])
  expect(h.owner.read().undoDepth).toBe(1)
  expect((await h.history('undo')).files[path]).toBe(source)
})
