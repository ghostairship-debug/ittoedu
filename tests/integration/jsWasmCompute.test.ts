// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import sharp from 'sharp'
import { ComputeJobService } from '../../src/main/workbench/compute/ComputeJobService'
import { JsWasmWorkerComputeBackend } from '../../src/main/workbench/compute/JsWasmWorkerComputeBackend'
import { NativePythonComputeBackend } from '../../src/main/workbench/compute/NativePythonComputeBackend'

async function setup() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'js-compute-'))
  onTestFinished(() => fs.rm(directory, { recursive: true, force: true }))
  const native = new NativePythonComputeBackend({ directory: path.join(directory, 'python') })
  return { directory, native, service: new ComputeJobService({ directory, backend: native }) }
}

it('routes JS to a real worker, runs Wasm and reopens measured frozen artifacts', async () => {
  const { service } = await setup()
  const image = sharp({ create: { width: 7, height: 11, channels: 3, background: '#345' } })
  const bytes = Buffer.alloc(16044)
  bytes.write('RIFF'); bytes.write('WAVEfmt ', 8); bytes.writeUInt32LE(16, 16)
  bytes.writeUInt32LE(16000, 28); bytes.write('data', 36); bytes.writeUInt32LE(16000, 40)
  const names = ['a.png', 'a.jpg', 'a.webp', 'a.wav', 'a.mp3']
  const data = [await image.png().toBuffer(), await image.jpeg().toBuffer(), await image.webp().toBuffer(), bytes, Buffer.from('ID3')]
  const request = { runId: 'r', jobId: 'js', language: 'javascript' as const, inputs: names.map((name, i) => ({ name, bytes: data[i] })),
    outputNames: [...names, 'calc.wasm', 'result.txt'], code: `
      const wasm = new Uint8Array([0,97,115,109,1,0,0,0,1,5,1,96,0,1,127,3,2,1,0,7,5,1,1,102,0,0,10,6,1,4,0,65,42,11])
      const { instance } = await WebAssembly.instantiate(wasm)
      writeOutput('calc.wasm', wasm)
      writeOutput('result.txt', String(instance.exports.f()))
      for (const name of ${JSON.stringify(names)}) writeOutput(name, readInput(name))` }
  await service.start(request)
  const job = await service.wait('r', 'js', 5000)
  expect(job.status, JSON.stringify(await service.logs('r','js'))).toBe('ready')
  expect(job.artifacts.map(a => a.mimeType)).toEqual(['image/png', 'image/jpeg', 'image/webp', 'audio/wav', 'audio/mpeg', 'application/wasm', 'text/plain'])
  for (const artifact of job.artifacts.slice(0, 3)) expect(artifact).toMatchObject({ width: 7, height: 11, byteLength: expect.any(Number) })
  expect(job.artifacts[3].durationSeconds).toBe(1)
  expect(Buffer.from((await service.readArtifact('r', 'js', 'result.txt')).bytes).toString()).toBe('42')
  await expect(service.readArtifact('other', 'js', 'a.png')).rejects.toThrow()
})

const start = (code: string, timeoutMs = 3000) => new JsWasmWorkerComputeBackend().start({
  directory: '.', executionId: 'js', program: 'javascript', argv: [], code, timeoutMs,
})
it.each(["readInput('../outside')", "writeOutput('D:/workspace/a', 'x')", "writeOutput('../file', 'x')",
  "process.cwd()", "require('fs')", "fetch('data:,local')", "await import('node:fs')", "new WebSocket('')",
  "new XMLHttpRequest()"])('rejects unavailable capability %s', async code => {
  const result = await (await start(code)).done
  expect(result.exitCode, result.stderr).toBe(1)
  expect(result.outputs).toBeUndefined()
})
it('hard stops a busy worker on timeout and cancellation', async () => {
  expect(await (await start('while(true){}', 150)).done).toMatchObject({ timedOut: true, stderr: expect.stringContaining('超时') })
  const running = await start('for(;;){}')
  await running.cancel()
  expect(await running.done).toMatchObject({ cancelled: true })
})

it('refuses to write through an output junction', async () => {
  const { directory, service } = await setup()
  const outside = path.join(directory, 'other')
  await fs.mkdir(outside)
  await service.start({ language: 'javascript', jobId: 'link', runId: 'r',
    code: "const until=Date.now()+400;while(Date.now()<until){} writeOutput('dir/file.txt','no')" })
  const root = (await fs.readdir(directory)).find(name => name !== 'other')!
  await fs.symlink(outside, path.join(directory, root, 'output', 'dir'), 'junction')
  expect((await service.wait('r', 'link', 5000)).status).toBe('failed')
  expect(await fs.readdir(outside)).toEqual([])
})
