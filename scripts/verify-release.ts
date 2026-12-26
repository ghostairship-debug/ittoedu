import { extractFile, listPackage, statFile } from '@electron/asar'
import { _electron as electron, chromium } from '@playwright/test'
import { prepareElectronLaunchEnvironment } from './electronLaunchEnvironment'
import { sharpSmokePng, verifyPortableSharp } from './portableSharpVerification'
import { reviewedCodeReference } from './packagedCodeReview'
import { execFile, spawn } from 'node:child_process'
import { existsSync, promises as fs } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import type { Browser, ElectronApplication, Page } from 'playwright'
import packageJson from '../package.json'
import {
  APP_EXECUTABLE_NAME,
  APP_PRODUCT_NAME,
  APP_VERSION,
} from '../src/shared/constants'
import { BACKGROUND_E2E_ENV } from '../src/main/windowVisibility'
import {
  assertExpectedAsarPackage,
  assertExpectedWindowsVersion,
  collectFileArtifactEvidence,
  readAsarPackageMetadata,
  readWindowsVersionEvidence,
  type AsarArtifactEvidence,
  type ExecutableArtifactEvidence,
} from './releaseArtifactEvidence'
import {
  formatReleaseArtifactBoundaryFindings,
  releaseArtifactBoundaryTargetPaths,
  scanReleaseArtifactPath,
  type ReleaseArtifactBoundaryFinding,
} from './releaseArtifactBoundary'

interface VerificationCheck {
  name: string
  detail: string
  passed: true
}

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(scriptDirectory, '..')
const releaseDirectory = path.join(projectRoot, 'release')
const verificationDirectory = path.join(releaseDirectory, 'verification')
const portableExecutable = path.join(
  releaseDirectory,
  `${APP_EXECUTABLE_NAME}-portable-${packageJson.version}.exe`,
)
const unpackedExecutable = path.join(
  releaseDirectory,
  'win-unpacked',
  `${APP_EXECUTABLE_NAME}.exe`,
)
const unpackedAppAsar = path.join(
  releaseDirectory,
  'win-unpacked',
  'resources',
  'app.asar',
)
/**
 * 打包产物边界扫描的目录：`win-unpacked/resources/**`。
 *
 * 这是应用自身的负载（app.asar、app.asar.unpacked、electron-builder 生成的
 * 辅助文件），不含 exe 同级的 Electron/Chromium 运行时文件。实测（2026-09-22）：
 * 用同一套规则扫 `node_modules/electron/dist` 的 75 个文件（347.3 MB）会在
 * `electron.exe` 上命中 5 处 `credential.aws-access-key-id` —— Chromium 自带的
 * AWS 文档示例串，整树无例外扫描会把发布验证误判成失败，而放宽该规则属于削弱
 * 现有规则。
 */
const unpackedResourcesDirectory = path.join(
  releaseDirectory,
  'win-unpacked',
  'resources',
)
const reportPath = path.join(verificationDirectory, 'report.json')
const focusedM13 = process.argv.includes('--m13-package')
const focusedM13Exports = process.argv.includes('--m13-exports')
const focusedM13ReportPath = path.join(projectRoot, 'output', 'g20', 'm13', 'package-report.json')
const focusedM13ExportsReportPath = path.join(projectRoot, 'output', 'g20', 'm13', 'format-diagnostic.json')
const unpackedProfileDirectory = path.join(
  verificationDirectory,
  'unpacked-profile',
)

const checks: VerificationCheck[] = []
const reviewedReferences: NonNullable<ReturnType<typeof reviewedCodeReference>>[] = []
const execFileAsync = promisify(execFile)

function pass(name: string, detail: string): void {
  checks.push({ name, detail, passed: true })
  console.log(`✓ ${name}：${detail}`)
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

async function verifyReleaseArtifactBoundary(
  name: string,
  targets: readonly string[],
): Promise<void> {
  const findings: ReleaseArtifactBoundaryFinding[] = []
  let files = 0
  let archives = 0
  let entries = 0
  let bytes = 0
  let reviewed = 0
  for (const target of targets) {
    assert(existsSync(target), `发布物数据边界扫描目标不存在：${target}`)
    const result = await scanReleaseArtifactPath(target)
    for (const finding of result.findings) {
      const reference = target === unpackedResourcesDirectory && reviewedCodeReference(finding, unpackedAppAsar)
      if (reference) {
        reviewedReferences.push(reference)
        reviewed++
        console.log(`已复核\t${reference.entry}\t${reference.ruleId} ×${reference.occurrences}，${reference.reason}`)
      } else findings.push(finding)
    }
    files += result.coverage.files
    archives += result.coverage.archives
    entries += result.coverage.entries
    bytes += result.coverage.bytes
    if (result.findings.length > 0) {
      console.log(formatReleaseArtifactBoundaryFindings([...result.findings], target))
      continue
    }
    console.log(
      `OK\t${target}\t应用记录/凭据 0 命中` +
        `（普通文件 ${result.coverage.files}，asar 归档 ${result.coverage.archives}` +
        `/条目 ${result.coverage.entries}）`,
    )
  }
  if (findings.length > 0) {
    throw new Error(
      formatReleaseArtifactBoundaryFindings(findings, '发布物数据边界'),
    )
  }
  pass(
    name,
    `${targets.length} 个产物（普通文件 ${files} 个，asar 归档 ${archives} 个/条目 ${entries} 条，` +
      `共检查 ${(bytes / 1024 / 1024).toFixed(1)} MB）的` +
      (reviewed ? `有 ${reviewed} 条已复核的程序引用记录（含解包文件的重复扫描），无未解决命中`
        : '应用对话记录、trace、凭据与本机个人路径均为 0 命中'),
  )
}

async function assertWindowsExecutable(
  filePath: string,
  label: string,
  expectedVersion: string,
): Promise<ExecutableArtifactEvidence> {
  const stats = await fs.stat(filePath)
  assert(stats.isFile(), `${label} 不是普通文件`)
  assert(stats.size > 1024 * 1024, `${label} 文件大小异常`)
  const handle = await fs.open(filePath, 'r')
  try {
    const signature = Buffer.alloc(2)
    await handle.read(signature, 0, 2, 0)
    assert(signature.toString('ascii') === 'MZ', `${label} 缺少 PE MZ 签名`)
  } finally {
    await handle.close()
  }
  const [artifact, windowsVersion] = await Promise.all([
    collectFileArtifactEvidence(filePath),
    readWindowsVersionEvidence(filePath),
  ])
  assertExpectedWindowsVersion(
    windowsVersion,
    expectedVersion,
    APP_PRODUCT_NAME,
    label,
  )
  pass(
    label,
    `${filePath}（${(stats.size / 1024 / 1024).toFixed(1)} MB，` +
      `FileVersion ${windowsVersion.fileVersion}，` +
      `ProductVersion ${windowsVersion.productVersion}）`,
  )
  return {
    ...artifact,
    windowsVersion,
  }
}

async function assertAppAsar(
  filePath: string,
  expectedName: string,
  expectedVersion: string,
): Promise<AsarArtifactEvidence> {
  const artifact = await collectFileArtifactEvidence(filePath)
  assert(artifact.sizeBytes > 1024 * 1024, 'app.asar 文件大小异常')
  const embeddedPackage = readAsarPackageMetadata(filePath)
  assertExpectedAsarPackage(embeddedPackage, expectedName, expectedVersion)
  pass(
    'app.asar',
    `${embeddedPackage.name}@${embeddedPackage.version}（` +
      `${(artifact.sizeBytes / 1024 / 1024).toFixed(1)} MB，` +
      `SHA-256 ${artifact.sha256}）`,
  )
  return {
    ...artifact,
    package: embeddedPackage,
  }
}

async function verifyPackagedRuntimeResources(): Promise<void> {
  const entries = new Set(
    listPackage(unpackedAppAsar, { isPack: false })
      .map((entry) => entry.replace(/\\/g, '/').replace(/^\/+/, '')),
  )
  const required = [
    'dist-electron/main/index.js',
    'dist-electron/main/ipc.js',
    'dist-electron/main/workbench/execution/ExecutionDesktopService.js',
    'dist-electron/main/workbench/attachments/AttachmentService.js',
    'dist-electron/main/workbench/admittedImageResource.js',
    'dist-electron/preload/index.js',
    'dist-electron/preload/attachmentExtraction.js',
    'dist-renderer/index.html',
    'dist-renderer/attachment-extraction.html',
    'dist-renderer/observation.html',
    'dist-renderer/pptx-import.html',
    'dist-electron/main/workbench/glx/GlxDesktopService.js',
    'dist-electron/main/workbench/glx/GlxPreview.js',
    'dist-electron/main/workbench/glx/GlxInsert.js',
    'dist-electron/main/workbench/glx/GlxDelivery.js',
    'dist-electron/core/drivers/GlxV2Driver.js',
    'dist-electron/core/glx/container.js',
    'dist-electron/main/workbench/compute/NativePythonComputeBackend.js',
    'resources/icons/icon.png',
    'node_modules/sharp/package.json',
    'node_modules/@img/sharp-win32-x64/package.json',
  ]
  const absent = required.filter((entry) => !entries.has(entry))
  assert(absent.length === 0, `正式包缺少运行时读取的文件：${absent.join(', ')}`)
  const compiledEntries = required.filter(entry => entry.endsWith('.js'))
  for (const entry of compiledEntries) {
    const compiled = await fs.readFile(path.join(projectRoot, ...entry.split('/')))
    const packaged = extractFile(unpackedAppAsar, entry.split('/').join(path.sep))
    assert(Buffer.compare(compiled, packaged) === 0,
      `正式包与当前构建产物不一致：${entry}`)
  }
  const nativeRoot = 'node_modules/@img/sharp-win32-x64/lib/'
  const nativeFiles = [...entries].filter((entry) => entry.startsWith(nativeRoot) &&
    (entry.endsWith('.node') || entry.endsWith('.dll')))
  assert(nativeFiles.some((entry) => entry.endsWith('.node')) &&
    nativeFiles.filter((entry) => entry.endsWith('.dll')).length >= 2,
  '正式包缺少 sharp Win64 原生模块或 libvips DLL')
  for (const entry of nativeFiles) {
    const metadata = statFile(unpackedAppAsar, entry.split('/').join(path.sep))
    assert('unpacked' in metadata && metadata.unpacked === true,
      `sharp 原生依赖未从 asar 解包：${entry}`)
    const physical = path.join(`${unpackedAppAsar}.unpacked`, ...entry.split('/'))
    assert((await fs.stat(physical)).isFile(), `sharp 原生依赖实体文件不存在：${physical}`)
  }
  const helper = path.join(unpackedResourcesDirectory, 'clipboard-file-list', 'clipboard-file-list.exe')
  assert((await fs.stat(helper)).isFile(), '正式包缺少剪贴板文件辅助程序')
  const publisher = path.join(unpackedResourcesDirectory, 'file-publish', 'file-publish.exe')
  assert((await fs.stat(publisher)).isFile(), '正式包缺少文件发布辅助程序')
  const forbidden = [...entries].filter((entry) => entry.startsWith('.agents/') ||
    entry.startsWith('output/') || entry.endsWith('editor-root.local.json') ||
    entry.startsWith('dist-electron/main/localAgent/'))
  assert(forbidden.length === 0, `正式包混入本机配置或开发资料：${forbidden.join(', ')}`)
  pass('运行时资源打包',
    `${required.length} 项工作台和 GLX 资源齐全，${compiledEntries.length} 个模块与编译产物一致，sharp 原生模块和 DLL 已解包`)
}

function systemEdgePath(): string {
  const candidates = [
    process.env['PROGRAMFILES(X86)'],
    process.env.PROGRAMFILES,
    process.env.LOCALAPPDATA,
  ]
    .filter((value): value is string => Boolean(value))
    .map((base) =>
      path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    )
  const match = candidates.find(existsSync)
  if (!match) {
    throw new Error('未找到 Microsoft Edge，无法执行离线浏览器验证')
  }
  return match
}

async function availableLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close()
        reject(new Error('无法分配便携版验证端口'))
        return
      }
      server.close((error) => {
        if (error) reject(error)
        else resolve(address.port)
      })
    })
  })
}

async function removeDirectoryWithRetries(
  directory: string,
  attempts = 20,
): Promise<boolean> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await fs.rm(directory, { recursive: true, force: true })
      return true
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? String(error.code)
          : ''
      if (!['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(code)) throw error
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
  return false
}

async function connectPortableBrowser(
  port: number,
  childExited: () => boolean,
  readStderr: () => string,
): Promise<Browser> {
  const endpoint = `http://127.0.0.1:${port}`
  const deadline = Date.now() + 60_000
  let lastError: unknown
  while (Date.now() < deadline) {
    if (childExited()) {
      throw new Error(
        `便携版在 CDP 连接前退出。${readStderr() ? `\n${readStderr()}` : ''}`,
      )
    }
    try {
      return await chromium.connectOverCDP(endpoint, { timeout: 1_000 })
    } catch (error) {
      lastError = error
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
  throw new Error(`便携版 CDP 连接超时：${String(lastError)}`)
}

async function findPortableEditorPage(browser: Browser): Promise<Page> {
  const deadline = Date.now() + 45_000
  while (Date.now() < deadline) {
    for (const context of browser.contexts()) {
      for (const page of context.pages()) {
        if (await page.getByLabel('新建标签页', { exact: true }).isVisible()) {
          return page
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error('便携版已启动，但主窗口工作台未加载')
}

async function closeElectronApplication(
  application: ElectronApplication,
): Promise<void> {
  await application
    .evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().forEach((window) => window.destroy())
    })
    .catch(() => undefined)
  await application.close().catch(() => undefined)
  if (!(await removeDirectoryWithRetries(unpackedProfileDirectory))) {
    console.warn(`警告：目录版验证临时目录稍后需清理：${unpackedProfileDirectory}`)
  }
}

async function launchPackagedEditor(
  executablePath: string,
): Promise<{
  application: ElectronApplication
  page: Page
  verify: () => string[]
}> {
  assert(
    await removeDirectoryWithRetries(unpackedProfileDirectory),
    '无法清理上一次目录版验证的临时用户目录',
  )
  await fs.mkdir(unpackedProfileDirectory, { recursive: true })
  prepareElectronLaunchEnvironment()
  const application = await electron.launch({
    executablePath,
    args: [`--user-data-dir=${unpackedProfileDirectory}`],
    env: {
      ...process.env,
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
      VITE_DEV_SERVER_URL: '',
      [BACKGROUND_E2E_ENV]: '1',
    },
    timeout: 45_000,
  })
  try {
    const page = await application.firstWindow({ timeout: 45_000 })
    const { watchPage } = await import('./glxReleaseWorkflow')
    return { application, page, verify: watchPage(page) }
  } catch (error) {
    await closeElectronApplication(application)
    throw error
  }
}

async function verifyPortableStartup(): Promise<void> {
  const port = await availableLoopbackPort()
  const profileDirectory = path.join(
    verificationDirectory,
    'portable-profile',
  )
  assert(
    await removeDirectoryWithRetries(profileDirectory),
    '无法清理上一次便携版验证的临时用户目录',
  )
  await fs.mkdir(profileDirectory, { recursive: true })
  let stderr = ''
  const child = spawn(
    portableExecutable,
    [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDirectory}`,
    ],
    {
      cwd: releaseDirectory,
      env: {
        ...process.env,
        ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
        VITE_DEV_SERVER_URL: '',
        [BACKGROUND_E2E_ENV]: '1',
      },
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    },
  )
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8')
  })
  let browser: Browser | undefined
  try {
    browser = await connectPortableBrowser(
      port,
      () => child.exitCode !== null,
      () => stderr.trim(),
    )
    const page = await findPortableEditorPage(browser)
    const { enterPackagedEditor } = await import('./glxReleaseWorkflow')
    await enterPackagedEditor(page)
    const security = await page.evaluate(() => {
      const globals = window as unknown as Record<string, unknown>
      return {
        url: window.location.href,
        hasDesktopApi: typeof globals.desktopAPI === 'object',
        desktopApiFrozen:
          typeof globals.desktopAPI === 'object' &&
          Object.isFrozen(globals.desktopAPI),
        hasRequire: typeof globals.require !== 'undefined',
        hasProcess: typeof globals.process !== 'undefined',
      }
    })
    assert(
      security.url === 'courseware-editor://app/index.html',
      `便携版主页 URL 不符合白名单协议预期：${security.url}`,
    )
    assert(security.hasDesktopApi, '便携版 preload API 未加载')
    assert(security.desktopApiFrozen, '便携版 preload API 未冻结')
    assert(!security.hasRequire, '便携版渲染器暴露了 require')
    assert(!security.hasProcess, '便携版渲染器暴露了 process')
    pass(
      '便携版启动',
      '主窗口、冻结 preload API 与 GLX 画布已从 courseware-editor://app/index.html 加载',
    )
  } finally {
    await browser?.close().catch(() => undefined)
    if (child.pid) {
      await execFileAsync('taskkill', [
        '/PID',
        String(child.pid),
        '/T',
        '/F',
      ]).catch(() => undefined)
    }
    if (!(await removeDirectoryWithRetries(profileDirectory))) {
      console.warn(`警告：便携版验证临时目录稍后需清理：${profileDirectory}`)
    }
  }
}

async function verifyUnpackedWorkflows(exportsOnly = false) {
  const { createGlxFixture, glxOutputPaths, verifyGlxFixture, verifyGlxOutputs } = await import('./glxReleaseFixture')
  const { createPackagedProject, openPackagedProject, reorderAndSave, exportPackagedProject, verifyOfflinePage } =
    await import('./glxReleaseWorkflow')
  await fs.mkdir(verificationDirectory, { recursive: true })
  const directory = await fs.mkdtemp(path.join(verificationDirectory, 'glx-'))
  const files = glxOutputPaths(directory)
  const blank = path.join(directory, '新建工程.glx')
  const screenshotPath = path.join(directory, 'offline-sample.png')
  await createGlxFixture(files.project)
  const author = await launchPackagedEditor(unpackedExecutable)
  try {
    if (!exportsOnly) {
      const admitted = await author.application.evaluate(async ({ app }, base64) => {
        const imageModule = process.mainModule?.require(
          `${app.getAppPath()}/dist-electron/main/workbench/admittedImageResource.js`,
        )
        if (!imageModule) throw new Error('正式包主进程没有可用的 CommonJS 模块入口')
        const result = await imageModule.prepareImageResource({
          bytes: Uint8Array.from(Buffer.from(base64, 'base64')),
          mimeType: 'image/png',
          filename: 'sharp-smoke.png',
        }, () => 'packaged-image-smoke')
        return { width: result.meta.width, height: result.meta.height,
          byteLength: result.bytes.byteLength }
      }, sharpSmokePng.base64)
      assert(admitted.width === sharpSmokePng.width && admitted.height === sharpSmokePng.height &&
        admitted.byteLength === sharpSmokePng.byteLength, '正式包 sharp 未能完整解码样本 PNG')
      pass('正式包图片解码', '主进程 sharp 已完整解码 3×2 PNG')
      await createPackagedProject(author, blank)
    }
    await openPackagedProject(author, files.project, 20)
    await reorderAndSave(author.page)
    author.verify()
  } finally { await closeElectronApplication(author.application) }
  const verified = await verifyGlxFixture(files.project, true)
  pass('完整 GLX 样件', `调序并保存后 ${verified.pages} 页、${verified.entries} 个条目和配套视频齐全，已逐项检查解封内容`)
  const cold = await launchPackagedEditor(unpackedExecutable)
  try {
    if (!exportsOnly) {
      await openPackagedProject(cold, blank, 2)
      pass('GLX 新建与保存', '从新建菜单添加空白页并保存，空配置重启后仍有两页')
    }
    await openPackagedProject(cold, files.project, verified.pages)
    await exportPackagedProject(cold, files)
    cold.verify()
  } finally { await closeElectronApplication(cold.application) }
  const { sidecar } = await verifyGlxOutputs(files)
  pass('交付中心', '从冷开的 GLX 导出互动原件、离线网页与 ZIP，配套视频和提取的原件均完整')
  const media = path.join(directory, sidecar)
  if (!focusedM13 && !exportsOnly) {
    await verifyReleaseArtifactBoundary('读者网页和原件数据边界', [files.html, media, files.zip, files.original])
  }
  const browser = await chromium.launch({ executablePath: systemEdgePath(), headless: true })
  try { await verifyOfflinePage(browser, files.html, screenshotPath) }
  finally { await browser.close() }
  pass('离线网页', 'Edge 断网打开，目录、固定和相对跳转、水压读数、答题反馈与科考视频均可用，外部请求为零')
  return { ...files, ...(!exportsOnly && { blank }), media, screenshotPath, verified }
}

async function verifyExportsOnly() {
  const evidence = await verifyUnpackedWorkflows(true)
  await fs.mkdir(path.dirname(focusedM13ExportsReportPath), { recursive: true })
  await fs.writeFile(focusedM13ExportsReportPath, `${JSON.stringify({ status: 'passed', evidence }, null, 2)}\n`)
}

async function verifyM13Package(): Promise<void> {
  await fs.mkdir(verificationDirectory, { recursive: true })
  await fs.mkdir(path.dirname(focusedM13ReportPath), { recursive: true })
  console.log('开始验证 M13 正式包与 GLX 交付…')
  assert(APP_VERSION === packageJson.version, '正式包源码版本不一致')
  const [portableArtifact, unpackedArtifact, appAsarArtifact] = await Promise.all([
    assertWindowsExecutable(portableExecutable, 'Portable.exe', packageJson.version),
    assertWindowsExecutable(unpackedExecutable, 'win-unpacked exe', packageJson.version),
    assertAppAsar(unpackedAppAsar, packageJson.name, packageJson.version),
  ])
  await verifyPackagedRuntimeResources()
  await verifyPortableStartup()
  const glx = await verifyUnpackedWorkflows()
  await fs.writeFile(focusedM13ReportPath, `${JSON.stringify({
    verifiedAt: new Date().toISOString(),
    status: 'passed',
    checks,
    boundary: 'M13 checks packaged file paths and app runtime resources. The broad releaseArtifactBoundary scan is a separate release gate and is not counted here.',
    artifacts: { portableArtifact, unpackedArtifact, appAsarArtifact, glx },
  }, null, 2)}\n`, 'utf8')
  console.log(`M13 正式包验证通过，共 ${checks.length} 项；报告：${focusedM13ReportPath}`)
}

async function main(): Promise<void> {
  await fs.mkdir(verificationDirectory, { recursive: true })
  console.log('开始验证 Windows 发布产物…')

  assert(
    APP_VERSION === packageJson.version,
    `应用版本 ${APP_VERSION} 与 package.json ${packageJson.version} 不一致`,
  )
  pass('源码版本一致性', `APP_VERSION 与 package.json 均为 ${APP_VERSION}`)

  const portableArtifact = await assertWindowsExecutable(
    portableExecutable,
    'Portable.exe',
    packageJson.version,
  )
  const unpackedArtifact = await assertWindowsExecutable(
    unpackedExecutable,
    'win-unpacked exe',
    packageJson.version,
  )
  const appAsarArtifact = await assertAppAsar(
    unpackedAppAsar,
    packageJson.name,
    packageJson.version,
  )
  await verifyPackagedRuntimeResources()
  pass(
    '发布产物版本一致性',
    `Portable.exe、win-unpacked exe 与 app.asar 均来自 ${packageJson.name}@${packageJson.version}`,
  )
  const requiredFiles = [
    path.join(projectRoot, 'README.md'),
    path.join(projectRoot, 'docs', 'README.md'),
    path.join(projectRoot, 'docs', 'USER_GUIDE.md'),
    path.join(projectRoot, 'docs', 'development-plan', 'GLX_V2_EXECUTABLE_PLAN.md'),
    path.join(projectRoot, '.agents', 'skills', 'orchestrate-workflow', 'SKILL.md'),
    path.join(projectRoot, '.agents', 'skills', 'build-courseware-project', 'SKILL.md'),
    path.join(projectRoot, 'package-lock.json'),
  ]
  for (const requiredFile of requiredFiles) {
    const stats = await fs.stat(requiredFile)
    assert(stats.isFile() && stats.size > 0, `必需文件无效：${requiredFile}`)
  }
  pass('发布配套文件', 'README、用户指南、GLX 方案、AI 编排与构建 Skills 和 package-lock.json 均存在')

  // Historical public examples remain in the boundary scan as inert artifacts.
  await verifyReleaseArtifactBoundary(
    '发布物数据边界',
    releaseArtifactBoundaryTargetPaths(projectRoot),
  )

  /**
   * 打包产物数据边界：`win-unpacked/resources/**`。
   *
   * app.asar 走逐条目扫描（`getRawHeader` 枚举 → 按 offset/size 取内容 → 同一套
   * 规则），目录里其余文件走字节扫描。头部损坏、条目越界、unpacked 条目读不出来
   * 都会抛错，不会静默当成干净。
   *
   * portable 单文件刻意不在本步内：electron-builder 的 portable 目标用 NSIS +
   * `SetCompressor zlib` 打包（`app-builder-lib/out/targets/nsis/NsisTarget.js:267`），
   * 应用负载在 exe 里是压缩态，对它的原始字节做文本扫描只能看到自解压外壳，
   * 报「0 命中」等于把没看过的负载判成干净。它由同一份构建产出的
   * `win-unpacked/resources/app.asar` 条目扫描承担。
   */
  assert(
    unpackedAppAsar.startsWith(`${unpackedResourcesDirectory}${path.sep}`),
    `app.asar 必须位于 ${unpackedResourcesDirectory} 之内，否则打包产物边界扫不到它`,
  )
  await verifyReleaseArtifactBoundary('打包产物数据边界', [
    unpackedResourcesDirectory,
  ])

  await verifyPortableStartup()
  const glx = await verifyUnpackedWorkflows()

  await fs.writeFile(
    reportPath,
    `${JSON.stringify(
      {
        verifiedAt: new Date().toISOString(),
        platform: `${process.platform}-${process.arch}`,
        checks,
        reviewedReferences,
        artifacts: {
          portableExecutable: portableArtifact,
          unpackedExecutable: unpackedArtifact,
          appAsar: appAsarArtifact,
          glx,
        },
      },
      null,
      2,
    )}\n`,
    'utf8',
  )
  console.log(`发布验证通过，共 ${checks.length} 项。`)
  console.log(`验证报告：${reportPath}`)
}

if (process.argv.includes('--portable-sharp')) {
  // This branch owns only a fresh explicitly selected report directory.
  // Its failures must never enter the historical release/M13 report catch below.
  void verifyPortableSharp(process.argv.slice(2)).catch((error: unknown) => {
    console.error('Portable sharp 专项验证失败：', error)
    process.exitCode = 1
  })
} else {
  const verification = focusedM13 ? verifyM13Package() : focusedM13Exports ? verifyExportsOnly() : main()
  void verification.catch(async (error: unknown) => {
    const failureReportPath = focusedM13 ? focusedM13ReportPath : focusedM13Exports
      ? focusedM13ExportsReportPath : reportPath
    await fs.mkdir(verificationDirectory, { recursive: true }).catch(() => undefined)
    await fs.mkdir(path.dirname(failureReportPath), { recursive: true }).catch(() => undefined)
    await fs
      .writeFile(
        failureReportPath,
        `${JSON.stringify(
          {
            verifiedAt: new Date().toISOString(),
            platform: `${process.platform}-${process.arch}`,
            checks,
            failure: error instanceof Error ? error.message : String(error),
          },
          null,
          2,
        )}\n`,
        'utf8',
      )
      .catch(() => undefined)
    console.error('发布验证失败：', error)
    process.exitCode = 1
  })
}
