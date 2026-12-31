import { spawn } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { unzipSync } from 'fflate'
import { kokoroPackages } from './KokoroManifest'

// The pinned Windows wheels contain importable files at their root. CPython's
// embedded ._pth already includes its own directory, so pip and site are unnecessary.
const assemble = `
import sys, tarfile, zipfile
model, *wheels = sys.argv[1:]
for wheel in wheels:
    with zipfile.ZipFile(wheel) as archive:
        # sherpa-onnx-core duplicates its DLLs for command-line tools.
        archive.extractall("runtime", (f for f in archive.namelist() if ".data/data/Scripts/" not in f))
import numpy, sherpa_onnx
with tarfile.open(model, "r:bz2") as archive:
    archive.extractall(filter="data")
`

/** The installer owns the verified downloads and the empty staging directory. */
export async function assembleKokoroRuntime(downloads: string, destination: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  const files = (kind: 'python' | 'wheel' | 'model') => kokoroPackages
    .filter(item => item.kind === kind).map(item => path.join(downloads, item.name))
  const runtime = path.join(destination, 'runtime')
  const python = unzipSync(await readFile(files('python')[0], { signal }))
  await mkdir(runtime, { recursive: true })
  for (const [name, bytes] of Object.entries(python)) {
    signal.throwIfAborted()
    // The embeddable ZIP is flat. All writes stay in the new runtime.
    if (name !== path.basename(name)) throw new Error('语音运行库的文件目录不符合预期。')
    await writeFile(path.join(runtime, name), bytes, { flag: 'wx', signal })
  }

  signal.throwIfAborted()
  const args = ['-I', '-B', '-X', 'utf8', '-c', assemble, files('model')[0], ...files('wheel')]
  const child = spawn(path.join(runtime, 'python.exe'), args, { cwd: destination, windowsHide: true, stdio: 'ignore' })
  const stop = () => { child.kill() }
  signal.addEventListener('abort', stop, { once: true })
  try {
    // Wait for close even when cancelled. Windows cannot move or remove a
    // directory while the Python worker still has its files open.
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
    })
    signal.throwIfAborted()
    if (code !== 0) throw new Error('无法解压或加载 Kokoro 语音包，请检查磁盘剩余空间后重试。')
  } finally { signal.removeEventListener('abort', stop) }
}
