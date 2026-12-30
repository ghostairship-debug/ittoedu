// @vitest-environment node
import { promises as fs } from 'node:fs'
import { mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { exportVideo } from '../../src/main/workbench/video/exportVideo'

// Only the native picker, window and codec are simulated. Exercise the real
// publication path after a competing writer has had time to finish.
const { picker, encode } = vi.hoisted(() => ({ picker: vi.fn(), encode: vi.fn() }))
vi.mock('electron', () => ({
  dialog: { showSaveDialog: picker },
  screen: { getPrimaryDisplay: () => ({ scaleFactor: 1 }) },
}))
vi.mock('../../src/main/workbench/video/videoEncoder', () => ({ encodeVideo: encode }))
vi.mock('../../src/main/workbench/video/videoSource', () => ({
  withVideoSource: (_host: unknown, _doc: unknown, _options: unknown, use: (...args: unknown[]) => Promise<unknown>) => {
    const noop = () => {}
    return use({ removeMenu: noop, setResizable: noop, setContentSize: noop, center: noop, once: noop, removeListener: noop,
      isDestroyed: () => false, destroy: noop, webContents: { debugger: { attach: noop, sendCommand: noop } } }, noop, [])
  },
}))

it.each(['new', 'overwrite', 'appeared', 'edited', 'replaced', 'cancel', 'unknown'])('publishes only to the selected video target (%s)', async mode => {
  const root = await mkdtemp(join(tmpdir(), 'video-publication-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'lesson.mp4')
  if (mode !== 'new' && mode !== 'appeared' && mode !== 'unknown') await writeFile(file, 'original')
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
    if (mode === 'appeared') await writeFile(file, 'other', { flag: 'wx' })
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
    format: 'mp4', mode: 'frames', width: 320, height: 180, fps: 24, duration: 1, audio: false }, controller, () => {})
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
