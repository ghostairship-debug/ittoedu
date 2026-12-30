import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export async function sourceLaunchFingerprint(root, entries) {
  return sourceLaunchFacts(root).fingerprint(entries)
}
function sourceLaunchFacts(root) {
  const facts = new Map()
  const read = relative => {
    let pending = facts.get(relative)
    if (!pending) { pending = scan(relative); facts.set(relative, pending) }
    return pending
  }
  const scan = async relative => {
    const filename = path.join(root, relative)
    let stat
    try { stat = await fs.stat(filename, { bigint: true }) }
    catch (error) { if (error.code === 'ENOENT') return { present: false, records: [[relative, 'missing']] }; throw error }
    if (stat.isDirectory()) {
      const children = []
      for (const name of (await fs.readdir(filename)).sort()) children.push(await read(path.join(relative, name)))
      return { present: true, records: children.flatMap(child => child.records) }
    }
    return { present: true, records: [[relative, String(stat.size), String(stat.mtimeNs), String(stat.ctimeNs)]] }
  }
  return {
    async fingerprint(entries) {
      const snapshots = await Promise.all(entries.map(entry => read(path.normalize(entry))))
      const records = snapshots.flatMap(item => item.records)
      return createHash('sha256').update(JSON.stringify(records)).digest('hex')
    },
    async present(entries) { return (await Promise.all(entries.map(entry => read(path.normalize(entry))))).every(item => item.present) },
    invalidate(entries) {
      const roots = entries.map(entry => path.normalize(entry))
      for (const key of facts.keys()) if (roots.some(root => key === root || key.startsWith(root + path.sep) || root.startsWith(key + path.sep))) facts.delete(key)
    },
  }
}

// A previous npm ci may include packages no longer used by this checkout.
// Compare the remaining requirements only when the lock or installation changes.
async function checkInstallation(root, lockSource) {
  const required = JSON.parse(lockSource).packages
  async function readManifest(filename) {
    try { return JSON.parse(await fs.readFile(path.join(root, filename), 'utf8')) }
    catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
    }
  }
  const installed = (await readManifest('node_modules/.package-lock.json'))?.packages
  const mismatches = await Promise.all(Object.entries(required).map(async ([directory, entry]) => {
    if (!directory) return
    // npm marks native backends as optional. Windows needs its matching
    // binaries. Linux locks can list mutually exclusive glibc and musl builds.
    const windowsBinary = process.platform === 'win32' && entry.os?.includes('win32') && entry.cpu?.includes(process.arch)
    if (entry.optional && !windowsBinary) return
    const recorded = installed?.[directory]
    if (installed && (recorded?.version !== entry.version || entry.integrity && recorded.integrity !== entry.integrity)) return directory
    if ((await readManifest(path.join(directory, 'package.json')))?.version !== entry.version) return directory
  }))
  const missing = mismatches.find(Boolean)
  if (missing) throw new Error(`依赖 ${missing} 与当前依赖锁不符，请先执行 npm ci 后重试。安装完成会自动重建，无需删除启动索引。`)
}

export async function prepareSourceLaunch(root = repository, run = runScript, targets = ['renderer', 'electron', 'clipboard', 'publish']) {
  const filename = path.join(root, 'output/source-launch-state.json')
  const lockSource = await fs.readFile(path.join(root, 'package-lock.json'), 'utf8')
  const lock = createHash('sha256').update(lockSource).digest('hex')
  const facts = sourceLaunchFacts(root)
  const installation = await facts.fingerprint(['node_modules/.package-lock.json'])
  let previous = {}
  try { previous = JSON.parse(await fs.readFile(filename, 'utf8')) } catch (error) { if (error.code !== 'ENOENT') console.warn('启动构建索引不可读，将重新核对构建') }
  if (previous.lock !== lock || previous.installation !== installation) await checkInstallation(root, lockSource)
  const shared = ['src/shared', 'src/core', 'scripts/prepare-source-launch.mjs', 'package.json', 'package-lock.json', 'node_modules/.package-lock.json']
  const rendererHtml = (await fs.readdir(root)).filter(name => name.endsWith('.html')).sort()
  const groups = [
    { name: 'renderer', inputs: [...shared, ...rendererHtml, 'src/renderer', 'vite.renderer.config.ts', 'scripts/htmlPreviewAgentPlugin.ts'], outputs: ['dist-renderer'], scripts: ['build:renderer:raw'] },
    { name: 'electron', inputs: [...shared, 'src/main', 'src/preload', 'tsconfig.electron.json', 'scripts/build-electron.mjs'], outputs: ['dist-electron'], scripts: ['build:electron:raw'] },
    { name: 'clipboard', inputs: ['resources/clipboard-file-list/Program.cs', 'scripts/build-clipboard-helper.ps1'], outputs: ['resources/clipboard-file-list/clipboard-file-list.exe'], scripts: ['build:clipboard-helper'] },
    { name: 'publish', inputs: ['resources/file-publish/Program.cs', 'scripts/build-file-publish-helper.ps1'], outputs: ['resources/file-publish/file-publish.exe'], scripts: ['build:file-publish-helper'] },
  ]
  const selected = new Set(targets)
  for (const name of selected) if (!groups.some(group => group.name === name)) throw new Error(`未知构建目标：${name}`)
  const next = { lock, installation }, rebuilt = []
  for (const group of groups) {
    if (previous[group.name]) next[group.name] = previous[group.name]
    if (!selected.has(group.name)) continue
    let identity = await facts.fingerprint(group.inputs)
    let outputIdentity = await facts.fingerprint(group.outputs)
    if (previous[group.name]?.identity !== identity || previous[group.name]?.outputIdentity !== outputIdentity || !await facts.present(group.outputs)) {
      for (const script of group.scripts) await run(script, root)
      rebuilt.push(group.name)
      // A build can update generated inputs as well as its outputs. Refresh this
      // group's facts after it completes; later groups share the refreshed view.
      facts.invalidate([...group.inputs, ...group.outputs])
      identity = await facts.fingerprint(group.inputs)
      outputIdentity = await facts.fingerprint(group.outputs)
    }
    next[group.name] = { identity, outputIdentity }
  }
  await fs.mkdir(path.dirname(filename), { recursive: true })
  const temporary = filename + '.tmp'
  await fs.writeFile(temporary, JSON.stringify(next)); await fs.rename(temporary, filename)
  console.info(rebuilt.length ? `已更新：${rebuilt.join('、')}` : '构建与源码一致，直接启动。')
  return rebuilt
}
function runScript(script, root) {
  return new Promise((resolve, reject) => {
    const windows = process.platform === 'win32'
    const child = spawn(windows ? process.env.ComSpec ?? 'cmd.exe' : 'npm', windows ? ['/d', '/s', '/c', `npm.cmd run ${script}`] : ['run', script], { cwd: root, stdio: 'inherit', windowsHide: true })
    child.once('error', reject); child.once('exit', code => code === 0 ? resolve() : reject(new Error(`${script} 构建失败；未启动旧构建`)))
  })
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const requested = process.argv.slice(2)
  const targets = process.platform === 'win32' ? requested : requested.filter(name => name !== 'publish')
  if (!requested.length || targets.length) prepareSourceLaunch(repository, runScript, requested.length ? targets : undefined)
    .catch(error => { console.error(error.message); process.exitCode = 1 })
}
