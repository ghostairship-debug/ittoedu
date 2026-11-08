// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { tryNativeWordPreview } from '../../src/main/workbench/office/nativeWordPreview'
import type { WordPreviewConversionInput } from '../../src/main/workbench/office/WordPreviewService'
import type { runPythonProcess } from '../../src/main/workbench/compute/nativePythonProcess'

const roots: string[] = []
const success = { code: 0, stdout: '', stderr: '' }
const owner = { pid: 7007, startedTicks: '638980000000000000', confirmed: true }
const argument = (args: readonly string[], name: string) => args[args.indexOf('-' + name) + 1]!
async function fixture(signal?: AbortSignal): Promise<WordPreviewConversionInput> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'native-word-preview-unit-')); roots.push(directory)
  const sourcePath = path.join(directory, 'snapshot.docx'), outputDirectory = path.join(directory, 'out'), profileDirectory = path.join(directory, 'profile')
  await fs.mkdir(outputDirectory); await fs.mkdir(profileDirectory); await fs.writeFile(sourcePath, 'unchanged author snapshot')
  return { sourcePath, outputDirectory, profileDirectory, signal }
}
async function state(args: readonly string[], value: unknown) { await fs.writeFile(argument(args, 'StateFile'), JSON.stringify(value)) }
async function cleaned(args: readonly string[]) { await fs.writeFile(argument(args, 'CleanupFile'), JSON.stringify({ settled: true, pid: owner.pid })); return success }
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(roots.splice(0).map(directory => fs.rm(directory, { recursive: true, force: true }))) })

describe.runIf(process.platform === 'win32')('optional native Word preview process boundary', () => {
  it('returns null only on recorded registration/activation unavailability, without changing the source', async () => {
    const input = await fixture(), calls: string[] = []
    const run: typeof runPythonProcess = async (_executable, args) => {
      calls.push(argument(args, 'Mode'))
      await state(args, { status: 'unavailable', priorPids: [99], settled: true, reason: 'Word.Application could not be activated.' })
      return success
    }
    expect(await tryNativeWordPreview(input, { run })).toBeNull()
    expect(calls).toEqual(['Convert'])
    expect(await fs.readFile(input.sourcePath, 'utf8')).toBe('unchanged author snapshot')
  })

  it('returns the actual Word version only after its new owned process is settled and the PDF exists', async () => {
    const input = await fixture(), calls: string[] = []
    const run: typeof runPythonProcess = async (_executable, args) => {
      calls.push(argument(args, 'Mode'))
      expect(argument(args, 'SourceFile')).toBe(input.sourcePath)
      expect(argument(args, 'OutputFile')).toBe(path.join(input.outputDirectory, 'document.pdf'))
      expect(argument(args, 'BootstrapFile')).not.toBe(input.sourcePath)
      await state(args, { status: 'converted', priorPids: [99], owner, settled: true, version: '16.0' })
      await fs.writeFile(argument(args, 'OutputFile'), '%PDF-owned result')
      return success
    }
    expect(await tryNativeWordPreview(input, { run })).toEqual({ engine: { name: 'Microsoft Word', version: '16.0' } })
    expect(calls).toEqual(['Convert'])
    expect(await fs.readFile(input.sourcePath, 'utf8')).toBe('unchanged author snapshot')
  })

  it('settles an already activated Word after a wrapper failure and rejects instead of returning fallback success', async () => {
    const input = await fixture(), calls: string[] = []; let cleanupSettled = false
    const run: typeof runPythonProcess = async (_executable, args) => {
      calls.push(argument(args, 'Mode'))
      if (argument(args, 'Mode') === 'Cleanup') { const result = await cleaned(args); cleanupSettled = true; return result }
      await state(args, { status: 'failed', priorPids: [99], owner, settled: false, version: '16.0' })
      throw new Error('PowerShell transport failed after Word activated')
    }
    await expect(tryNativeWordPreview(input, { run })).rejects.toMatchObject({ name: 'WordPreviewError', code: 'conversion' })
    expect(calls).toEqual(['Convert', 'Cleanup']); expect(cleanupSettled).toBe(true)
  })

  it('never requests cleanup for a PID that was already a user Word process', async () => {
    const input = await fixture(), calls: string[] = []
    const run: typeof runPythonProcess = async (_executable, args) => {
      calls.push(argument(args, 'Mode'))
      await state(args, { status: 'failed', priorPids: [owner.pid], owner, settled: false, reason: 'Not an isolated Word instance' })
      return success
    }
    await expect(tryNativeWordPreview(input, { run })).rejects.toMatchObject({ code: 'conversion' })
    expect(calls).toEqual(['Convert'])
  })

  it('cleans the attributed DCOM Word before aborting PowerShell, waits for both, and preserves the cancellation reason', async () => {
    const controller = new AbortController(), input = await fixture(controller.signal), calls: string[] = []
    let ready!: () => void; const active = new Promise<void>(resolve => { ready = resolve })
    let cleanupSettled = false, powershellSettled = false
    const reason = new Error('cancel this preview')
    const run: typeof runPythonProcess = async (_executable, args, options) => {
      const mode = argument(args, 'Mode'); calls.push(mode)
      if (mode === 'Cleanup') { const result = await cleaned(args); cleanupSettled = true; return result }
      await state(args, { status: 'running', priorPids: [99], owner, settled: false })
      ready()
      return new Promise((_resolve, reject) => options!.signal!.addEventListener('abort', () => {
        expect(cleanupSettled).toBe(true)
        setTimeout(() => { powershellSettled = true; reject(options!.signal!.reason) }, 15)
      }, { once: true }))
    }
    const pending = tryNativeWordPreview(input, { run })
    const rejected = expect(pending).rejects.toBe(reason)
    await active; controller.abort(reason); await rejected
    expect(cleanupSettled && powershellSettled).toBe(true)
    expect(calls).toEqual(['Convert', 'Cleanup'])
  })

  it('does not kill PowerShell during un-attributed COM activation, then cleans only the subsequently confirmed owner', async () => {
    const controller = new AbortController(), input = await fixture(controller.signal), calls: string[] = []
    let ready!: () => void, publishOwner!: () => Promise<void>, mainSignal: AbortSignal | undefined
    const active = new Promise<void>(resolve => { ready = resolve }), reason = new Error('cancel during activation')
    const run: typeof runPythonProcess = async (_executable, args, options) => {
      const mode = argument(args, 'Mode'); calls.push(mode)
      if (mode === 'Cleanup') return cleaned(args)
      mainSignal = options!.signal
      await state(args, { status: 'running', priorPids: [99], settled: false })
      publishOwner = () => state(args, { status: 'running', priorPids: [99], owner, settled: false })
      ready()
      return new Promise((_resolve, reject) => options!.signal!.addEventListener('abort', () => reject(options!.signal!.reason), { once: true }))
    }
    const pending = tryNativeWordPreview(input, { run }), rejected = expect(pending).rejects.toBe(reason)
    await active; controller.abort(reason)
    await new Promise(resolve => setTimeout(resolve, 80))
    expect(mainSignal!.aborted).toBe(false); expect(calls).toEqual(['Convert'])
    await publishOwner(); await rejected
    expect(calls).toEqual(['Convert', 'Cleanup']); expect(mainSignal!.aborted).toBe(true)
  })

  it('settles Word and PowerShell before rejecting cancellation even when the cancellation marker cannot be written', async () => {
    const controller = new AbortController(), input = await fixture(controller.signal), calls: string[] = [], logs: string[] = []
    const originalWrite = fs.writeFile.bind(fs), markerError = new Error('marker disk write failed')
    vi.spyOn(fs, 'writeFile').mockImplementation(async (file, data, options) => {
      if (typeof file === 'string' && path.basename(file) === 'cancel') throw markerError
      await originalWrite(file, data, options)
    })
    let ready!: () => void; const active = new Promise<void>(resolve => { ready = resolve })
    let cleanupSettled = false, powershellSettled = false
    const reason = new Error('original preview cancellation')
    const run: typeof runPythonProcess = async (_executable, args, options) => {
      const mode = argument(args, 'Mode'); calls.push(mode)
      if (mode === 'Cleanup') { const result = await cleaned(args); cleanupSettled = true; return result }
      await state(args, { status: 'running', priorPids: [99], owner, settled: false })
      ready()
      return new Promise((_resolve, reject) => options!.signal!.addEventListener('abort', () => {
        expect(cleanupSettled).toBe(true)
        setTimeout(() => { powershellSettled = true; reject(options!.signal!.reason) }, 15)
      }, { once: true }))
    }
    const pending = tryNativeWordPreview(input, { run, log: line => logs.push(line) })
    const rejected = expect(pending).rejects.toBe(reason)
    await active; controller.abort(reason); await rejected
    expect(cleanupSettled && powershellSettled).toBe(true)
    expect(calls).toEqual(['Convert', 'Cleanup'])
    expect(logs.some(line => line.includes('cancellation marker could not be written'))).toBe(true)
  })

  it('serializes native lifecycles, immediately cancels a queued caller, and releases the next activation only after active Word and PowerShell settle', async () => {
    const activeController = new AbortController(), queuedController = new AbortController()
    const first = await fixture(activeController.signal), cancelled = await fixture(queuedController.signal), next = await fixture()
    const convertedSources: string[] = [], firstReason = new Error('cancel active preview'), queuedReason = new Error('cancel queued preview')
    let firstReady!: () => void, cleanupReady!: () => void, releaseCleanup!: () => void, psStopping!: () => void, releasePs!: () => void
    const active = new Promise<void>(resolve => { firstReady = resolve })
    const cleanupStarted = new Promise<void>(resolve => { cleanupReady = resolve })
    const cleanupRelease = new Promise<void>(resolve => { releaseCleanup = resolve })
    const powershellStopping = new Promise<void>(resolve => { psStopping = resolve })
    const powershellRelease = new Promise<void>(resolve => { releasePs = resolve })
    const run: typeof runPythonProcess = async (_executable, args, options) => {
      if (argument(args, 'Mode') === 'Cleanup') { cleanupReady(); await cleanupRelease; return cleaned(args) }
      convertedSources.push(argument(args, 'SourceFile'))
      if (convertedSources.length > 1) {
        await state(args, { status: 'unavailable', priorPids: [], settled: true }); return success
      }
      await state(args, { status: 'running', priorPids: [99], owner, settled: false }); firstReady()
      return new Promise((_resolve, reject) => options!.signal!.addEventListener('abort', () => {
        psStopping(); void powershellRelease.then(() => reject(options!.signal!.reason))
      }, { once: true }))
    }
    const firstPending = tryNativeWordPreview(first, { run }), firstRejected = expect(firstPending).rejects.toBe(firstReason)
    await active
    const cancelledPending = tryNativeWordPreview(cancelled, { run }), queuedRejected = expect(cancelledPending).rejects.toBe(queuedReason)
    const nextPending = tryNativeWordPreview(next, { run })
    queuedController.abort(queuedReason); await queuedRejected
    expect(convertedSources).toEqual([first.sourcePath])
    activeController.abort(firstReason); await cleanupStarted
    expect(convertedSources).toEqual([first.sourcePath])
    releaseCleanup(); await powershellStopping
    expect(convertedSources).toEqual([first.sourcePath])
    releasePs(); await firstRejected
    expect(await nextPending).toBeNull()
    expect(convertedSources).toEqual([first.sourcePath, next.sourcePath])
  })
})
