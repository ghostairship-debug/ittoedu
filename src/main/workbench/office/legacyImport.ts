import { promises as fs } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { runPythonProcess } from '../compute/nativePythonProcess'
import { tryNativeWordPreview } from './nativeWordPreview'
import { PREVIEW_PROFILE, type WordLayoutRuntime } from './WordLayoutRuntime'

type Format = 'doc' | 'ppt'
const filters = { doc: 'docx:Office Open XML Text', ppt: 'pptx:Impress MS PowerPoint 2007 XML' }
const magic = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]

/** Receives only a picker/authorized workspace path. Never runs a converter on the original.
 * Temporary OOXML goes to the existing document parser, never to a writable file binding. */
export async function convertLegacyOffice(source: string, format: Format, temporaryRoot: string,
  runtime: Pick<WordLayoutRuntime, 'ensure'>, signal: AbortSignal,
  options: { run?: typeof runPythonProcess; native?: boolean } = {}): Promise<Uint8Array> {
  signal.throwIfAborted()
  if (path.extname(source).toLowerCase() !== '.' + format) throw new Error('旧版 Office 文件扩展名不匹配')
  const bytes = await fs.readFile(source, { signal })
  if (bytes.length < 512 || !magic.every((value, index) => bytes[index] === value))
    throw new Error('此文件不是 Office 97–2003 二进制文档，请在原应用中另存为新版格式。')
  await fs.mkdir(temporaryRoot, { recursive: true })
  const directory = await fs.mkdtemp(path.join(temporaryRoot, 'legacy-'))
  const sourcePath = path.join(directory, 'document.' + format)
  const outputDirectory = path.join(directory, 'output'), profileDirectory = path.join(directory, 'profile')
  const output = path.join(outputDirectory, 'document.' + format + 'x')
  try {
    await fs.writeFile(sourcePath, bytes, { flag: 'wx', signal })
    await fs.mkdir(outputDirectory)
    const converted = format === 'doc' && options.native !== false
      && await tryNativeWordPreview({ sourcePath, outputDirectory, profileDirectory, signal }, { format: 'docx' })
    if (!converted) {
      const { executable } = await runtime.ensure(signal)
      await fs.mkdir(path.join(profileDirectory, 'user'), { recursive: true })
      await fs.writeFile(path.join(profileDirectory, 'user', 'registrymodifications.xcu'), PREVIEW_PROFILE)
      const result = await (options.run ?? runPythonProcess)(executable, [
        '-env:UserInstallation=' + pathToFileURL(profileDirectory).href,
        '--headless', '--nologo', '--nodefault', '--norestore', '--convert-to', filters[format],
        '--outdir', outputDirectory, sourcePath,
      ], { cwd: outputDirectory, signal })
      signal.throwIfAborted()
      if (result.code !== 0) throw new Error('旧版文档转换失败，请检查原件能否正常打开。')
    }
    const file = await fs.readFile(output, { signal }).catch(() => undefined)
    signal.throwIfAborted()
    if (!file || file[0] !== 0x50 || file[1] !== 0x4b)
      throw new Error('未生成可读取的 Office 副本，请检查密码保护、格式和文件完整性。')
    return new Uint8Array(file.buffer, file.byteOffset, file.byteLength)
  } finally {
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 })
  }
}
