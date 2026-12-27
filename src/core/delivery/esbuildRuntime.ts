import { promises as fs } from 'node:fs'
import { createRequire } from 'node:module'
import { csvRecords, sheetRecords } from '../office/csvRecords'

const localRequire = createRequire(__filename)
let loaded: Promise<typeof import('esbuild')> | undefined

/** Native spawn receives an OS path, never an Electron ASAR virtual path. */
export async function loadRuntimeEsbuild(): Promise<typeof import('esbuild')> {
  if (!loaded) loaded = (async () => {
    const packageName = `@esbuild/${process.platform}-${process.arch}`
    const relative = process.platform === 'win32' ? 'esbuild.exe' : 'bin/esbuild'
    const resolved = localRequire.resolve(`${packageName}/${relative}`)
    const unpacked = resolved.replace(/([\\/])app\.asar([\\/])/i, '$1app.asar.unpacked$2')
    process.env.ESBUILD_BINARY_PATH = await fs.realpath(unpacked)
    return import('esbuild')
  })().catch(error => { loaded = undefined; throw error })
  return loaded
}

/** Match module source extensions without allowing file or process loaders. */
export function sourceLoader(path: string) {
  const ext = path.split(/[?#]/, 1)[0].split('.').pop()?.toLowerCase()
  if (ext === 'mjs' || ext === 'cjs') return 'js'
  if (ext === 'mts' || ext === 'cts') return 'ts'
  if (ext === 'js' || ext === 'ts' || ext === 'jsx' || ext === 'tsx' || ext === 'json' || ext === 'css') return ext
}

/** Only a real module import asks for records. Plain file reads and fetch
 * retain the original CSV. Compilation and reader bundling share this path. */
export async function csvModule(source: string) {
  return { loader: 'json' as const, contents: JSON.stringify(sheetRecords(await csvRecords(source))) }
}
