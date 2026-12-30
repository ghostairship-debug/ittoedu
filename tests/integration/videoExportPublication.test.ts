// @vitest-environment node
import { promises as fs } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { exportVideo } from '../../src/main/workbench/video/exportVideo'

// Only the native picker, window and codec are simulated. Exercise the real
// publication path after a competing writer has had time to finish.
const { picker, encode } = vi.hoisted(() => ({ picker: vi.fn(), encode: vi.fn() }))
vi.mock('electron', () => ({
  dialog: { showSaveDialog: picker },
  screen: { getPrimaryDisplay: () => ({ scaleFactor: 1, workAreaSize: { width: 1280, height: 720 } }) },
}))
vi.mock('../../src/main/workbench/video/videoEncoder', () => ({ encodeVideo: encode }))
vi.mock('../../src/main/workbench/video/videoSource', () => ({
  withVideoSource: (_host: unknown, _doc: unknown, _options: unknown, use: (...args: unknown[]) => Promise<unknown>) => {
    const noop = () => {}
    return use({ removeMenu: noop, setResizable: noop, setContentSize: noop, center: noop, once: noop, removeListener: noop,
      isDestroyed: () => false, destroy: noop, webContents: { debugger: { attach: noop, sendCommand: noop } } }, noop, [])
  },
}))

it.each(['new', 'overwrite', 'appeared', 'edited', 'replaced', 'cancel', 'unknown',
  'live-new', 'live-moved', 'live-directory', 'live-busy', 'live-stage'])('protects the selected video target (%s)', async mode => {
  const root = await mkdtemp(join(tmpdir(), 'video-publication-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'lesson.mp4')
  const live = mode.startsWith('live-')
  if (!['new', 'appeared', 'unknown', 'live-new'].includes(mode)) await writeFile(file, 'original')
  picker.mockResolvedValueOnce({ canceled: false, filePath: file })
  const controller = new AbortController()
  if (mode === 'unknown') {
    const publish = vi.spyOn(fs, 'link').mockImplementationOnce(async () => {
      controller.abort()
      throw Object.assign(new Error('unknown publication'), { code: 'EIO' })
    })
    onTestFinished(() => { publish.mockRestore() })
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
    if (mode === 'edited') await writeFile(file, 'new edit')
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
  if (mode === 'unknown') {
    await expect(exported).rejects.toThrow(/未能确认/)
    const files = await readdir(root)
    expect(files).toEqual([expect.stringMatching(/\.tmp$/)])
    expect(await readFile(join(root, files[0]!), 'utf8')).toBe('movie')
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
