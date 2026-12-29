// @vitest-environment node
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { expect, it, vi } from 'vitest'
import { LocalToolRunner } from '../../src/main/workbench/delegation/LocalToolRunner'
import { WindowsCodexSandboxBoundary } from '../../src/main/workbench/delegation/WindowsCodexSandboxBoundary'

it.each([2_147_483_647, 2_147_483_648])('stops a local tool only at the full %i ms deadline', async timeoutMs => {
  vi.useFakeTimers()
  try {
    const boundary = new WindowsCodexSandboxBoundary()
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() })
    vi.spyOn(boundary, 'assertReady').mockResolvedValue(true)
    vi.spyOn(boundary, 'launchToolRestricted').mockReturnValue(child as unknown as ChildProcessWithoutNullStreams)
    const stop = vi.spyOn(boundary, 'stopRestricted').mockImplementation(async () => { child.emit('close', null); return true })
    const done = new LocalToolRunner({ boundary }).run('deadline',
      { executable: 'test', sandboxExecutable: 'test', cwd: process.cwd(), args: [], timeoutMs })
    await vi.advanceTimersByTimeAsync(1)
    expect(stop).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(timeoutMs - 2)
    expect(stop).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(stop).toHaveBeenCalledTimes(1)
    expect(await done).toMatchObject({ status: 'cancelled', reason: expect.stringContaining('时长限制') })
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})
