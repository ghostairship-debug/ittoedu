import { _electron as electron, chromium } from '@playwright/test'
import { prepareElectronLaunchEnvironment } from './electronLaunchEnvironment'
import { createGlxFixture, glxOutputPaths, verifyGlxFixture, verifyGlxOutputs, type GlxOutputPaths } from './glxReleaseFixture'
import { enterPackagedEditor, exportPackagedProject, openPackagedProject, reorderAndSave, verifyOfflinePage, watchPage } from './glxReleaseWorkflow'
import { execFile, spawn } from 'node:child_process'
import { existsSync, promises as fs } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import type { Browser, ElectronApplication, Page } from 'playwright'
import packageJson from '../package.json'
import { BACKGROUND_E2E_ENV } from '../src/main/windowVisibility'
import {
  APP_EXECUTABLE_NAME,
  APP_PRODUCT_NAME,
  APP_VERSION,
} from '../src/shared/constants'
import { collectFileArtifactEvidence } from './releaseArtifactEvidence'
import {
  assertEquivalentDirectoryEvidence,
  assertNoForbiddenPathReferences,
  collectDirectoryEvidence,
  summarizeDirectoryEvidence,
} from './windowsPortabilityEvidence'
import { windowsSourceLaunchContractIssues } from './windowsSourceLaunchContract'

interface VerificationCheck {
  name: string
  detail: string
  passed: true
}

interface OfflineResult {
  label: string
  screenshotPath: string
  screenshotSha256: string
  externalRequests: string[]
}

interface MovedApplicationIdentity {
  appPath: string
  execPath: string
  cwd: string
  userData: string
}

const execFileAsync = promisify(execFile)
const scriptDirectory = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(scriptDirectory, '..')
const releaseDirectory = path.join(projectRoot, 'release')
const sourceUnpackedDirectory = path.join(releaseDirectory, 'win-unpacked')
const sourceUnpackedExecutable = path.join(
  sourceUnpackedDirectory,
  `${APP_EXECUTABLE_NAME}.exe`,
)
const sourcePortableExecutable = path.join(
  releaseDirectory,
  `${APP_EXECUTABLE_NAME}-portable-${packageJson.version}.exe`,
)
const evidenceDirectory = path.join(
  releaseDirectory,
  'verification',
  'w3-portability',
)
const reportPath = path.join(evidenceDirectory, 'report.json')
const checks: VerificationCheck[] = []
const movedDeliveryDirectoryName = 'moved delivery 空格与中文'

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function pass(name: string, detail: string): void {
  checks.push({ name, detail, passed: true })
  console.log(`✓ ${name}：${detail}`)
}

function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate))
  return relative === '' || (
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  )
}

function assertTemporaryPath(
  isolatedRoot: string,
  candidate: string,
  description: string,
): void {
  assert(
    isWithin(isolatedRoot, candidate) && path.resolve(candidate) !== path.resolve(isolatedRoot),
    `${description} 不在 W3 临时隔离目录内：${candidate}`,
  )
}

function assertMovedDeliveryPath(
  isolatedRoot: string,
  deliveryDirectory: string,
  candidate: string,
  description: string,
): void {
  assertTemporaryPath(isolatedRoot, candidate, description)
  const relativeToIsolatedRoot = path.relative(isolatedRoot, candidate)
  assert(
    isWithin(deliveryDirectory, candidate),
    `${description} 未落在带空格和 Unicode 的移动交付目录：${candidate}`,
  )
  assert(
    relativeToIsolatedRoot === movedDeliveryDirectoryName ||
      relativeToIsolatedRoot.startsWith(`${movedDeliveryDirectoryName}${path.sep}`),
    `${description} 的实际相对路径未以移动交付目录开头：${relativeToIsolatedRoot}`,
  )
  assert(
    movedDeliveryDirectoryName.includes(' ') && /[^\x00-\x7F]/.test(movedDeliveryDirectoryName),
    '移动交付目录名称必须同时包含空格与 Unicode 字符',
  )
}

function assertEvidencePath(candidate: string, description: string): void {
  assert(
    isWithin(evidenceDirectory, candidate) && path.resolve(candidate) !== path.resolve(evidenceDirectory),
    `${description} 未落在 W3 持久 evidence 目录内：${candidate}`,
  )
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

async function writeWebPackageDirectory(
  directory: string,
  files: Readonly<Record<string, Uint8Array>>,
): Promise<void> {
  for (const [relativePath, bytes] of Object.entries(files)) {
    const destination = path.resolve(directory, ...relativePath.split('/'))
    assert(
      isWithin(directory, destination),
      `网页包试图写出隔离目录：${relativePath}`,
    )
    await fs.mkdir(path.dirname(destination), { recursive: true })
    await fs.writeFile(destination, bytes)
  }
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
  if (!match) throw new Error('未找到 Microsoft Edge，无法验证 file:// 离线交付物')
  return match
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
}

async function verifyMovedUnpackedApplication(
  isolatedRoot: string,
  movedProjectPath: string,
  outputs: GlxOutputPaths,
): Promise<{
  identity: MovedApplicationIdentity
  directory: ReturnType<typeof summarizeDirectoryEvidence>
  screenshotPath: string
  screenshotSha256: string
}> {
  const movedApplicationDirectory = path.join(isolatedRoot, 'moved-editor')
  const movedExecutable = path.join(
    movedApplicationDirectory,
    `${APP_EXECUTABLE_NAME}.exe`,
  )
  const profileDirectory = path.join(isolatedRoot, 'moved-editor-profile')

  const sourceEvidence = await collectDirectoryEvidence(sourceUnpackedDirectory)
  await fs.cp(sourceUnpackedDirectory, movedApplicationDirectory, {
    recursive: true,
    force: false,
    errorOnExist: true,
  })
  const movedEvidence = await collectDirectoryEvidence(movedApplicationDirectory)
  assertEquivalentDirectoryEvidence(sourceEvidence, movedEvidence)
  const directory = summarizeDirectoryEvidence(movedEvidence)
  pass(
    '目录版逐字节复制',
    `${directory.fileCount} 个文件、${directory.totalBytes} 字节，目录清单 SHA-256 ${directory.manifestSha256}`,
  )

  await fs.mkdir(profileDirectory, { recursive: true })
  prepareElectronLaunchEnvironment()
  const application = await electron.launch({
    executablePath: movedExecutable,
    cwd: isolatedRoot,
    args: [`--user-data-dir=${profileDirectory}`],
    env: {
      ...process.env,
      VITE_DEV_SERVER_URL: '',
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
      [BACKGROUND_E2E_ENV]: '1',
    },
    timeout: 60_000,
  })
  try {
    const page = await application.firstWindow({ timeout: 45_000 })
    const verify = watchPage(page)
    const identity = await application.evaluate(({ app }) => ({
      appPath: app.getAppPath(),
      execPath: process.execPath,
      cwd: process.cwd(),
      userData: app.getPath('userData'),
    }))
    assert(
      isWithin(movedApplicationDirectory, identity.appPath),
      `目录版仍从原仓库加载 appPath：${identity.appPath}`,
    )
    assert(
      path.resolve(identity.execPath) === path.resolve(movedExecutable),
      `目录版实际 execPath 不是复制后的 exe：${identity.execPath}`,
    )
    assert(
      path.resolve(identity.cwd) === path.resolve(isolatedRoot),
      `目录版继承了非隔离 cwd：${identity.cwd}`,
    )
    assert(
      isWithin(isolatedRoot, identity.userData),
      `目录版复用了当前用户数据目录：${identity.userData}`,
    )
    const desktop = { application, page }
    await openPackagedProject(desktop, movedProjectPath, 20)
    await reorderAndSave(page)
    await exportPackagedProject(desktop, outputs)
    verify()
    const screenshotPath = path.join(
      evidenceDirectory,
      'moved-unpacked-opened-project.png',
    )
    await page.screenshot({ path: screenshotPath, fullPage: true })
    const screenshot = await collectFileArtifactEvidence(screenshotPath)
    pass(
      '隔离目录版启动并打开移动工程',
      '已核对 execPath、appPath、cwd 和 userData，二十页 GLX 可重排、保存并离线交付，外部请求为零',
    )
    return {
      identity,
      directory,
      screenshotPath,
      screenshotSha256: screenshot.sha256,
    }
  } finally {
    await closeElectronApplication(application)
  }
}

async function availableLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close()
        reject(new Error('无法分配 Portable 验证端口'))
        return
      }
      server.close((error) => {
        if (error) reject(error)
        else resolve(address.port)
      })
    })
  })
}

async function connectPortableBrowser(
  port: number,
  childExited: () => boolean,
  stderr: () => string,
): Promise<Browser> {
  const deadline = Date.now() + 60_000
  let lastError: unknown
  while (Date.now() < deadline) {
    if (childExited()) {
      throw new Error(`复制后的 Portable 在连接前退出：${stderr()}`)
    }
    try {
      return await chromium.connectOverCDP(`http://127.0.0.1:${port}`, {
        timeout: 1_000,
      })
    } catch (error) {
      lastError = error
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
  throw new Error(`复制后的 Portable CDP 连接超时：${String(lastError)}`)
}

async function findEditorPage(browser: Browser): Promise<Page> {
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
  throw new Error('复制后的 Portable 已启动，但编辑器画布未加载')
}

async function verifyMovedPortableApplication(
  isolatedRoot: string,
): Promise<{
  sourceSha256: string
  movedSha256: string
  movedPath: string
}> {
  const portableDirectory = path.join(isolatedRoot, 'moved-portable')
  const movedPortableExecutable = path.join(
    portableDirectory,
    path.basename(sourcePortableExecutable),
  )
  const profileDirectory = path.join(isolatedRoot, 'moved-portable-profile')
  await fs.mkdir(portableDirectory, { recursive: true })
  await fs.mkdir(profileDirectory, { recursive: true })
  await fs.copyFile(sourcePortableExecutable, movedPortableExecutable)
  const [sourceArtifact, movedArtifact] = await Promise.all([
    collectFileArtifactEvidence(sourcePortableExecutable),
    collectFileArtifactEvidence(movedPortableExecutable),
  ])
  assert(
    sourceArtifact.sizeBytes === movedArtifact.sizeBytes &&
      sourceArtifact.sha256 === movedArtifact.sha256,
    'Portable.exe 复制后字节或 SHA-256 改变',
  )

  const port = await availableLoopbackPort()
  let stderr = ''
  const child = spawn(
    movedPortableExecutable,
    [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDirectory}`,
    ],
    {
      cwd: portableDirectory,
      env: {
        ...process.env,
        VITE_DEV_SERVER_URL: '',
        ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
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
    const page = await findEditorPage(browser)
    await enterPackagedEditor(page)
    const security = await page.evaluate(() => {
      const globals = window as unknown as Record<string, unknown>
      return {
        url: window.location.href,
        desktopApiFrozen:
          typeof globals.desktopAPI === 'object' &&
          Object.isFrozen(globals.desktopAPI),
        hasRequire: typeof globals.require !== 'undefined',
        hasProcess: typeof globals.process !== 'undefined',
        externalResources: performance
          .getEntriesByType('resource')
          .map((entry) => entry.name)
          .filter((url) => /^(?:https?|wss?):/i.test(url)),
      }
    })
    assert(
      security.url === 'courseware-editor://app/index.html',
      `Portable 主页 URL 错误：${security.url}`,
    )
    assert(security.desktopApiFrozen, 'Portable preload API 未冻结')
    assert(!security.hasRequire && !security.hasProcess, 'Portable 渲染器暴露 Node 全局')
    assert(
      security.externalResources.length === 0,
      `Portable 启动加载外部资源：${security.externalResources.join('；')}`,
    )
    pass(
      '复制后的 Portable.exe 启动',
      `${(movedArtifact.sizeBytes / 1024 / 1024).toFixed(1)} MB，SHA-256 ${movedArtifact.sha256}，隔离 cwd/profile，外部资源 0`,
    )
    return {
      sourceSha256: sourceArtifact.sha256,
      movedSha256: movedArtifact.sha256,
      movedPath: movedPortableExecutable,
    }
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
  }
}

async function verifyDocumentationContract(): Promise<void> {
  const [readme, guide, launcher, lockfile] = await Promise.all([
    fs.readFile(path.join(projectRoot, 'README.md'), 'utf8'),
    fs.readFile(path.join(projectRoot, 'docs', 'USER_GUIDE.md'), 'utf8'),
    fs.readFile(path.join(projectRoot, '启动果铃工作台.cmd'), 'utf8'),
    fs.readFile(path.join(projectRoot, 'package-lock.json'), 'utf8'),
  ])
  assert(guide.includes('启动果铃工作台.cmd'), '用户指南中的双击启动入口与发行目录不符')
  assert(readme.includes('Windows 10/11 x64') && readme.includes('Node.js') &&
    readme.includes('启动果铃工作台.cmd') && readme.includes('npm ci') && readme.includes('npm start'),
    'README 的 Windows 源码启动前提与命令不完整')
  assert(
    /call npm\.cmd ci/i.test(launcher) &&
      /node scripts[\\/]prepare-source-launch\.mjs/i.test(launcher) &&
      /node_modules\\electron\\dist\\electron\.exe/i.test(launcher),
    '双击入口未按文档执行锁定依赖、生产构建和 Electron 启动',
  )
  const sourceLaunchIssues = windowsSourceLaunchContractIssues(packageJson.scripts)
  assert(
    sourceLaunchIssues.length === 0,
    `package.json 的 npm start/build:desktop 与文档不一致：${sourceLaunchIssues.join('；')}`,
  )
  const parsedLockfile = JSON.parse(lockfile) as { lockfileVersion?: number }
  assert(
    typeof parsedLockfile.lockfileVersion === 'number',
    'package-lock.json 缺少 lockfileVersion',
  )
  pass(
    '文档与启动入口静态一致性',
    'README/用户指南、CMD、package scripts 与 package-lock 的 Windows 源码启动合同一致',
  )
}

async function verifyMovedGlx(isolatedRoot: string) {
  const authoring = path.join(isolatedRoot, 'original')
  const staging = path.join(isolatedRoot, 'export')
  const destination = path.join(isolatedRoot, movedDeliveryDirectoryName)
  await fs.mkdir(authoring)
  await fs.mkdir(staging)
  const { project } = glxOutputPaths(authoring)
  await createGlxFixture(project)
  await fs.rename(authoring, destination)
  const moved = glxOutputPaths(destination)
  assertMovedDeliveryPath(isolatedRoot, destination, moved.project, '移动工程')
  assert(!existsSync(authoring), '工程移动后仍可访问原始目录')

  const movedApplication = await verifyMovedUnpackedApplication(isolatedRoot, moved.project, glxOutputPaths(staging))
  const verified = await verifyGlxFixture(moved.project, true)
  pass('移动保存后重开', `重新读取 ${verified.pages} 页、${verified.entries} 个工程条目，所有原件和视频完整`)

  // Move the actual exports after the application closes. Each reader has
  // only its own local media directory when loaded in a fresh browser page.
  const reader = path.join(destination, '离线网页')
  await fs.rename(staging, reader)
  assert(!existsSync(staging), '交付目录移动后仍可访问导出位置')
  const files = glxOutputPaths(reader)
  const { archive, html, packagedHtml } = await verifyGlxOutputs(files)
  const webRoot = path.join(destination, '解压网页包')
  for (const file of [files.original, files.html, files.zip, webRoot]) {
    assertMovedDeliveryPath(isolatedRoot, destination, file, '移动交付物')
  }
  await writeWebPackageDirectory(webRoot, archive)
  for (const [label, content] of [['离线网页', html], ['网页包', packagedHtml]]) {
    assertNoForbiddenPathReferences(label, content, [projectRoot, isolatedRoot])
  }
  const browser = await chromium.launch({ executablePath: systemEdgePath(), headless: true })
  const offline: OfflineResult[] = []
  try {
    for (const [label, entry, screenshot] of [
      ['移动后的离线网页', files.html, 'moved-single-html.png'],
      ['移动后的网页包', path.join(webRoot, 'index.html'), 'moved-web-package.png'],
    ]) {
      const screenshotPath = path.join(evidenceDirectory, screenshot)
      const externalRequests = await verifyOfflinePage(browser, entry, screenshotPath)
      const { sha256: screenshotSha256 } = await collectFileArtifactEvidence(screenshotPath)
      offline.push({ label, screenshotPath, screenshotSha256, externalRequests })
    }
  } finally { await browser.close() }
  pass('移动交付物 file:// 离线互动', 'Edge 断网打开网页及解压包，两者均可跳转、实验、答题并解码视频，外部请求为零')

  const evidence = await fs.mkdtemp(path.join(evidenceDirectory, 'glx-'))
  assertEvidencePath(evidence, '移动工程与交付物')
  await fs.cp(destination, evidence, { recursive: true, force: false, errorOnExist: true })
  const source = await collectDirectoryEvidence(destination)
  assertEquivalentDirectoryEvidence(source, await collectDirectoryEvidence(evidence))
  const persistent = glxOutputPaths(path.join(evidence, '离线网页'))
  const lesson = {
    projectArtifact: await collectFileArtifactEvidence(glxOutputPaths(evidence).project),
    htmlArtifact: await collectFileArtifactEvidence(persistent.html),
    webPackageArtifact: await collectFileArtifactEvidence(persistent.zip),
    webPackageDirectory: summarizeDirectoryEvidence(await collectDirectoryEvidence(path.join(evidence, '解压网页包'))),
    offline,
  }
  pass('移动交付物副本', `工程、原件、网页、视频及网页包共 ${source.length} 份文件，与移动后的目录内容一致`)
  return { movedApplication, lesson }
}

async function main(): Promise<void> {
  let isolatedRoot = ''
  let failure: string | undefined
  let result: Record<string, unknown> = {}
  try {
    assert(process.platform === 'win32', 'W3 Windows 可移植性验证只能在 Windows 上运行')
    assert(process.arch === 'x64', `W3 目标为 Windows x64，当前为 ${process.arch}`)
    assert(APP_VERSION === packageJson.version, '源码应用版本与 package.json 不一致')
    assert(APP_PRODUCT_NAME === '果铃工作台', '产品名称不是果铃工作台')
    for (const requiredPath of [
      sourceUnpackedExecutable,
      sourcePortableExecutable,
    ]) {
      assert(existsSync(requiredPath), `W3 验证缺少前置产物：${requiredPath}`)
    }

    await fs.mkdir(evidenceDirectory, { recursive: true })
    isolatedRoot = await fs.mkdtemp(path.join(tmpdir(), 'ittoedu-w3-portability-'))
    assert(!isWithin(projectRoot, isolatedRoot), '隔离工作区意外位于源码仓库内')
    assert(
      isWithin(tmpdir(), isolatedRoot),
      `隔离工作区不在系统临时目录内：${isolatedRoot}`,
    )
    console.log(`W3 隔离工作区：${isolatedRoot}`)

    await verifyDocumentationContract()
    const { movedApplication, lesson } = await verifyMovedGlx(isolatedRoot)
    const movedPortable = await verifyMovedPortableApplication(isolatedRoot)

    result = {
      host: {
        platform: `${process.platform}-${process.arch}`,
        node: process.version,
        windowsRelease: (await import('node:os')).release(),
        windowsVersion: (await import('node:os')).version(),
      },
      application: {
        productName: APP_PRODUCT_NAME,
        version: APP_VERSION,
      },
      isolation: {
        workspaceWasOutsideProjectRoot: true,
        exportedReaderMovedBeforeOpen: true,
        authoringOriginAbsentAfterMove: true,
        keptAfterRun: process.env.W3_KEEP_ISOLATED_WORKSPACE === '1',
      },
      lesson: {
        movedDeliveryDirectory: {
          name: movedDeliveryDirectoryName,
          hasSpace: movedDeliveryDirectoryName.includes(' '),
          hasUnicode: /[^\x00-\x7F]/.test(movedDeliveryDirectoryName),
        },
        projectArtifact: lesson.projectArtifact,
        htmlArtifact: lesson.htmlArtifact,
        webPackageArtifact: lesson.webPackageArtifact,
        webPackageDirectory: lesson.webPackageDirectory,
        offline: lesson.offline,
      },
      movedApplication: {
        directory: movedApplication.directory,
        screenshotPath: movedApplication.screenshotPath,
        screenshotSha256: movedApplication.screenshotSha256,
        isolation: {
          appPathWithinCopiedApplication: true,
          execPathWasCopiedExecutable: true,
          cwdWasIsolated: true,
          userDataWasIsolated: true,
        },
      },
      movedPortable: {
        sourceSha256: movedPortable.sourceSha256,
        movedSha256: movedPortable.movedSha256,
        fileName: path.basename(movedPortable.movedPath),
      },
      limitations: [
        '本验证在当前 Windows x64 主机的系统临时目录运行；它不能证明另一台全新 Windows 的环境、驱动、权限或安全软件行为。',
        'README/CMD/package scripts 的启动合同已静态核对，但没有在另一台无 node_modules 的机器上执行首次 npm ci。',
        '自动化结果最多为 engineering candidate；可见界面质量、真实课堂操作和内部产品 accepted 仍需明确人类验收。',
      ],
    }
    pass(
      'W3 自动化结论边界',
      '同机隔离复制/断源/移动/离线工程证据通过；不冒充另一台干净 Windows 或人工 accepted',
    )
  } catch (error) {
    failure = error instanceof Error ? error.stack ?? error.message : String(error)
    throw error
  } finally {
    const report = {
      reportVersion: 1,
      verifiedAt: new Date().toISOString(),
      status: failure ? 'failed' : 'engineering-candidate',
      checks,
      ...result,
      ...(failure ? { failure } : {}),
    }
    await fs.mkdir(evidenceDirectory, { recursive: true }).catch(() => undefined)
    await fs
      .writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
      .catch(() => undefined)

    if (isolatedRoot && process.env.W3_KEEP_ISOLATED_WORKSPACE !== '1') {
      assert(
        isWithin(tmpdir(), isolatedRoot),
        `拒绝删除系统临时目录以外的 W3 隔离工作区：${isolatedRoot}`,
      )
      const removed = await removeDirectoryWithRetries(isolatedRoot)
      if (!removed) console.warn(`警告：未能清理隔离工作区 ${isolatedRoot}`)
    }
  }

  console.log(`W3 Windows 可移植性验证通过，共 ${checks.length} 项。`)
  console.log(`验证报告：${reportPath}`)
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : ''
if (invokedPath === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error('W3 Windows 可移植性验证失败：', error)
    process.exitCode = 1
  })
}
