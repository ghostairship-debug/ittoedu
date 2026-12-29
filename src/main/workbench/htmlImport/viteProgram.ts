import { dialog } from 'electron'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { UserFacingError } from '../../../shared/errors'
import { startProjectProcess } from '../localProjectProcess'
import { linkVitePackages } from '../viteProjectCopy'
import { readViteBuild, runViteBuild, viteBuildPlan } from './localViteBuild'
import { readHtmlClosure, validateHtmlImport } from './readHtmlClosure'
import type { readVersionProgramFiles } from './workspaceProgramFiles'

function packageRestore(files: ReadonlyMap<string, Uint8Array>, priorManifest?: Uint8Array) {
  const locked = files.has('package-lock.json') || files.has('npm-shrinkwrap.json')
  const manifest = JSON.parse(new TextDecoder().decode(files.get('package.json')))
  const other = ['yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb'].find(name => files.has(name))
  if ((manifest.packageManager && !/^npm(@|$)/.test(manifest.packageManager)) || (!locked && other))
    throw new UserFacingError('未恢复项目依赖', '项目使用 ' + (manifest.packageManager || other) + '。',
      '请用项目原有的包管理器安装依赖后，从原目录构建。')
  const prior = priorManifest && JSON.parse(new TextDecoder().decode(priorManifest))
  const refresh = locked && !files.has('npm-shrinkwrap.json') && !!prior &&
    ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'overrides']
      .some(field => !isDeepStrictEqual(prior[field], manifest[field]))
  const args = locked && !refresh ? ['ci'] : ['install', '--package-lock=true']
  const flags = ['--ignore-scripts', '--no-audit', '--no-fund']
  return { locked, refresh, offline: [...args, '--offline', ...flags],
    online: [...args, '--offline=false', '--prefer-offline', ...flags] }
}

// An installed Vite CLI alone does not mean the project has all of its imports.
// Only offer a clean, locked npm build for a missing, declared runtime import.
async function missingLockedImport(root: string, files: ReadonlyMap<string, Uint8Array>, imports?: readonly string[]) {
  const lock = files.get('npm-shrinkwrap.json') ?? files.get('package-lock.json')
  if (!lock || !imports?.length) return
  const manifest = JSON.parse(new TextDecoder().decode(files.get('package.json')))
  if (manifest.packageManager && !/^npm(@|$)/.test(manifest.packageManager)) return
  const declared = { ...manifest.dependencies, ...manifest.devDependencies }
  for (const name of imports) {
    if (!Object.hasOwn(declared, name) || manifest.optionalDependencies?.[name]) continue
    const absent = await fs.stat(path.join(root, 'node_modules', name)).then(() => false, error => error.code === 'ENOENT')
    if (!absent) continue
    // A stale or incomplete lock must not prevent a build with the installed packages.
    try {
      const data = JSON.parse(new TextDecoder().decode(lock))
      const locked = (pkg: string) => data.packages ? data.packages['node_modules/' + pkg] : data.dependencies?.[pkg]
      if (locked('vite') && locked(name)) return name
    } catch { return }
  }
}

async function restorePackages(root: string, install: string[], offlineOnly: boolean) {
  const { child } = startProjectProcess(root, 'npm', install)
  let details = ''
  child.stdout.resume()
  child.stderr.on('data', chunk => { details = (details + chunk).slice(-1600) })
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', code => {
      if (code === 0) return resolve()
      const miss = details.split(/\r?\n/).find(line => /no cached response|cache mode is 'only-if-cached'/i.test(line))
      const archive = miss?.match(/\/([\w.-]+\.tgz)\b/i)?.[1]
      const dependency = archive ?? miss?.match(/request to https?:\/\/[^/ ]+\/([@\w.%/-]+) failed/i)?.[1]
      const advice = offlineOnly ? '请补齐本机缓存后重试，或按项目原有方式准备依赖。' : '请补齐缓存后重试，或选择允许联网安装。'
      reject(new UserFacingError('未恢复项目依赖',
        (miss ? '无法从本机 npm 缓存恢复' : 'npm 未能安装') + (dependency ? ' ' + dependency : '项目依赖') + '。未应用本次修改。',
        miss ? advice : '请核对项目清单、锁文件与 npm 安装环境。',
        { cause: new Error(details) }))
    })
  })
}

// Materialize only the captured revision. A saved GLX, a pinned version and
// a detached edit must never borrow packages from the current workspace.
export async function buildProgramProjection(source: Awaited<ReturnType<typeof readVersionProgramFiles>>, label: string,
  localRoot?: string, priorManifest?: Uint8Array) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'guoling-program-'))
  const out = path.join(root, 'dist'), signal = new AbortController().signal
  try {
    for (const [name, bytes] of source.siblingFiles) {
      const file = path.join(root, name)
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.writeFile(file, bytes)
    }
    await fs.writeFile(path.join(root, 'index.html'), source.entryBytes)
    const local = localRoot && await fs.stat(path.join(localRoot, 'node_modules/vite/bin/vite.js'))
      .then(s => s.isFile() ? localRoot : undefined, () => undefined)
    const missingImport = local && await missingLockedImport(local, source.siblingFiles, source.imports)
    const restore = !local || missingImport ? packageRestore(source.siblingFiles, local ? undefined : priorManifest) : undefined
    const spec = await readViteBuild(root, true)
    if (!spec) throw new Error('未找到可单独运行的 Vite 构建命令。请核对 package.json。')
    const plan = viteBuildPlan(spec, out)
    const { response, checkboxChecked } = await dialog.showMessageBox({
      ...plan.options,
      type: 'question', title: '构建网页工程', message: '允许在本机运行以下命令，将网页工程带入 GLX 吗？',
      detail: [label, '在临时副本构建，保留所选源码。项目配置和插件会以你的本机权限运行。只构建你信任的工程。',
        ...(restore ? [restore.refresh ? '依赖清单已改，将同时更新工程内的 package-lock.json。' :
          restore.locked ? '按锁文件恢复依赖。' : '未提供锁文件。按 package.json 解析版本，生成的 package-lock.json 随工程副本保存，不写回原目录。',
          '仅本机缓存　npm ' + restore.offline.join(' '),
          ...(missingImport ? ['项目已安装的依赖中缺少 ' + missingImport + '。离线恢复仅在临时副本中进行，不改动原目录。']
            : ['允许联网安装时，npm 可向依赖来源请求包名、版本及下载文件，优先使用缓存。',
              '联网安装　npm ' + restore.online.join(' ')])] : ['使用项目已安装的依赖。']),
        ...plan.detail].join('\n'),
      buttons: restore ? ['离线构建并采用', '取消', missingImport ? '使用已安装的依赖构建' : '允许联网安装并构建'] : ['构建并采用', '取消'],
      defaultId: 1, cancelId: 1, noLink: true,
    })
    if (response !== 0 && !(restore && response === 2)) throw new Error('已取消构建，未采用网页工程。')
    let generatedLock: Uint8Array | undefined
    if (local && (!restore || response === 2)) {
      await linkVitePackages(local, root, signal)
    } else if (restore) {
      await restorePackages(root, local || response === 0 ? restore.offline : restore.online, !!local)
      if (!restore.locked || restore.refresh) generatedLock = await fs.readFile(path.join(root, 'package-lock.json'))
    }
    await runViteBuild(root, out, signal, plan.select(checkboxChecked).direct).catch(error => {
      throw new Error(label + ' · ' + error.message)
    })
    const htmlPath = path.join(out, 'index.html')
    const html = await fs.readFile(htmlPath, 'utf8')
    const closure = await readHtmlClosure({ htmlPath, sourceHtml: html, portableData: true })
    const missing = validateHtmlImport(closure).find(item => ['resource-read', 'missing-relative-resource', 'missing-relative-directory'].includes(item.code))
    if (missing) throw new Error(missing.message)
    return { html, siblingFiles: closure.siblingFiles, generatedLock }
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 }).catch(error => {
      console.warn('本次构建临时目录未能回收', root, error)
    })
  }
}
