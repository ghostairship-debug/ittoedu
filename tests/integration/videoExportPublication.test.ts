// @vitest-environment node
import { promises as fs } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { expect, it, onTestFinished, vi } from 'vitest'
import { normalizeDesktopError } from '../../src/main/errors'
import type { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { exportVideo } from '../../src/main/workbench/video/exportVideo'

// Only the native picker, window and codec are simulated. Exercise the real
// publication path after a competing writer has had time to finish.
const { picker, encode, mux, frame } = vi.hoisted(() => ({ picker: vi.fn(), encode: vi.fn(), mux: vi.fn(), frame: vi.fn() }))
vi.mock('../../src/main/diagnosticLog', () => ({ diagnosticLog: { append: async () => {} } }))
vi.mock('electron', () => ({
  dialog: { showSaveDialog: picker },
  screen: { getPrimaryDisplay: () => ({ scaleFactor: 1, workAreaSize: { width: 1280, height: 720 } }) },
}))
vi.mock('../../src/main/workbench/video/videoEncoder', () => ({ encodeVideo: encode, muxVideo: mux }))
vi.mock('../../src/main/workbench/video/videoSource', () => ({
  captureVideoHtml: async () => ({ sourcePaths: () => [], navigationPaths: [], captureStatus: () => 'saved' }),
  withCapturedVideo: (_page: unknown, _signal: AbortSignal, use: (...args: unknown[]) => Promise<unknown>) => {
    const noop = () => {}
    return use({ removeMenu: noop, setResizable: noop, setContentSize: noop, center: noop, once: noop, removeListener: noop,
      isDestroyed: () => false, destroy: noop, webContents: { executeJavaScript: async () => ({}), debugger: { attach: noop, sendCommand: noop },
        mainFrame: { framesInSubtree: [{ executeJavaScript: frame }] } } }, noop, [])
  },
}))

it.each(['new', 'overwrite', 'appeared', 'edited', 'replaced', 'cancel', 'unknown',
  'live-new', 'live-moved', 'live-directory', 'live-busy', 'live-stage', 'live-unknown'])('protects the selected video target (%s)', async mode => {
  const root = await mkdtemp(join(tmpdir(), 'video-publication-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'lesson.mp4')
  const live = mode.startsWith('live-')
  if (!['new', 'appeared', 'unknown', 'live-new'].includes(mode)) await writeFile(file, 'original')
  picker.mockResolvedValueOnce({ canceled: false, filePath: file })
  const controller = new AbortController()
  let attempted: string | undefined
  if (mode === 'unknown' || mode === 'live-unknown') {
    const publish = vi.spyOn(fs, 'link').mockImplementationOnce(async (_, target) => {
      attempted = String(target)
      if (!live) controller.abort()
      throw Object.assign(new Error('unknown publication'), { code: 'EIO' })
    })
    onTestFinished(() => { const count = publish.mock.calls.length; publish.mockRestore(); expect(count).toBe(1) })
  }
  encode.mockImplementationOnce(async (_input: unknown, picture: string) => {
    if (mode === 'appeared' || mode === 'live-new') await writeFile(file, 'other', { flag: 'wx' })
    if (mode === 'live-moved' || mode === 'live-directory') await rename(file, join(root, 'moved.mp4'))
    if (mode === 'live-directory') await mkdir(file)
    if (mode === 'live-busy' || mode === 'live-stage') {
      const move = fs.rename
      const busy = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
        if (mode === 'live-stage' && from === picture) throw Object.assign(new Error('permission denied'), { code: 'EPERM' })
        if (to === file) throw Object.assign(new Error('player lock'), { code: 'EBUSY' })
        await move(from, to)
      })
      onTestFinished(() => { busy.mockRestore() })
    }
    if (mode === 'live-stage') await writeFile(join(dirname(picture), 'audio.pcm'), 'partial audio')
    if (mode === 'edited' || mode === 'live-unknown') await writeFile(file, 'new edit')
    if (mode === 'replaced') {
      await writeFile(join(root, 'replacement'), 'original')
      await rename(join(root, 'replacement'), file)
    }
    await writeFile(picture, 'movie')
    if (mode === 'cancel') controller.abort()
  })
  const id = { documentId: 'doc', epoch: 'epoch', revision: 1 }
  const host = { registry: { get: () => ({ drain: async () => ({
    ...id, binding: { kind: 'file', path: join(root, 'lesson.html'), bindingVersion: 1 },
    model: { kind: 'text', resources: {} },
  }) }) } } as unknown as DocumentHostService
  const exported = exportVideo({} as BrowserWindow, host, { ...id, bindingVersion: 1, requestId: 'export',
    format: 'mp4', mode: live ? 'realtime' : 'frames', width: 320, height: 180, fps: 24, duration: 1, audio: false }, controller, () => {})
  if (mode === 'live-busy' || mode === 'live-stage') {
    const error = await exported.catch(reason => reason)
    expect(await readFile(file, 'utf8')).toBe('original')
    const retained = (await readdir(root)).filter(name => name !== 'lesson.mp4')
    expect(retained).toHaveLength(1)
    const staging = mode === 'live-stage'
    const retainedPath = join(root, retained[0]!)
    if (staging) expect(await readdir(retainedPath)).toEqual(['picture.mp4'])
    else expect(retainedPath).toMatch(/\.tmp$/)
    const recovery = staging ? join(retainedPath, 'picture.mp4') : retainedPath
    expect(error.suggestion).toContain(recovery)
    expect(await readFile(recovery, 'utf8')).toBe('movie')
    return
  }
  if (mode === 'unknown' || mode === 'live-unknown') {
    const error = await exported.catch(reason => reason)
    expect(error.message).toContain('未能确认')
    if (live) {
      expect(await readFile(file, 'utf8')).toBe('new edit')
      expect(basename(attempted!)).toMatch(/^实时录制-.*\.mp4$/)
    } else expect(attempted).toBe(file)
    const files = (await readdir(root)).filter(name => name !== 'lesson.mp4')
    expect(files).toEqual([expect.stringMatching(/\.tmp$/)])
    const candidate = join(root, files[0]!)
    expect(await readFile(candidate, 'utf8')).toBe('movie')
    expect(error.suggestion).toContain(candidate)
    expect(error.suggestion).toContain(attempted)
    return
  }
  if (live) {
    const result = await exported
    expect(result?.warning).toMatch(/未覆盖.*另存/)
    expect(dirname(result!.path)).toBe(root)
    const saved = basename(result!.path)
    expect(saved).toMatch(/^实时录制-.*\.mp4$/)
    expect(await readFile(result!.path, 'utf8')).toBe('movie')
    const other = mode === 'live-new' ? 'lesson.mp4' : 'moved.mp4'
    expect(await readFile(join(root, other), 'utf8')).toBe(mode === 'live-new' ? 'other' : 'original')
    if (mode === 'live-directory') expect(await readdir(file)).toEqual([])
    expect((await readdir(root)).sort()).toEqual([other, saved, ...(mode === 'live-directory' ? ['lesson.mp4'] : [])].sort())
    return
  }
  const publish = mode === 'new' || mode === 'overwrite'
  if (publish) await expect(exported).resolves.toMatchObject({ path: file })
  else if (mode === 'cancel') await expect(exported).resolves.toBeNull()
  else await expect(exported).rejects.toThrow(/目标.*变化/)
  expect(await readFile(file, 'utf8')).toBe(publish ? 'movie'
    : mode === 'appeared' ? 'other' : mode === 'edited' ? 'new edit' : 'original')
  expect(await readdir(root)).toEqual(['lesson.mp4'])
})

it.each(['audio', 'mux', 'stage', 'cancel', 'frames', 'encode', 'success'])('recovers only completed live footage after sound processing (%s)', async mode => {
  const root = await mkdtemp(join(tmpdir(), 'live-audio-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'take.webm'), controller = new AbortController()
  await writeFile(file, 'previous')
  picker.mockResolvedValueOnce({ canceled: false, filePath: file })
  let footage = ''
  encode.mockImplementationOnce(async (_input: unknown, picture: string) => {
    footage = picture
    await writeFile(picture, 'silent video')
    if (mode === 'encode') throw new Error('picture incomplete')
  })
  frame.mockImplementation(async (code: string) => {
    if (code.includes('.finish(')) return { audio: true, warnings: [] }
    if (mode === 'audio' || mode === 'frames') throw new Error('audio frame detached')
    return Buffer.alloc(48000 * 8).toString('base64')
  })
  mux.mockImplementation(async (_input: unknown, _picture: string, _audio: string, movie: string) => {
    const complete = mode === 'success' || mode === 'stage'
    await writeFile(movie, complete ? 'movie with audio' : 'incomplete movie')
    if (mode === 'stage') {
      const move = vi.spyOn(fs, 'rename').mockRejectedValueOnce(Object.assign(new Error('movie locked'), { code: 'EBUSY' }))
      onTestFinished(() => { move.mockRestore() })
    }
    if (mode === 'cancel') controller.abort()
    if (!complete) throw Object.assign(new Error('mux disk full'), { code: 'ENOSPC' })
  })
  const id = { documentId: 'doc', epoch: 'epoch', revision: 1 }
  const host = { registry: { get: () => ({ drain: async () => ({
    ...id, binding: { kind: 'file', path: join(root, 'lesson.html'), bindingVersion: 1 },
    model: { kind: 'text', resources: {} },
  }) }) } } as unknown as DocumentHostService
  const exported = exportVideo({} as BrowserWindow, host, { ...id, bindingVersion: 1, requestId: 'video',
    format: 'webm', mode: mode === 'frames' ? 'frames' : 'realtime', width: 320, height: 180, fps: 24, duration: 1, audio: true }, controller, () => {})
  if (mode === 'success') await expect(exported).resolves.toMatchObject({ path: file })
  else if (mode === 'cancel') await expect(exported).resolves.toBeNull()
  else if (mode === 'audio' || mode === 'mux' || mode === 'stage') {
    const failure = await exported.catch(reason => reason)
    const error = normalizeDesktopError(failure, { code: 'VIDEO_EXPORT_FAILED', title: '', message: '', suggestion: '' })
    const recovery = mode === 'stage' ? join(dirname(footage), 'movie.webm') : footage
    expect(await readFile(recovery, 'utf8')).toBe(mode === 'stage' ? 'movie with audio' : 'silent video')
    expect(error.message).toContain({ audio: 'audio frame detached', mux: 'mux disk full', stage: 'movie locked' }[mode])
    expect(error.suggestion.includes('无声')).toBe(mode !== 'stage')
    expect(error.suggestion).toContain(recovery)
    expect(await readdir(dirname(footage))).toEqual([basename(recovery)])
  } else await expect(exported).rejects.toThrow(mode === 'frames' ? 'audio frame detached' : 'picture incomplete')
  expect(await readFile(file, 'utf8')).toBe(mode === 'success' ? 'movie with audio' : 'previous')
  if (!['audio', 'mux', 'stage'].includes(mode)) expect(await readdir(root)).toEqual(['take.webm'])
})
