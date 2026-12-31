// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import sharp from 'sharp'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'
import { ThinExecutionEngine } from '../../src/main/workbench/execution/thin/ThinExecutionEngine'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

it.each([
  { finish: true, missing: false }, { finish: false, missing: false }, { finish: true, missing: true },
])('delivers the requested reader screenshot to the next model call (finish: $finish, missing: $missing)', async ({ finish, missing }) => {
  const capture = await sharp({ create: { width: 48, height: 32, channels: 4, background: '#258cb4' } }).png().toBuffer()
  const seen: string[] = []
  const preview: HostToolServices['htmlActions'] = {
    execute: async (_, { documentId, epoch, revision, binding }, action) => {
      if (binding.kind !== 'file') throw Error('Expected a file')
      const { viewport } = action.input as { viewport: { width: number; height: number } }
      seen.push(basename(binding.path) + '/' + viewport.width)
      return { source: 'isolated-html-preview', identity: { documentId, epoch, revision },
        detail: 'overview', viewport, readyState: 'complete', errors: [], elements: [],
        image: { resourceId: 'reader-capture', mimeType: 'image/png', byteLength: capture.length, width: 48, height: 32 } }
    },
    readResource: async (_, id) => {
      if (missing || id !== 'reader-capture') throw Error('Capture unavailable')
      return { mimeType: 'image/png', bytes: capture }
    },
  }
  const f = await creationWorkspace(turn => turn === 1 ? [
    { name: 'write', input: { to: 'index.html', body: '<!doctype html><h1>海洋展板</h1>', offline: 'show.html', finish } },
    { name: 'run', input: { page: 'show.html', size: [600, 800] } },
  ] : '本轮已结束。', undefined, false, preview, true)
  // Advertise vision without attaching any reference image to the request.
  const start = ThinExecutionEngine.prototype.start
  const launch = vi.spyOn(ThinExecutionEngine.prototype, 'start').mockImplementationOnce(function (this: ThinExecutionEngine, input, ...rest) {
    input.selection.connection.capabilities.vision = 'supported'
    return start.call(this, input, ...rest)
  })
  onTestFinished(() => { launch.mockRestore() })
  const run = await f.send('制作海洋展板，导出 show.html 并查看 600 × 800 下的实际画面。')
  expect(await readFile(join(f.workspaceRoot, 'show.html'), 'utf8')).toContain('海洋展板')
  expect(seen).toEqual(['show.html/600'])
  expect(f.requests).toHaveLength(2)
  const image = { type: 'image_url', image_url: { url: 'data:image/png;base64,' + capture.toString('base64') } }
  const parts = f.requests[1].messages.flatMap(m => Array.isArray(m.content) ? m.content : [])
  const view = run.tools.find(t => t.call.name === 'view.observe')
  if (missing) {
    expect(view?.observationFailure?.message).toBeTruthy()
    expect(run.status).toBe('partial')
  } else {
    expect(parts).toContainEqual(expect.objectContaining({ ...image, image_url: expect.objectContaining(image.image_url) }))
    expect(view?.observationFailure).toBeUndefined()
    expect(run.status, run.remainingGoal?.join('\n')).toBe('completed')
  }
  if (finish) expect(JSON.stringify(f.requests[1].messages)).toContain('工作流回执')
})
