import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { loadRuntimeEsbuild } from '../../../core/delivery/esbuildRuntime'

/** Electron ships the bundled browser ESM. Source runs use the same installed
 * package, without consulting the author's project or writing build output. */
export async function threeModule() {
  if (__filename.endsWith('.js')) return readFile(join(__dirname, 'three.module.js'))
  const root = resolve(__dirname, '../../../..')
  const { build } = await loadRuntimeEsbuild()
  const license = await readFile(join(root, 'node_modules/three/LICENSE'), 'utf8')
  const result = await build({ absWorkingDir: root, entryPoints: ['three'], bundle: true, platform: 'browser',
    format: 'esm', target: 'es2022', minify: true, charset: 'utf8', write: false,
    banner: { js: '/*!\n' + license + '\n*/' } })
  return Buffer.from(result.outputFiles[0].contents)
}
