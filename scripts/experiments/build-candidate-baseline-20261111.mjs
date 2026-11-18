import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

const revision = '1aa5be3e', output = path.resolve('output/creation-remediation-20261111/performance')
const frozen = new Set(['src/main/workbench/delegation/DelegationJobService.ts',
  'src/main/workbench/delegation/delegationArtifactClosure.ts', 'src/main/workbench/projectFiles/componentSourceClosure.ts',
  'src/main/workbench/htmlImport/extractHtmlResources.ts'])
const hashes = [], hash = text => createHash('sha256').update(text).digest('hex')
const patchOnce = (text, before, after) => {
  if (text.indexOf(before) < 0 || text.indexOf(before) !== text.lastIndexOf(before)) throw new Error('Baseline instrumentation target not unique: ' + before)
  return text.replace(before, after)
}
await fs.mkdir(output, { recursive: true })
await build({ entryPoints: ['src/main/workbench/delegation/DelegationJobService.ts'], bundle: true,
  platform: 'node', format: 'cjs', target: 'node22', packages: 'external', outfile: path.join(output, 'baseline-service.cjs'),
  plugins: [{ name: 'frozen-baseline-observation-only', setup(build) {
    build.onLoad({ filter: /\.ts$/ }, async args => {
      const name = path.relative(process.cwd(), args.path).replaceAll(path.sep, '/')
      if (!frozen.has(name)) return undefined
      const original = execFileSync('git', ['show', `${revision}:${name}`], { encoding: 'utf8' })
      let contents = original
      if (name.endsWith('componentSourceClosure.ts')) contents = patchOnce(contents,
        'async function analyzeSource(text: string, loader: Loader): Promise<SourceAnalysis | undefined> {',
        'async function analyzeSource(text: string, loader: Loader): Promise<SourceAnalysis | undefined> {\n  const counts = (globalThis as any).__guolingSnapshotParseCounts; if (counts) counts.moduleEntryParses++')
      if (name.endsWith('extractHtmlResources.ts')) {
        contents = patchOnce(contents, "root = parse(code, { ecmaVersion: 'latest', sourceType, allowHashBang: true }) as unknown as Node",
          "const counts = (globalThis as any).__guolingSnapshotParseCounts; if (counts) counts.mediaEntryParses++;\n    root = parse(code, { ecmaVersion: 'latest', sourceType, allowHashBang: true }) as unknown as Node")
        contents = patchOnce(contents, 'const closureProof = analyzeJavaScriptClosure(root, inertPolyfills)',
          'const counts = (globalThis as any).__guolingSnapshotParseCounts; if (counts) counts.mediaProofCalls++;\n  const closureProof = analyzeJavaScriptClosure(root, inertPolyfills)')
        contents = patchOnce(contents, "try { parse(result, { ecmaVersion: 'latest', sourceType, allowHashBang: true }) } catch (error) {",
          "try { const counts = (globalThis as any).__guolingSnapshotParseCounts; if (counts) counts.mediaValidationParses++; parse(result, { ecmaVersion: 'latest', sourceType, allowHashBang: true }) } catch (error) {")
      }
      hashes.push({ path: name, revision, originalSha256: hash(original), observedSha256: hash(contents) })
      return { contents, loader: 'ts', resolveDir: path.dirname(args.path) }
    })
  } }] })
const artifact = path.join(output, 'baseline-service.cjs')
await fs.writeFile(path.join(output, 'baseline-source.json'), JSON.stringify({ revision, files: hashes, artifact,
  bundleSha256: hash(await fs.readFile(artifact)), changes: 'Only four integer observation counters; no physical deduplication, AST cache, reordered work, model or writer. Other imported dependencies are bundled from this checkout.' }, null, 2))
process.stdout.write(JSON.stringify({ artifact, frozenFiles: hashes.length }) + '\n')
