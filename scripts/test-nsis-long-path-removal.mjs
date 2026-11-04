// Default: compile only. A coordinator may run the registry-free native fixture
// with --execute --lane-approved, through execution-checkpoint.mjs.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const flags = new Set(process.argv.slice(2))
assert([...flags].every(flag => ['--execute', '--lane-approved'].includes(flag)), 'Unknown argument')
const execute = flags.has('--execute')
assert(!execute || flags.has('--lane-approved'), 'Native fixture execution requires the coordinated lane')
assert.equal(process.platform, 'win32', 'This fixture checks the Windows NSIS runtime')
const relativeResource = 'resources/reference-library/docs/creative-production/works/coffee-journey/runtime-first-system-20261025/assets/continuous-background/library_e6a82cca-55c4-48ef-a4b5-d5a845a17afb@1.0.0.h5component'
const asset = readFileSync(join(repo, relativeResource.slice('resources/reference-library/'.length)))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
assert.equal(asset.length, 3635, 'Use the actual historical resource, not a shorter stand-in')
assert.equal(sha(asset), '34685aaca57aa91d51c80b2e1de4530dd4bc50b576eb15856fab5d35a7ee5af4')

function plainAncestors(path) {
  let cursor = resolve(path)
  while (true) {
    if (existsSync(cursor)) {
      assert(!lstatSync(cursor).isSymbolicLink(), 'Fixture ancestor is a link: ' + cursor)
      assert.equal(realpathSync.native(cursor).toLowerCase(), cursor.toLowerCase(), 'Fixture ancestor is redirected: ' + cursor)
    }
    const parent = dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }
}

const base = join(repo, 'output', 'nsis-long-path-removal')
plainAncestors(base)
mkdirSync(base, { recursive: true })
const run = join(base, 'run-' + Date.now() + '-' + randomUUID().slice(0, 8))
mkdirSync(run)
const reportPath = join(run, 'receipt.json')
const token = randomUUID()
const report = { status: 'preparing', run, token, execute, resource: { relativePath: relativeResource, bytes: asset.length, sha256: sha(asset) }, checks: [] }
const save = () => writeFileSync(reportPath, JSON.stringify(report, null, 2))
save()

function native(executable, args, label, environment = {}) {
  const result = spawnSync(executable, args, { cwd: repo, env: { ...process.env, ...environment }, encoding: 'utf8', windowsHide: true, timeout: 60000 })
  appendFileSync(join(run, 'native.log'), JSON.stringify({ label, executable, args, status: result.status, error: result.error?.message }) + '\n' + (result.stdout || '') + (result.stderr || ''))
  assert.ifError(result.error)
  assert.equal(result.signal, null, label + ' was terminated')
  return result.status
}

function check(name, action) {
  action()
  report.checks.push({ name, status: 'passed' })
  save()
}

function snapshot(path) {
  const rows = []
  function walk(directory) {
    for (const name of readdirSync(directory).sort()) {
      const item = join(directory, name)
      const stat = lstatSync(item)
      const key = relative(path, item).replaceAll(sep, '/')
      if (stat.isSymbolicLink()) rows.push([key, 'link', readlinkSync(item)])
      else if (stat.isDirectory()) walk(item)
      else rows.push([key, sha(readFileSync(item))])
    }
  }
  walk(path)
  return rows
}

try {
  const cache = join(process.env.LOCALAPPDATA, 'electron-builder', 'Cache', 'nsis-3.0.4.1')
  const candidates = [cache, ...readdirSync(cache).filter(name => lstatSync(join(cache, name)).isDirectory()).map(name => join(cache, name))]
  // Match app-builder-lib/toolsets/windows.js: use Bin directly and set NSISDIR.
  const compiler = candidates.map(path => join(path, 'Bin', 'makensis.exe')).find(existsSync)
  assert(compiler, 'The already installed electron-builder NSIS 3.0.4.1 compiler is required; this script never downloads one')
  const include = join(repo, 'build', 'installer.nsh')
  const fixture = join(repo, 'tests', 'installer', 'nsisLongPathRemoval.nsi')
  const upstreamPath = join(repo, 'node_modules', 'app-builder-lib', 'templates', 'nsis', 'uninstaller.nsh')
  const upstream = readFileSync(upstreamPath, 'utf8')
  const start = upstream.indexOf('Function un.atomicRMDir')
  const end = upstream.indexOf('!ifndef UNINSTALL_SECTION_NAME')
  assert(start >= 0 && end > start, 'Review the update transaction after an electron-builder template change')
  const upstreamFunctions = join(run, 'upstream-update-functions.nsh')
  // Compile the real installed upstream functions, not a test substitute.
  writeFileSync(upstreamFunctions, upstream.slice(start, end))
  const bootstrap = join(run, 'fixture-bootstrap.exe')
  assert.equal(native(compiler, [
    '/V3', '/DFIXTURE_OUTPUT=' + bootstrap, '/DFIXTURE_TOKEN=' + token,
    '/DREMOVAL_INCLUDE=' + include, '/DUPSTREAM_FUNCTIONS=' + upstreamFunctions, fixture,
  ], 'compile', { NSISDIR: dirname(dirname(compiler)) }), 0, 'NSIS compilation failed; see native.log')
  assert(existsSync(bootstrap), 'The compiler must write the requested Unicode output path')
  report.compiler = compiler
  report.compilerSha256 = sha(readFileSync(compiler))
  report.sources = { include: sha(readFileSync(include)), fixture: sha(readFileSync(fixture)), upstream: sha(readFileSync(upstreamPath)) }
  report.status = 'compiled'
  save()
  if (!execute) {
    console.log(JSON.stringify({ status: report.status, receipt: reportPath, nativeFixturesExecuted: false }))
  } else {
    assert.equal(native(bootstrap, ['/S'], 'write-fixture-uninstaller'), 0)
    const uninstaller = join(run, 'remove-fixture.exe')
    assert(existsSync(uninstaller))
    const uninstallerHash = sha(readFileSync(uninstaller))
    function prepare(name, long = false) {
      let root = join(run, name + '-应用')
      if (long) {
        const padding = 285 - (root.length + 1 + relativeResource.length)
        assert(padding > 0 && padding < 200, 'Cannot construct the original 285-character path under this fixture directory')
        root += 'x'.repeat(padding)
      }
      assert(!existsSync(root))
      mkdirSync(root)
      writeFileSync(join(root, 'locked.txt'), 'deliberate sharing violation')
      writeFileSync(join(root, 'ordinary.txt'), 'owned fixture payload')
      copyFileSync(uninstaller, join(root, 'Uninstall fixture.exe'))
      if (long) {
        const resource = join(root, relativeResource)
        assert.equal(resource.length, 285)
        mkdirSync(dirname(resource), { recursive: true })
        writeFileSync(resource, asset)
        assert.equal(sha(readFileSync(resource)), report.resource.sha256)
      }
      return root
    }
    function remove(root, name, args = []) {
      const rel = relative(run, root)
      assert(rel && !rel.startsWith('..') && !resolve(root).startsWith('\\\\'), 'Target must stay in this fresh fixture')
      // NSIS FileRead uses ACP even in Unicode builds. Match the explicit
      // FileReadUTF16LE call so Chinese owned paths compare without loss.
      writeFileSync(join(run, token + '-' + name + '.target'), root, 'utf16le')
      const status = native(uninstaller, ['/S', '/CASE=' + name, ...args, '_?=' + root], name)
      const continued = existsSync(join(run, 'continued-' + name + '.txt'))
      return { status, continued }
    }
    check('285-character real resource and root removed', () => {
      const root = prepare('long-removal', true)
      const result = remove(root, 'long-removal')
      assert.deepEqual(result, { status: 0, continued: true })
      assert(!existsSync(root))
    })
    check('tree junction rejected before any payload or external file changes', () => {
      const root = prepare('junction-tree')
      const external = join(run, 'junction-external')
      mkdirSync(external)
      writeFileSync(join(external, 'keep.txt'), 'external sentinel')
      symlinkSync(external, join(root, 'outside'), 'junction')
      const before = snapshot(root)
      const externalBefore = snapshot(external)
      const result = remove(root, 'junction-tree')
      assert.notEqual(result.status, 0)
      assert.equal(result.continued, false)
      assert.deepEqual(snapshot(root), before)
      assert.deepEqual(snapshot(external), externalBefore)
    })
    check('ancestor junction rejected without touching the real directory', () => {
      const root = prepare('junction-ancestor')
      const alias = join(run, 'ancestor-alias')
      symlinkSync(run, alias, 'junction')
      const before = snapshot(root)
      const result = remove(join(alias, relative(run, root)), 'junction-ancestor')
      assert.notEqual(result.status, 0)
      assert.equal(result.continued, false)
      assert.deepEqual(snapshot(root), before)
    })
    check('locked-file failure retains registration continuation gate and exact retry uninstaller', () => {
      const root = prepare('locked', true)
      const result = remove(root, 'locked', ['/LOCK'])
      assert.notEqual(result.status, 0)
      assert.equal(result.continued, false)
      assert.equal(sha(readFileSync(join(root, 'Uninstall fixture.exe'))), uninstallerHash)
      assert.equal(readFileSync(join(root, 'locked.txt'), 'utf8'), 'deliberate sharing violation')
      const retried = remove(root, 'locked-retry')
      assert.deepEqual(retried, { status: 0, continued: true })
      assert(!existsSync(root))
    })
    check('long-path update rejected before the first upstream move', () => {
      const root = prepare('update-long', true)
      const before = snapshot(root)
      const result = remove(root, 'update-long', ['/UPDATE'])
      assert.notEqual(result.status, 0)
      assert.equal(result.continued, false)
      assert.deepEqual(snapshot(root), before)
      assert.match(readFileSync(join(run, 'failed-update-long.txt'), 'utf16le'), /long-path-aware rollback/)
    })
    check('ordinary update sharing violation preserves upstream rollback and retry', () => {
      const root = prepare('update-locked')
      const before = snapshot(root)
      const result = remove(root, 'update-locked', ['/UPDATE', '/LOCK'])
      assert.notEqual(result.status, 0)
      assert.equal(result.continued, false)
      assert.deepEqual(snapshot(root), before)
    })
    check('ordinary update removes payload through the upstream transaction', () => {
      const root = prepare('update-short')
      assert.deepEqual(remove(root, 'update-short', ['/UPDATE']), { status: 0, continued: true })
      assert(!existsSync(root))
    })
    report.status = 'passed'
    save()
    console.log(JSON.stringify({ status: report.status, checks: report.checks.length, receipt: reportPath, originalInstallationsTouched: false }))
  }
} catch (error) {
  report.status = 'failed'
  report.error = error?.stack || String(error)
  save()
  console.error(JSON.stringify({ status: report.status, receipt: reportPath, error: error?.message || String(error) }))
  process.exitCode = 1
}
