import { parse } from 'acorn'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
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

function packageName(specifier: string): string {
  const parts = specifier.split('/')
  const head = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!
  const at = head.startsWith('@') ? head.indexOf('@', 1) : head.indexOf('@')
  return at > 0 ? head.slice(0, at) : head
}

function stripVersion(specifier: string): string {
  const parts = specifier.split('/')
  const idx = specifier.startsWith('@') ? 1 : 0
  const seg = parts[idx]
  if (!seg) return specifier
  const at = seg.indexOf('@')
  if (at > 0) parts[idx] = seg.slice(0, at)
  return parts.join('/')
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

async function findLocalPackageRoot(specifier: string, entry?: string): Promise<string | undefined> {
  if (/@[0-9]/.test(specifier.replace(/^@[^/]+\//, ''))) return undefined
  const pkg = packageName(specifier)
  const candidates: string[] = []
  if (entry) {
    let dir = path.dirname(path.resolve(entry))
    for (let depth = 0; depth < 6; depth++) {
      candidates.push(dir)
      const parent = path.dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  }
  if (!__filename.endsWith('.js')) candidates.push(path.resolve(__dirname, '../../../..'))
  for (const root of candidates) {
    const target = path.join(root, 'node_modules', ...pkg.split('/'))
    if (await stat(target).then(s => s.isDirectory(), () => false)) return root
  }
  return undefined
}

async function bundleFromLocal(specifier: string, root: string): Promise<Buffer> {
  const { build } = await loadRuntimeEsbuild()
  const external = specifier.startsWith('three/') ? ['three'] : []
  const result = await build({
    absWorkingDir: root,
    entryPoints: [stripVersion(specifier)],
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

function externalSources(code: string): string[] {
  const program = parse(code, { ecmaVersion: 'latest', sourceType: 'module' })
  const sources: string[] = []
  for (const item of program.body) {
    if ((item.type === 'ImportDeclaration' || item.type === 'ExportAllDeclaration' || item.type === 'ExportNamedDeclaration')
      && item.source && typeof item.source.value === 'string') {
      sources.push(item.source.value)
    }
  }
  return [...new Set(sources)]
}

function stripSourceMapComment(code: string): string {
  return code.replace(/\n?\/\/# sourceMappingURL=[^\r\n]*\s*$/u, '')
}

async function fetchEsmBundle(specifier: string, fetcher: typeof fetch): Promise<Buffer> {
  const isThreeAddon = specifier.startsWith('three/')
  const entryPath = isThreeAddon
    ? `three@0.185.0/${specifier.slice('three/'.length)}?external=three&bundle&target=es2022`
    : `${specifier}?bundle&target=es2022`
  let url = `${ESM_ORIGIN}/${entryPath}`
  let code = ''
  for (let hop = 0; hop < 3; hop++) {
    const response = await fetcher(url, { signal: AbortSignal.timeout(45_000) })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const contentType = response.headers.get('content-type') ?? ''
    if (contentType && !/javascript|ecmascript|text\/plain/i.test(contentType))
      throw new Error(`非 JS 响应类型：${contentType}`)
    code = stripSourceMapComment(await response.text())
    const sources = externalSources(code)
    const allowed = isThreeAddon ? new Set(['three']) : new Set<string>()
    const unresolved = sources.filter(s => !allowed.has(s))
    if (!unresolved.length) return Buffer.from(code, 'utf8')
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
  const cacheDir = await resolveCacheDir(options.cacheDir)
  const key = createHash('sha256').update(specifier).digest('hex').slice(0, 24)
  const safeName = specifier.replace(/[^a-z0-9._-]+/gi, '_').slice(0, 48)
  const cacheFile = path.join(cacheDir, `${safeName}-${key}.mjs`)
  const dedupeKey = `${cacheFile}::${options.entry ?? ''}::${options.allowRemote ?? ''}`

  const existing = inFlight.get(dedupeKey)
  if (existing) return existing

  const task = (async () => {
    const cached = await readFile(cacheFile).catch(() => undefined)
    if (cached?.length) return cached

    const localRoot = await findLocalPackageRoot(specifier, options.entry)
    if (localRoot) {
      try {
        const bundled = await bundleFromLocal(specifier, localRoot)
        await writeCacheAtomic(cacheFile, bundled)
        return bundled
      } catch { /* fall through to remote if permitted */ }
    }

    const remoteAllowed = options.allowRemote ?? (!!options.fetcher || !process.env.VITEST || process.env.GUOLING_ALLOW_REMOTE_MODULES === '1')
    if (!remoteAllowed) return undefined

    try {
      const bytes = await fetchEsmBundle(specifier, options.fetcher ?? fetch)
      await writeCacheAtomic(cacheFile, bytes)
      return bytes
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`无法自动获取并打包第三方模块 "${specifier}"：${message}`)
    }
  })()

  inFlight.set(dedupeKey, task)
  try { return await task }
  finally { inFlight.delete(dedupeKey) }
}
