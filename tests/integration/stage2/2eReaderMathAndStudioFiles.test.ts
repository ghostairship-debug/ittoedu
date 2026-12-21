// @vitest-environment node
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { compileDelivery } from '../../../src/core/delivery'
import { serializeFlowHtml } from '../../../src/shared/document/html'
import { parseDocumentMarkdown } from '../../../src/shared/document/markdown'
import { studioChunkBytes } from '../../../src/shared/workbench/studioFiles'
import { studioFilesIn } from '../../../src/main/workbench/studio/studioFilesDesktopService'
import { emptyStory, type StoryShot } from '../../../src/renderer/workbench/studio/storyboard'
import { loadCurrentClip, readStoryDraft, saveCurrentClip, saveStoryDraft } from '../../../src/renderer/workbench/studio/storyboardStorage'

it('pre-renders author math in offline HTML and leaves code and literal text alone', async () => {
  const source = '$\\binom{n}{k}$\n\n$$\n\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}\\tag{1}\n$$\n'
  const parsed = parseDocumentMarkdown(source, { target: 'file', createId: () => crypto.randomUUID() })
  if (parsed.status !== 'valid') throw new Error(JSON.stringify(parsed.diagnostics))
  const html = serializeFlowHtml({ title: 'Math', blocks: parsed.document.content.blocks }, { assets: {}, packageName: id => id })
  const literal = '<pre>\\(x\\)</pre><code>$$x$$</code><p title="\\(x\\)">\\(\\frac{\\)</p>'
  const reader = await compileDelivery(html.replace('</body>', () => literal + '</body>'))
  expect(reader.html.match(/<math\b/g)).toHaveLength(2)
  expect(reader.html).toContain('<mfrac')
  expect(reader.html).toContain('<mtable')
  expect(reader.html).toContain(literal)
  expect(reader.html).not.toContain('<script')
  expect((await compileDelivery(reader.html)).html.match(/<math\b/g)).toHaveLength(2)
})

it('persists clips and storyboard media via the desktop port, then releases only the final reference', async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-desktop-'))
  const id = crypto.randomUUID()
  const api = vi.fn(studioFilesIn(root, async workspace => workspace === id))
  vi.stubGlobal('window', { desktopAPI: { studioFiles: api } })
  vi.stubGlobal('navigator', { storage: { async getDirectory() { throw new DOMException('file://', 'SecurityError') } } })
  try {
    const asset = crypto.randomUUID(), media = new Blob([new Uint8Array(studioChunkBytes + 123)], { type: 'video/mp4' })
    const shot: StoryShot = { id: crypto.randomUUID(), asset, name: 'a.mp4', mime: 'video/mp4', duration: 8,
      start: 1, end: 6, fit: 'contain', muted: false, caption: 'ok' }
    const draft = { ...emptyStory(), revision: 'r1' }
    draft.media.set(asset, media)
    draft.story.shots.push(shot)
    await saveStoryDraft(id, { ...emptyStory(), revision: null }, draft)
    const uploaded = api.mock.calls.flatMap(([input]) => input.type === 'write' && input.name.endsWith('.mp4') ? [input.bytes.length] : [])
    expect(uploaded).toEqual([studioChunkBytes, 123])
    const loaded = await readStoryDraft(id)
    expect(loaded.media.get(asset)?.size).toBe(media.size)
    const clip = { media: loaded.media.get(asset)!, name: 'a.mp4', duration: 8, trimStart: 2, trimEnd: 5, revision: null,
      captions: { vtt: 'WEBVTT\n\n00:01.000 --> 00:03.000\nok', offsetSeconds: 1 } }
    const revision = await saveCurrentClip(id, clip)
    await saveStoryDraft(id, loaded, { ...emptyStory(), revision: 'r2' })
    expect((await readStoryDraft(id)).media.size).toBe(0)
    const cold = await loadCurrentClip(id)
    expect(cold).toMatchObject({ revision, trimStart: 2, trimEnd: 5, playbackVtt: expect.stringContaining('00:00:02.000') })
    await expect(saveCurrentClip(id, clip)).rejects.toThrow('另一窗口')
    await saveCurrentClip(id, { ...clip, revision, media: new Blob(['audio'], { type: 'audio/mpeg' }), name: 'sound.mp3' })
    const files = await readdir(join(root, id))
    expect(files.some(file => file.endsWith('.mp4'))).toBe(false)
    expect(files.filter(file => file.endsWith('.mp3'))).toHaveLength(1)
    expect(files.some(file => file.endsWith('.part'))).toBe(false)
    await expect(api({ type: 'remove', workspaceId: id, name: 'story.json' })).rejects.toThrow()
    await expect(api({ type: 'size', workspaceId: crypto.randomUUID(), name: 'story.json' })).rejects.toThrow('工作区')
  } finally {
    vi.unstubAllGlobals()
    await rm(root, { recursive: true, force: true })
  }
})
