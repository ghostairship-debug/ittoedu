import { moduleImportReferences } from '../../../shared/runtime/moduleImportReferences'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { threeModule } from './threeModule'
import { loadRuntimeEsbuild } from '../../../core/delivery/esbuildRuntime'

const BARE_PACKAGE = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*(?:@[a-z0-9._~^+-]+)?(?:\/[a-z0-9._~@+-]+)*$/i
const ESM_ORIGIN = 'https://esm.sh'
const inFlight = new Map<string, Promise<Buffer | undefined>>()

export interface ThirdPartyModuleOptions {
  entry?: string
  cacheDir?: string
  fetcher?: typeof fetch
  allowRemote?: boolean
}

export function isBarePackageSpecifier(specifier: string): boolean {
  if (!specifier || specifier.length > 160) return false
  if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.includes('..')
    || specifier.includes('?') || specifier.includes('#') || specifier.includes('\\') || specifier.includes(':'))
    return false
  if (specifier === 'three' || specifier.startsWith('guoling/')) return false
  return BARE_PACKAGE.test(specifier)
}

const installedRoot = path.resolve(__dirname, '../../../..')

async function installedVersion(root: string, name: string): Promise<string | undefined> {
  const file = path.join(root, 'node_modules', name, 'package.json')
  const manifest = await readFile(file, 'utf8').catch(() => undefined)
  if (manifest) return JSON.parse(manifest).version
}

export async function threeVersion(): Promise<string> {
  if (__filename.endsWith('.js')) return readFile(path.join(__dirname, 'three.version'), 'utf8')
  const version = await installedVersion(installedRoot, 'three')
  if (!version) throw new Error('未找到本机 three 版本')
  return version
}

function packageParts(specifier: string) {
  const [, name, version, subpath] = /^((?:@[^/]+\/)?[^@/]+)(?:@([^/]+))?(.*)$/.exec(specifier)!
  return { name: name!, version, subpath: subpath! }
}

async function resolveCacheDir(explicit?: string): Promise<string> {
  if (explicit) return explicit
  if (process.env.GUOLING_MODULE_CACHE_DIR) return process.env.GUOLING_MODULE_CACHE_DIR
  if (process.versions.electron) {
    try {
      const { app } = await import('electron')
      return path.join(app.getPath('userData'), 'workbench-v2', 'module-cache')
    } catch { /* fall through to tmpdir */ }
  }
  return path.join(os.tmpdir(), 'guoling-module-cache')
}

async function findLocalPackage(name: string, version?: string, entry?: string) {
  const candidates = new Set<string>()
  if (entry) {
    let dir = path.dirname(path.resolve(entry))
    while (!candidates.has(dir)) { candidates.add(dir); dir = path.dirname(dir) }
  }
  candidates.add(installedRoot)
  for (const root of candidates) {
    const actual = await installedVersion(root, name)
    if (actual && (!version || actual === version)) return { root, version: actual }
  }
}

async function bundleFromLocal(specifier: string, root: string): Promise<Buffer> {
  const { build } = await loadRuntimeEsbuild()
  const external = specifier.startsWith('three/') ? ['three'] : []
  const result = await build({
    absWorkingDir: root,
    entryPoints: [specifier],
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    minify: true,
    charset: 'utf8',
    external,
    write: false,
  })
  return Buffer.from(result.outputFiles[0].contents)
}

function stripSourceMapComment(code: string): string {
  return code.replace(/\n?\/\/# sourceMappingURL=[^\r\n]*\s*$/u, '')
}

async function fetchEsmBundle(specifier: string, fetcher: typeof fetch) {
  const { name, subpath } = packageParts(specifier)
  const isThreeAddon = name === 'three' && !!subpath
  let url = `${ESM_ORIGIN}/${specifier}?${isThreeAddon ? 'external=three&' : ''}bundle&target=es2022`
  let version: string | undefined
  let code = ''
  for (let hop = 0; hop < 3; hop++) {
    const response = await fetcher(url, { signal: AbortSignal.timeout(45_000) })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const contentType = response.headers.get('content-type') ?? ''
    if (contentType && !/javascript|ecmascript|text\/plain/i.test(contentType))
      throw new Error(`非 JS 响应类型：${contentType}`)
    code = stripSourceMapComment(await response.text())
    for (const source of [url, response.url, response.headers.get('x-esm-path')]) {
      const part = source?.split('/' + name + '@')[1]
      version = part?.match(/^(\d+\.\d+\.\d+(?:-[\w.-]+)?)(?:[/?]|$)/)?.[1] ?? version
    }
    const sources = [...new Set(moduleImportReferences(code).flatMap(ref => ref.reference ?? []))]
    const allowed = isThreeAddon ? new Set(['three']) : new Set<string>()
    const unresolved = sources.filter(s => !allowed.has(s))
    if (!unresolved.length) return { bytes: Buffer.from(code, 'utf8'), version }
    const next = unresolved.length === 1 && unresolved[0]!.startsWith('/') ? unresolved[0] : undefined
    if (!next) throw new Error(`模块仍含未打包外部依赖：${unresolved.slice(0, 3).join('、')}`)
    url = `${ESM_ORIGIN}${next}`
  }
  throw new Error('模块重定向层级过多，未能获得自包含 ESM 包')
}

async function writeCacheAtomic(file: string, bytes: Buffer) {
  await mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${randomUUID()}.tmp`
  await writeFile(tmp, bytes)
  try { await rename(tmp, file) }
  catch { await unlink(tmp).catch(() => {}) }
}

/** Mechanically resolve, bundle and disk-cache any bare npm browser ESM module
 * so preview, video capture and offline standalone export work without CDN. */
export async function resolveThirdPartyModule(specifier: string, options: ThirdPartyModuleOptions = {}): Promise<Buffer | undefined> {
  if (!isBarePackageSpecifier(specifier)) return undefined
  const { name, subpath, version: requested } = packageParts(specifier)
  if (name === 'three' && !subpath && requested === await threeVersion()) return threeModule()
  const cacheDir = await resolveCacheDir(options.cacheDir)
  const version = requested ?? (name === 'three' ? await threeVersion() : undefined)
  const local = await findLocalPackage(name, version, options.entry)
  const hash = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 24)
  const request = name + (version ? '@' + version : '') + subpath
  const project = options.entry ? path.dirname(path.resolve(options.entry)) : ''
  const lock = path.join(cacheDir, hash(JSON.stringify([project, request])) + '.json')
  const file = (source: string, actual: string) => path.join(cacheDir, hash(JSON.stringify([source, name, actual, subpath])) + '.mjs')
  const remote = options.allowRemote ?? (!!options.fetcher || !process.env.VITEST || process.env.GUOLING_ALLOW_REMOTE_MODULES === '1')
  const dedupeKey = JSON.stringify([lock, local, remote])
  const existing = inFlight.get(dedupeKey)
  if (existing) return existing
  const task = (async () => {
    const pin = await readFile(lock, 'utf8').then(data => JSON.parse(data)).catch(() => undefined)
    async function remember(source: string, version: string, bytes: Buffer) {
      if (pin?.source !== source || pin?.version !== version)
        await writeCacheAtomic(lock, Buffer.from(JSON.stringify({ request, source, version })))
      return bytes
    }
    if (local) {
      const target = file(local.root, local.version)
      const cached = await readFile(target).catch(() => undefined)
      if (cached?.length) return remember(local.root, local.version, cached)
      try {
        const bytes = await bundleFromLocal(name + subpath, local.root)
        await writeCacheAtomic(target, bytes)
        return remember(local.root, local.version, bytes)
      } catch (error) { if (!remote && pin?.source !== ESM_ORIGIN) throw error }
    }
    if (pin?.request === request && (!local || pin.version === local.version)) {
      const cached = await readFile(file(pin.source, pin.version)).catch(() => undefined)
      if (cached?.length) return cached
    }
    if (!remote) return undefined
    try {
      const result = await fetchEsmBundle(local ? name + '@' + local.version + subpath : request, options.fetcher ?? fetch)
      const actual = result.version ?? 'content-' + hash(result.bytes.toString())
      await writeCacheAtomic(file(ESM_ORIGIN, actual), result.bytes)
      return remember(ESM_ORIGIN, actual, result.bytes)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`无法自动获取并打包第三方模块 "${specifier}"：${message}`)
    }
  })()
  inFlight.set(dedupeKey, task)
  try { return await task }
  finally { inFlight.delete(dedupeKey) }
}
