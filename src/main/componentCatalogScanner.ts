import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { AvailableComponentCatalogPackage, ComponentCatalogIssue, ComponentCatalogPackage, ComponentCatalogPackageFile, ComponentCatalogSourceSnapshot, ComponentCatalogTrust } from '../shared/componentCatalog'
import { exportComponentLibraryArchive, importComponentLibraryArchive } from '../core/components/library/archive'
import type { ComponentLibraryArchiveMetadata } from '../core/components/library/archive'
import type { ComponentLibraryEntry } from '../shared/contracts/component-platform/library'
import { componentCatalogPackageSchema } from '../shared/componentCatalog'

export class ComponentCatalogScanError extends Error {
  constructor(readonly code: 'catalog-unreadable' | 'catalog-invalid', message: string, options?: ErrorOptions) { super(message, options); this.name = 'ComponentCatalogScanError' }
}
export interface ScannedComponentCatalogSource {
  source: ComponentCatalogSourceSnapshot
  rootPath: string
  packages: AvailableComponentCatalogPackage[]
  issues: ComponentCatalogIssue[]
  packageIndex: ReadonlyMap<string, ComponentCatalogPackage>
  memoryPackages?: ReadonlyMap<string, Uint8Array>
}
export const catalogPackageIdentity = (id: string, version: string) => `${id}@${version}`
export const catalogSourceId = (root: string) => `component-catalog:${createHash('sha256').update(path.resolve(root).toLocaleLowerCase('en-US')).digest('hex').slice(0, 24)}`
export async function resolveCatalogFilePath(root: string, relative: string): Promise<string> {
  const [realRoot, realFile] = await Promise.all([fs.realpath(root), fs.realpath(path.resolve(root, relative))])
  const relation = path.relative(realRoot, realFile)
  if (!relation || relation === '..' || relation.startsWith(`..${path.sep}`) || path.isAbsolute(relation)) throw new Error(`目录路径越界：${relative}`)
  return realFile
}
export async function readCatalogFile(file: string): Promise<Uint8Array> {
  if (!(await fs.stat(file)).isFile()) throw new Error('路径不是文件')
  return Uint8Array.from(await fs.readFile(file))
}
export function libraryCatalogPackage(entry: ComponentLibraryEntry, version: string, packagePath: string, bytes: Uint8Array, metadata?: ComponentLibraryArchiveMetadata): ComponentCatalogPackage {
  return { packageId: entry.id, version, name: entry.title, description: metadata?.description ?? `可编辑组件 · ${entry.example.rootIds.length} 个根对象`,
    subject: [...(metadata?.subject ?? [])], schoolStage: [...(metadata?.schoolStage ?? [])], tags: [...(metadata?.tags ?? [])], packagePath, thumbnailPath: '', sha256: createHash('sha256').update(bytes).digest('hex'),
    componentSchemaVersion: entry.schemaVersion, runtimeApiVersion: 5, renderMode: 'dom', supportedScopes: ['scene', 'global'],
    quality: 'experimental', maintainer: '本地组件作者', verifiedCases: [], ...(metadata?.sourceCourse ? { source: { kind: 'local', reference: metadata.sourceCourse } as const } : {}) }
}

const metadataRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

function libraryFacts(entry: ComponentLibraryEntry): NonNullable<AvailableComponentCatalogPackage['library']> {
  return { kind: entry.kind ?? 'objects', ...(entry.usage ? { usage: structuredClone(entry.usage) } : {}),
    inputs: structuredClone(entry.inputs ?? []), counts: { objects: Object.keys(entry.example.instances).length,
      definitions: Object.keys(entry.definitions).length, assets: Object.keys(entry.assets).length,
      sourceFiles: Object.values(entry.resources.components).reduce((count, files) => count + Object.keys(files).length, 0) } }
}

const evidenceFields = ['quality', 'verifiedCases', 'verifiedAt', 'releaseBlockers'] as const
const evidencePaths = new Set<string>([...evidenceFields, 'license'])

/** Evidence is accepted together and only describes the current archive's identity and bytes. */
function enrichCatalogEvidence(pkg: ComponentCatalogPackage, extra: Partial<ComponentCatalogPackage>): string | undefined {
  if (!evidenceFields.some(field => extra[field] !== undefined)) return
  const proposed = { ...pkg }
  for (const field of evidenceFields) {
    if (extra[field] === undefined) continue
    const parsed = componentCatalogPackageSchema.shape[field].safeParse(extra[field])
    if (!parsed.success) return `catalog.${field} 格式不可用，质量与验证声明已忽略；组件内容仍可使用。`
    Object.assign(proposed, { [field]: parsed.data })
  }
  // Archive-only entries may lack thumbnails or use identities outside the catalog envelope.
  // Reuse the catalog's joint evidence rules without imposing unrelated envelope requirements.
  const checked = componentCatalogPackageSchema.safeParse(proposed)
  const issues = checked.success ? [] : checked.error.issues.filter(issue => evidencePaths.has(String(issue.path[0])))
  if (issues.length) return `目录质量与验证声明组合不可用：${issues.map(issue => issue.message).join('；')}；声明已忽略，组件内容仍可使用。`
  const claimsEvidence = proposed.quality === 'candidate' || proposed.quality === 'stable' || proposed.verifiedCases.length > 0 || proposed.verifiedAt !== undefined
  if (claimsEvidence && extra.sha256 !== pkg.sha256) return '目录质量与验证声明未绑定当前组件包的 SHA-256，声明已忽略；组件内容仍可使用。'
  pkg.quality = proposed.quality
  pkg.verifiedCases = proposed.verifiedCases
  if (proposed.verifiedAt !== undefined) pkg.verifiedAt = proposed.verifiedAt
  if (proposed.releaseBlockers !== undefined) pkg.releaseBlockers = proposed.releaseBlockers
}

/** Archives are the source; optional catalog metadata enriches discovery without blocking usable files. */
export async function scanComponentCatalogDirectory(rootPath: string, trust: ComponentCatalogTrust): Promise<ScannedComponentCatalogSource> {
  const root = path.resolve(rootPath), sourceId = catalogSourceId(root), issues: ComponentCatalogIssue[] = []
  let metadata: { name?: string; packages?: unknown } = {}
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(path.join(root, 'catalog.json'), 'utf8'))
    if (metadataRecord(parsed)) metadata = parsed
    else issues.push({ sourceId, sourceLabel: path.basename(root), code: 'catalog-invalid', message: 'catalog.json 不是元数据记录，已忽略；组件包仍按原文件读取。' })
  } catch { /* metadata is optional */ }
  const label = typeof metadata.name === 'string' ? metadata.name : path.basename(root), packages: AvailableComponentCatalogPackage[] = [], index = new Map<string, ComponentCatalogPackage>()
  const packageMetadata: Partial<ComponentCatalogPackage>[] = []
  if (Array.isArray(metadata.packages)) metadata.packages.forEach((item, itemIndex) => {
    if (metadataRecord(item)) packageMetadata.push(item)
    else issues.push({ sourceId, sourceLabel: label, code: 'catalog-invalid', message: `catalog.json packages[${itemIndex}] 不是元数据记录，已忽略；组件包仍按原文件读取。` })
  })
  let entries: string[]
  try { entries = await fs.readdir(root, { recursive: true }) } catch (cause) { throw new ComponentCatalogScanError('catalog-unreadable', '组件目录无法读取。', { cause }) }
  for (const relative of entries.filter(file => file.toLowerCase().endsWith('.h5component'))) {
    try {
      const bytes = await readCatalogFile(await resolveCatalogFilePath(root, relative))
      const archive = importComponentLibraryArchive(bytes)
      const pkg = libraryCatalogPackage(archive.entry, archive.version, relative.replaceAll('\\', '/'), bytes, archive.metadata)
      for (const diagnostic of archive.diagnostics ?? []) issues.push({ sourceId, sourceLabel: label, packageId: pkg.packageId, code: 'catalog-invalid', message: `${relative}：${diagnostic.message}` })
      const extra = packageMetadata.find(item => item.packageId === pkg.packageId && item.version === pkg.version)
      if (extra?.sha256 !== undefined && extra.sha256 !== pkg.sha256) {
        issues.push({ sourceId, sourceLabel: label, packageId: pkg.packageId, code: 'package-hash-mismatch', message: `${relative}：组件包 SHA-256 与目录声明不一致。` })
        continue
      }
      if (extra) for (const field of ['description', 'subject', 'schoolStage', 'tags', 'category', 'thumbnailPath', 'license', 'source'] as const) {
        if (extra[field] === undefined) continue
        const parsed = componentCatalogPackageSchema.shape[field].safeParse(extra[field])
        if (parsed.success) Object.assign(pkg, { [field]: parsed.data })
        else issues.push({ sourceId, sourceLabel: label, packageId: pkg.packageId, code: 'catalog-invalid', message: `${relative}：catalog.${field} 格式不可用，已忽略；组件内容仍可使用。` })
      }
      const evidenceIssue = extra && enrichCatalogEvidence(pkg, extra)
      if (evidenceIssue) issues.push({ sourceId, sourceLabel: label, packageId: pkg.packageId, code: 'catalog-invalid', message: `${relative}：${evidenceIssue}` })
      let thumbnailDataUrl: string | undefined
      if (pkg.thumbnailPath) {
        try {
          const thumbnail = await readCatalogFile(await resolveCatalogFilePath(root, pkg.thumbnailPath))
          const extension = path.extname(pkg.thumbnailPath).slice(1).toLowerCase()
          thumbnailDataUrl = `data:image/${extension === 'svg' ? 'svg+xml' : extension === 'jpg' ? 'jpeg' : extension};base64,${Buffer.from(thumbnail).toString('base64')}`
        } catch (cause) { issues.push({ sourceId, sourceLabel: label, packageId: pkg.packageId, code: 'thumbnail-unreadable', message: `缩略图缺失；组件仍可使用：${String(cause)}` }) }
      }
      const identity = catalogPackageIdentity(pkg.packageId, pkg.version), existing = index.get(identity)
      if (existing) {
        issues.push({ sourceId, sourceLabel: label, packageId: pkg.packageId, code: 'catalog-invalid', message: `${relative}：同一组件版本已有 ${existing.packagePath}；目录显示和读取均使用该记录，其余原文件保留。` })
        continue
      }
      index.set(identity, pkg)
      packages.push({ ...pkg, sourceId, sourceLabel: label, sourceTrust: trust, thumbnailDataUrl, library: libraryFacts(archive.entry) })
    } catch (cause) { issues.push({ sourceId, sourceLabel: label, code: 'package-unreadable', message: `${relative}：${cause instanceof Error ? cause.message : String(cause)}` }) }
  }
  return { source: { sourceId, label, trust, packageCount: packages.length }, rootPath: root, packages, issues, packageIndex: index }
}

export function createBuiltInCatalogSource(root: string, entries: ComponentLibraryEntry[]): ScannedComponentCatalogSource {
  const sourceId = 'component-catalog:builtins-v10', label = '内置组件', memoryPackages = new Map<string, Uint8Array>()
  const packages = entries.map(entry => {
    const version = Object.values(entry.definitions)[0]?.version ?? '1.0.0', bytes = exportComponentLibraryArchive(entry, version)
    memoryPackages.set(catalogPackageIdentity(entry.id, version), bytes)
    return { ...libraryCatalogPackage(entry, version, `builtin/${encodeURIComponent(entry.id)}.h5component`, bytes), sourceId, sourceLabel: label, sourceTrust: 'built-in' as const, library: libraryFacts(entry) }
  })
  return { source: { sourceId, label, trust: 'built-in', packageCount: packages.length }, rootPath: root, packages, issues: [],
    packageIndex: new Map(packages.map(pkg => [catalogPackageIdentity(pkg.packageId, pkg.version), pkg])), memoryPackages }
}
export async function readCatalogComponentPackage(source: ScannedComponentCatalogSource, packageId: string, version: string): Promise<ComponentCatalogPackageFile> {
  const identity = catalogPackageIdentity(packageId, version), pkg = source.packageIndex.get(identity)
  if (!pkg) throw new Error('组件目录条目已不存在，请刷新。')
  const bytes = source.memoryPackages?.get(identity) ?? await readCatalogFile(await resolveCatalogFilePath(source.rootPath, pkg.packagePath))
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  if (sha256 !== pkg.sha256) throw new Error('组件文件 SHA-256 已改变，请刷新目录。')
  const archive = importComponentLibraryArchive(bytes)
  if (archive.entry.id !== packageId || archive.version !== version) throw new Error('组件文件身份已改变，请刷新目录。')
  return { sourceId: source.source.sourceId, sourceLabel: source.source.label, sourceTrust: source.source.trust, packageId, version,
    sha256, name: path.basename(pkg.packagePath), bytes: Uint8Array.from(bytes) }
}
