import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { htmlText } from '../../src/main/workbench/assetSources/licensePolicy'
import { writeVideoAudio } from '../../src/main/workbench/video/videoAudio'
import { readClipboardFileList } from '../../src/main/workbench/attachments/clipboardFileList'
import { AttachmentsDesktopService } from '../../src/main/workbench/attachments/attachmentsDesktopService'

vi.mock('electron', () => ({
  app: { isPackaged: true, getPath: () => os.tmpdir() },
  dialog: { showOpenDialog: vi.fn() },
}))

vi.mock('../../src/main/workbench/attachments/clipboardFileList', () => ({
  readClipboardFileList: vi.fn(),
}))

describe('deepAuditBatchM', () => {
  it('does not resolve prototype keys as HTML entities in htmlText', () => {
    expect(htmlText('A &constructor; &toString; &amp; B', 200)).toBe('A &constructor; &toString; & B')
  })

  it('handles unaligned base64 Buffer slices in writeVideoAudio without RangeError', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'guoling-batchm-audio-'))
    const out = path.join(dir, 'out.pcm')
    const sampleCount = 4
    const input = new Float32Array([0.25, -0.5, 0.75, -1, 0.5, 0.5, -0.25, 0.25])
    const chunk = Buffer.from(input.buffer).toString('base64')
    const rawFrom = Buffer.from
    const spy = vi.spyOn(Buffer, 'from').mockImplementation(((...args: unknown[]) => {
      if (args[0] === chunk && args[1] === 'base64') {
        const decoded = rawFrom(chunk, 'base64')
        const shifted = Buffer.allocUnsafe(decoded.length + 1)
        decoded.copy(shifted, 1)
        return shifted.subarray(1)
      }
      return (rawFrom as (...a: unknown[]) => Buffer)(...args)
    }) as typeof Buffer.from)
    try {
      const frame = {
        executeJavaScript: vi.fn(async (code: string) => code.includes('.finish(')
          ? { audio: true, warnings: [] }
          : chunk),
      }
      const plan = await writeVideoAudio([frame as never], out, sampleCount / 48_000)
      expect(plan).toEqual({ audio: true, warnings: [] })
      const bytes = await readFile(out)
      const pcm = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4)
      expect(Array.from(pcm)).toEqual(Array.from(input))
    } finally {
      spy.mockRestore()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('clears rejected clipboard-files gesture promise so subsequent retries succeed', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'guoling-batchm-attach-'))
    const service = new AttachmentsDesktopService(dir)
    const window = {
      isFocused: () => true,
      webContents: { id: 7, isDestroyed: () => false, once: vi.fn(), removeListener: vi.fn() },
    } as never
    vi.mocked(readClipboardFileList)
      .mockRejectedValueOnce(new Error('transient clipboard error'))
      .mockResolvedValueOnce(['D:/temp/demo.png'])
    try {
      const request = { type: 'clipboard-files', gestureId: '00000000-0000-4000-8000-000000000001' }
      await expect(service.operate(request, window)).rejects.toThrow('transient clipboard error')
      const files = await service.operate(request, window) as Array<{ name: string }>
      expect(files).toHaveLength(1)
      expect(files[0]!.name).toBe('demo.png')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
