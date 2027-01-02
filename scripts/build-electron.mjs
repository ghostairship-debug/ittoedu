import { spawn, execFileSync } from 'node:child_process'
import { build } from 'esbuild'
import { existsSync, lstatSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { writePixabayDefaultKey } from './build-pixabay-default-key.mjs'

const workspace = realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'))
const output = path.resolve(workspace, 'dist-electron')
const compiler = path.join(workspace, 'node_modules', 'typescript', 'bin', 'tsc')

// Only the compiler's fixed generated directory may be removed. A junction or
// symlink must not redirect the cleanup outside this checkout.
if (path.relative(workspace, output) !== 'dist-electron' ||
    path.basename(output) !== 'dist-electron') {
  throw new Error(`Unexpected Electron build output: ${output}`)
}
if (!existsSync(compiler)) throw new Error(`TypeScript compiler missing: ${compiler}`)
const outputEntry = lstatSync(output, { throwIfNoEntry: false })
if (outputEntry) {
  const info = outputEntry
  if (!info.isDirectory() || info.isSymbolicLink() || realpathSync(output) !== output) {
    throw new Error(`Electron build output is not the expected ordinary directory: ${output}`)
  }
  rmSync(output, { recursive: true, force: true })
}

const child = spawn(process.execPath, [compiler, '-p', 'tsconfig.electron.json'], {
  cwd: workspace,
  stdio: 'inherit',
  windowsHide: true,
})
child.on('error', (error) => {
  console.error(error)
  process.exitCode = 1
})
child.on('exit', async (code) => {
  process.exitCode = code ?? 1
  if (code === 0) {
    try {
      // Standalone HTML embeds selected playback functions via toString().
      // Compact our module once, before a document is ever opened or saved.
      const playback = path.join(output, 'shared', 'html', 'preview', 'authoringDom.js')
      await build({
        entryPoints: [playback], outfile: playback, allowOverwrite: true,
        platform: 'node', target: 'es2022', minify: true, charset: 'utf8', sourcemap: 'linked',
      })
      // One lazy CommonJS module keeps the graph and saver on the same runtime
      // without opening hundreds of dependency files on the first turn.
      const graph = path.join('main', 'workbench', 'execution', 'langGraphRuntime')
      await build({
        entryPoints: [path.join(workspace, 'src', graph + '.ts')], outfile: path.join(output, graph + '.js'),
        bundle: true, platform: 'node', format: 'cjs', target: 'es2022', external: ['zod'],
        minifySyntax: true, minifyWhitespace: true, keepNames: true, legalComments: 'eof', sourcemap: 'linked',
      })
      // Pi only exports ESM. Keep the lazy import across NodeNext and packaged Electron.
      const pi = path.join('main', 'workbench', 'execution', 'thin', 'piRuntime')
      await build({
        entryPoints: [path.join(workspace, 'src', pi + '.mts')], outfile: path.join(output, pi + '.mjs'),
        bundle: true, platform: 'node', format: 'esm', target: 'es2022', legalComments: 'eof',
        banner: { js: "import { createRequire as piRequire } from 'node:module'; const require = piRequire(import.meta.url)" },
      })
      // Ship one self-contained ESM, including the core module and its license.
      // Standalone pages opt into it via a normal, unbound import from "three".
      await build({
        absWorkingDir: workspace, entryPoints: ['three'], bundle: true, platform: 'browser', format: 'esm',
        target: 'es2022', minify: true, charset: 'utf8',
        banner: { js: '/*!\n' + readFileSync(path.join(workspace, 'node_modules/three/LICENSE'), 'utf8') + '\n*/' },
        outfile: path.join(output, 'main/workbench/htmlImport/three.module.js'),
      })
      writeFileSync(path.join(output, 'main/workbench/htmlImport/three.version'),
        JSON.parse(readFileSync(path.join(workspace, 'node_modules/three/package.json'), 'utf8')).version)
      await writePixabayDefaultKey(output)
      const builtAt = new Date().toISOString()
      let revision = 'unversioned'
      try { revision = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: workspace, windowsHide: true, encoding: 'utf8' }).trim() } catch { /* Building a source archive is supported. */ }
      writeFileSync(path.join(output, 'main', 'build-info.json'), JSON.stringify({ buildId: `${builtAt.replace(/[:.]/g, '-')}-${revision}`, builtAt, revision }))
    }
    catch (error) { console.error('Electron post-build failed', error); process.exitCode = 1 }
  }
})
