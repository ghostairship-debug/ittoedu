import { dialog } from 'electron'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { UserFacingError } from '../../../shared/errors'
import { startProjectProcess } from '../localProjectProcess'
import { linkVitePackages } from '../viteProjectCopy'
import { readViteBuild, runViteBuild, viteBuildCommand } from './localViteBuild'
import { readHtmlClosure, validateHtmlImport } from './readHtmlClosure'
import type { readVersionProgramFiles } from './workspaceProgramFiles'

function packageRestore(files: ReadonlyMap<string, Uint8Array>) {
  const locked = files.has('package-lock.json') || files.has('npm-shrinkwrap.json')
  const manifest = JSON.parse(new TextDecoder().decode(files.get('package.json')))
  const other = ['yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb'].find(name => files.has(name))
  if ((manifest.packageManager && !/^npm(@|$)/.test(manifest.packageManager)) || (!locked && other))
    throw new UserFacingError('未恢复项目依赖', '项目使用 ' + (manifest.packageManager || other) + '。',
      '请用项目原有的包管理器安装依赖后，从原目录构建。')
  const args = locked ? ['ci'] : ['install', '--package-lock=true']
  return { locked, args: [...args, '--offline', '--ignore-scripts', '--no-audit', '--no-fund'] }
}

async function restorePackages(root: string, install: string[]) {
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
      reject(new UserFacingError('未恢复项目依赖',
        '无法从本机 npm 缓存恢复' + (archive ? ' ' + archive : '项目依赖') + '。上次构建的网页仍可使用。',
        miss ? '请补齐缓存后重试，或在有依赖的环境中构建。' : '请核对项目清单、锁文件与本机 npm 缓存。',
        { cause: new Error(details) }))
    })
  })
}

// Materialize only the captured revision. A saved GLX, a pinned version and
// a detached edit must never borrow packages from the current workspace.
export async function buildProgramProjection(source: Awaited<ReturnType<typeof readVersionProgramFiles>>, label: string, localRoot?: string) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'guoling-program-'))
  const out = path.join(root, 'dist'), signal = new AbortController().signal
  try {
    for (const [name, bytes] of source.siblingFiles) {
      const file = path.join(root, name)
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.writeFile(file, bytes)
    }
    await fs.writeFile(path.join(root, 'index.html'), source.entryBytes)
    const local = localRoot && await fs.stat(path.join(localRoot, 'node_modules/vite/bin/vite.js')).then(s => s.isFile(), () => false)
    const restore = local ? undefined : packageRestore(source.siblingFiles)
    const spec = await readViteBuild(root, true)
    if (!spec) throw new Error('未找到可单独运行的 Vite 构建命令。请核对 package.json。')
    const { response } = await dialog.showMessageBox({
      type: 'question', title: '构建网页工程', message: '允许在本机运行以下命令，将网页工程带入 GLX 吗？',
      detail: [label, '在临时副本构建，保留所选源码。项目配置和插件会以你的本机权限运行。只构建你信任的工程。',
        ...(restore ? [restore.locked ? '按锁文件从本机缓存恢复依赖。' : '未提供锁文件。按 package.json 从本机缓存解析版本，生成的 package-lock.json 随工程副本保存，不写回原目录。',
          'npm ' + restore.args.join(' ')] : ['使用项目已安装的依赖。']),
        '项目脚本　' + (spec.script || '未设置 build'),
        ...(spec.direct ? ['直接使用 Vite，不运行 TypeScript 工程编译。'] : []),
        '执行命令　' + viteBuildCommand(out, spec.direct)].join('\n'),
      buttons: ['构建并采用', '取消'], defaultId: 1, cancelId: 1, noLink: true,
    })
    if (response !== 0) throw new Error('已取消构建，未采用网页工程。')
    let generatedLock: Uint8Array | undefined
    if (restore) {
      await restorePackages(root, restore.args)
      if (!restore.locked) generatedLock = await fs.readFile(path.join(root, 'package-lock.json'))
    } else if (localRoot) await linkVitePackages(localRoot, root, signal)
    await runViteBuild(root, out, signal, spec.direct)
    const htmlPath = path.join(out, 'index.html')
    const html = await fs.readFile(htmlPath, 'utf8')
    const closure = await readHtmlClosure({ htmlPath, sourceHtml: html, portableData: true })
    const missing = validateHtmlImport(closure).find(item => ['resource-read', 'missing-relative-resource', 'missing-relative-directory'].includes(item.code))
    if (missing) throw new Error(missing.message)
    return { html, siblingFiles: closure.siblingFiles, generatedLock }
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}
