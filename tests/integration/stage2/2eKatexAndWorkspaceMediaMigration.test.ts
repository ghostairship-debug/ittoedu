import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LatexFormulaAuthoringEditor } from '../../../src/renderer/ui/LatexFormulaAuthoringEditor'
import { renderReaderMath } from '../../../src/shared/document/readerMath'
import { parseFlowHtml, serializeFlowHtml } from '../../../src/shared/document/html'
import { parseDocumentMarkdown, serializeDocumentMarkdown } from '../../../src/shared/document/markdown'
import { DocumentMathError, parseDocumentMath } from '../../../src/shared/document/math'
import { newDesign, newLayer } from '../../../src/renderer/workbench/studio/designBoard'
import { loadDesign, migrateLegacyDesign, saveDesign } from '../../../src/renderer/workbench/studio/designStorage'
import { emptyStory, type StoryShot } from '../../../src/renderer/workbench/studio/storyboard'
import { readVtt } from '../../../src/renderer/workbench/studio/storyboardCaptions'
import {
  alignVtt, loadStudioMedia, migrateLegacyStory, readStoryDraft, saveStoryDraft, storeStudioMedia, trimClip,
  readStudioClip, writeStudioClip, type StoryDraft, type StudioWorkspace,
} from '../../../src/renderer/workbench/studio/storyboardStorage'

const directories: string[] = []
afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('KaTeX authoring and delivery', () => {
  it('commits extended LaTeX, reopens editable Markdown and HTML, and renders the reader copy', () => {
    const inline = '\\mathbb{R}\\ni\\binom{n}{k}'
    const display = '\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}'
    const onCommit = vi.fn()
    const editor = render(createElement(LatexFormulaAuthoringEditor, { id: 'f', latex: 'x', onCommit }))
    const input = editor.getByRole('textbox', { name: '公式 LaTeX' })
    fireEvent.change(input, { target: { value: inline } })
    expect(editor.getByTestId('formula-preview').querySelector('math mfrac')).toBeTruthy()
    fireEvent.click(editor.getByRole('button', { name: '应用公式' }))
    expect(onCommit).toHaveBeenCalledWith(inline, expect.any(String))
    const options = { target: 'file' as const, createId: () => crypto.randomUUID() }
    const parsed = parseDocumentMarkdown('$' + onCommit.mock.calls[0]![0] + '$\n\n$$\n' + display + '\n$$\n', options)
    if (parsed.status !== 'valid') throw new Error(JSON.stringify(parsed.diagnostics))
    const markdown = serializeDocumentMarkdown(parsed.document, 'file')
    expect(markdown).toContain('$' + inline + '$')
    expect(markdown).toContain('$$\n' + display + '\n$$')
    const reopened = parseDocumentMarkdown(markdown, options)
    if (reopened.status !== 'valid') throw new Error(JSON.stringify(reopened.diagnostics))
    const html = serializeFlowHtml({ title: 'Math', blocks: reopened.document.content.blocks }, { assets: {}, packageName: id => id })
    expect(html).toContain('\\(' + inline + '\\)')
    expect(html).toContain('\\[' + display.replaceAll('&', '&amp;') + '\\]')
    expect(markdown + html).not.toMatch(/<math\b|class="katex|<annotation\b/)
    const { blocks } = parseFlowHtml(html, { assets: {} })
    expect(blocks).toMatchObject([
      { type: 'paragraph', content: { inlines: [{ type: 'math', latex: inline }] } },
      { type: 'formula', latex: display },
    ])
    const dom = new DOMParser().parseFromString(renderReaderMath(html), 'text/html')
    expect(dom.querySelectorAll('math')).toHaveLength(2)
    expect(dom.querySelector('math mtable')).toBeTruthy()
  })

  it('rejects empty, oversized, malformed and unsafe sources before commit', () => {
    const onCommit = vi.fn()
    const editor = render(createElement(LatexFormulaAuthoringEditor, { id: 'unsafe', latex: 'x', onCommit }))
    const input = editor.getByRole('textbox')
    for (const source of [' ', 'x'.repeat(16385), '\\frac{1}', '<script>alert(1)</script>',
      '\\href{javascript:alert(1)}{x}', '\\includegraphics{https://example.invalid/x}']) {
      expect(() => parseDocumentMath(source)).toThrow(DocumentMathError)
      fireEvent.change(input, { target: { value: source } })
      expect(editor.getByRole('button', { name: '应用公式' })).toBeDisabled()
      expect(editor.getByTestId('formula-preview').querySelector('script, img, a, [href]')).toBeNull()
      fireEvent.keyDown(input, { key: 'Enter' })
    }
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('keeps display-only syntax out of an inline reader while preserving block authoring', () => {
    const latex = 'x\\tag{1}', onCommit = vi.fn()
    const editor = render(createElement(LatexFormulaAuthoringEditor, { id: 'mode', latex, onCommit }))
    expect(editor.getByRole('button', { name: '应用公式' })).toBeDisabled()
    expect(() => parseDocumentMath(latex)).toThrow(DocumentMathError)
    editor.rerender(createElement(LatexFormulaAuthoringEditor, { id: 'mode', latex, onCommit, displayMode: true }))
    fireEvent.click(editor.getByRole('button', { name: '应用公式' }))
    expect(onCommit).toHaveBeenCalledWith(latex, expect.any(String))
    const options = { target: 'file' as const, createId: () => crypto.randomUUID() }
    const parsed = parseDocumentMarkdown('$x^2$\n\n$$' + latex + '$$\n', options)
    if (parsed.status !== 'valid') throw new Error(JSON.stringify(parsed.diagnostics))
    const plain = serializeDocumentMarkdown(parsed.document, 'file', true)
    expect(plain).toBe('$x^2$\n\n$$\n' + latex + '\n$$\n')
    expect(parseDocumentMarkdown(plain, options).status).toBe('valid')
    expect(parseDocumentMarkdown('$' + latex + '$', options).status).toBe('invalid')
    const html = serializeFlowHtml({ title: 'Math', blocks: parsed.document.content.blocks }, { assets: {}, packageName: id => id })
    expect(parseFlowHtml(html, { assets: {} }).blocks[1]).toMatchObject({ type: 'formula', latex })
  })
})

async function workspace() {
  const dir = await mkdtemp(join(tmpdir(), 'guoling-2e-'))
  directories.push(dir)
  return dir
}

// Reconstruct the adapter for cold reads. No names, MIME types or Blob references survive in memory.
function filesAt(dir: string): StudioWorkspace {
  const path = (name: string) => {
    if (!name || /[\\/:]/.test(name) || name === '.' || name === '..') throw new Error('Not a workspace file')
    return join(dir, name)
  }
  return {
    async read(name) {
      try { return new Blob([new Uint8Array(await readFile(path(name)))]) }
      catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw e }
    },
    async write(name, data) { await writeFile(path(name), new Uint8Array(await data.arrayBuffer())) },
  }
}

function draft(): StoryDraft {
  const shot: StoryShot = {
    asset: crypto.randomUUID(), id: crypto.randomUUID(), name: 'a.mp4', mime: 'video/mp4', duration: 10,
    start: 0, end: 10, fit: 'contain', muted: false, caption: '', cues: [{ start: 1, end: 5, text: '字幕 & 对齐' }],
  }
  const video = new Blob(['Video sample'.repeat(16384)], { type: shot.mime })
  return { revision: 'r1', story: { ...emptyStory().story, shots: [shot] }, media: new Map([[shot.asset, video]]) }
}

describe('Workspace media files', () => {
  it('retains a single audio handle when re-trimming against the original clock', async () => {
    const dir = await workspace(), files = filesAt(dir)
    const blob = new Blob(['audio'], { type: 'audio/mpeg' })
    const name = await storeStudioMedia('studio', files, blob)
    const clip = trimClip({ name, duration: 30, trimStart: 1, trimEnd: 10 })
    const reopened = await loadStudioMedia('studio', filesAt(dir), clip.name)
    const shortened = trimClip({ ...clip, trimStart: 3, trimEnd: 9 })
    expect(reopened.type).toBe('audio/mpeg')
    expect(await storeStudioMedia('studio', files, reopened)).toBe(shortened.name)
    expect(await readdir(dir)).toEqual([name])
    const path = await writeStudioClip('studio', files, reopened, shortened,
      { vtt: 'WEBVTT\n\n00:02.000 --> 00:04.000\n开场', offsetSeconds: 0.5 })
    const cold = await readStudioClip('studio', filesAt(dir), path)
    expect(cold).toMatchObject({ trimStart: 3, trimEnd: 9, duration: 30, media: { type: 'audio/mpeg' } })
    expect(readVtt(cold.playbackVtt!).cues).toEqual([{ start: 0, end: 1.5, text: '开场' }])
    const retry = await writeStudioClip('studio', files, cold.media, cold, cold.captions)
    expect((await readStudioClip('studio', filesAt(dir), retry)).playbackVtt).toBe(cold.playbackVtt)
    expect((await readdir(dir)).filter(file => file.endsWith('.mp3'))).toEqual([name])
  })
  it('aligns and clips WebVTT in seconds, rejecting invalid source intervals', () => {
    const clip = trimClip({ trimStart: 2, trimEnd: 5, duration: 8 })
    const vtt = 'WEBVTT\n\n00:01.000 --> 00:02.250\nA &amp; B\n\n00:04.000 --> 00:05.000\nC\n\n00:07.000 --> 00:08.000\nD\n'
    expect(readVtt(alignVtt(vtt, clip, 0.5)).cues).toEqual([
      { start: 0, end: 0.75, text: 'A & B' }, { start: 2.5, end: 3, text: 'C' },
    ])
    for (const [trimStart, trimEnd] of [[-1, 1], [1, 1], [3, 1], [1, 9], [NaN, 4], [0, Infinity]]) {
      expect(() => trimClip({ duration: 8, trimStart, trimEnd })).toThrow()
    }
    expect(() => alignVtt('WEBVTT\n\n00:04.000 --> 00:02.000\nbad', clip)).toThrow()
  })

  it('changes trim metadata and captions without rewriting video or accepting stale revisions', async () => {
    const dir = await workspace()
    const initial = { ...emptyStory(), revision: null }
    const first = draft()
    await saveStoryDraft('studio', initial, first, filesAt(dir))
    const names = await readdir(dir)
    const media = names.filter(n => n.endsWith('.mp4'))
    expect(media).toHaveLength(1)
    const manifest = await readFile(join(dir, 'story.json'), 'utf8')
    expect(manifest).toContain(media[0]!)
    expect(manifest).not.toContain('base64')
    expect(manifest.length).toBeLessThan(4096)
    const vtt = names.filter(n => n.endsWith('.vtt'))
    expect(vtt).toHaveLength(1)
    expect(readVtt(await readFile(join(dir, vtt[0]!), 'utf8')).cues).toEqual(first.story.shots[0]!.cues)

    const loaded = await readStoryDraft('studio', filesAt(dir))
    const shot = loaded.story.shots[0]!
    expect(loaded.media.get(shot.asset)).toMatchObject({ type: shot.mime, size: first.media.get(shot.asset)!.size })
    const edited = { ...loaded, revision: 'r2', story: { ...loaded.story, shots: [{ ...shot, start: 2, end: 6, caption: '新字幕' }] } }
    const files = filesAt(dir)
    const write = vi.spyOn(files, 'write')
    await saveStoryDraft('studio', loaded, edited, files)
    expect(write.mock.calls.map(([name]) => name).filter(name => name.endsWith('.mp4'))).toEqual([])
    const saved = JSON.parse(await readFile(join(dir, 'story.json'), 'utf8'))
    expect(saved.story.shots).toMatchObject([{ trimStart: 2, trimEnd: 6 }])
    expect(saved.media[shot.asset]).toBe(media[0])
    expect(readVtt(await readFile(join(dir, saved.subtitles), 'utf8')).cues).toEqual([
      { start: 0, end: 4, text: '新字幕' }, { start: 0, end: 3, text: '字幕 & 对齐' },
    ])
    await expect(saveStoryDraft('studio', loaded, { ...first, revision: 'stale' }, files)).rejects.toThrow()
    expect(await readStoryDraft('studio', filesAt(dir))).toMatchObject({ revision: 'r2', story: edited.story })
  })

  it('keeps editable layers and an SVG with usable relative image links', async () => {
    const dir = await workspace()
    // A shape and an image need no font measurements in the SVG exporter.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D)
    const board = newDesign()
    const image = new Blob([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aS0AAAAASUVORK5CYII='), c => c.charCodeAt(0))], { type: 'image/png' })
    board.layers = [newLayer('ellipse'), newLayer('image', { image })]
    const desk = { active: board.id, boards: [board] }
    const owner = { revision: 0 }
    await saveDesign('studio', owner, desk, filesAt(dir))
    expect(owner.revision).toBe(1)
    const names = await readdir(dir)
    const svgName = names.find(name => name.endsWith('.svg'))!
    const svg = new DOMParser().parseFromString(await readFile(join(dir, svgName), 'utf8'), 'image/svg+xml')
    expect(svg.querySelector('ellipse')).toBeTruthy()
    const href = svg.querySelector('image')!.getAttribute('href')!
    expect(names).toContain(href)
    expect(href).toMatch(/\.png$/)
    expect(await readFile(join(dir, 'design.json'), 'utf8')).not.toContain('base64')
    await expect(saveDesign('studio', { revision: 0 }, desk, filesAt(dir))).rejects.toThrow()
    const cold = await loadDesign('studio', filesAt(dir))
    expect(cold.desk.active).toBe(board.id)
    expect(cold.desk.boards[0]!.layers[1]).toMatchObject({ id: board.layers[1]!.id, image: { size: image.size, type: image.type } })
    cold.desk.boards[0]!.layers[1]!.x = 50
    const files = filesAt(dir)
    const write = vi.spyOn(files, 'write')
    await saveDesign('studio', cold, cold.desk, files)
    expect(write.mock.calls.some(([name]) => name.endsWith('.png'))).toBe(false)
    expect((await loadDesign('studio', filesAt(dir))).desk.boards[0]!.layers[1]!.x).toBe(50)
  })
})

it('imports both legacy databases once through readonly requests and keeps the workspace authoritative', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D)
  const dir = await workspace()
  const { revision, story, media } = draft()
  const board = newDesign()
  const desk = { active: board.id, boards: [board] }

  // The legacy port exposes only get(). Requests, including a clip fetched from
  // inside the manifest callback, finish before the transaction completes.
  const modes: string[] = []
  const open = vi.fn((database: string) => {
    const db = {
      close() {},
      transaction(_stores: string[], mode: string) {
        modes.push(mode)
        let pending = 0
        const tx = {
          oncomplete() {},
          objectStore(store: string) {
            return { get(key: string | string[]) {
              const result = store === 'media' && Array.isArray(key) && key[0] === 'studio' ? media.get(key[1]!)
                : key === 'studio' && store === 'projects' && database === 'guoling.studio.storyboard' ? { revision, story }
                : key === 'studio' && store === 'desks' && database === 'guoling-studio-design-v1' ? { revision: 3, desk } : undefined
              const request = { result, onsuccess() {} }
              pending++
              queueMicrotask(() => { request.onsuccess(); if (!--pending) tx.oncomplete() })
              return request
            } }
          },
        }
        return tx
      },
    }
    const request = { result: db, onsuccess() {} }
    queueMicrotask(() => request.onsuccess())
    return request
  })
  vi.stubGlobal('indexedDB', { open, databases: async () => [
    { name: 'guoling.studio.storyboard' }, { name: 'guoling-studio-design-v1' },
  ] })
  // First create succeeded but publication was interrupted before close.
  // Retry in the private directory without treating user-supplied files as absent.
  const root = { async getDirectoryHandle() { return {
    async getFileHandle(name: string) {
      return { getFile: async () => new Blob([]), createWritable: async () => ({
        write: async (blob: Blob) => filesAt(dir).write(name, blob), close: async () => {},
      }) }
    },
  } } }
  vi.stubGlobal('navigator', { storage: { getDirectory: async () => root } })
  expect(await migrateLegacyStory('studio')).toBe(true)
  expect(await migrateLegacyDesign('studio', filesAt(dir))).toBe(true)
  expect(modes).toEqual(['readonly', 'readonly'])
  expect(await migrateLegacyStory('studio', filesAt(dir))).toBe(false)
  expect(await migrateLegacyDesign('studio', filesAt(dir))).toBe(false)
  expect((await readStoryDraft('studio', filesAt(dir))).story).toMatchObject(story)
  expect((await loadDesign('studio', filesAt(dir))).desk).toEqual(desk)
  expect(open).toHaveBeenCalledTimes(2)
})
