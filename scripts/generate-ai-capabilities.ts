import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripTypeScriptTypes } from 'node:module'
import { z } from 'zod'
import { nodeSchemas } from '../src/main/workbench/execution/thin/nodeSchemas'
import { ordinaryTools, ordinaryToolRoute } from '../src/core/tools/ordinaryTools'
import { describeExtensionTools } from '../src/core/tools/ToolCatalog'
import { loadToolsDefinition } from '../src/core/tools/ToolRegistration'
import { workflowTool } from '../src/core/tools/WorkflowTools'
import { creationEntry } from '../src/main/workbench/execution/creationEntry'
import { projectDocumentSchemas } from '../src/core/v2/guolingProject'
import { courseAgentBundledSkills } from '../src/shared/courseAgentSkills'
import { capabilityCarriers as carriers, capabilityOwners as owners, capabilitySurfaces as surfaces,
  courseAgentCapabilityDiskIndex, courseAgentCapabilityQueryHelp, type CourseAgentCapabilityData, type CourseAgentCapabilityEntry } from '../src/shared/courseAgentCapabilities'

export const AI_CAPABILITY_INDEX_RECOMMENDED_BYTES = 16_384
export const AI_CAPABILITY_DISCOVERY_MAX_BYTES = 8_192
export const AI_CAPABILITY_MANIFEST_VERSION = 1 as const

const defaultProjectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export interface AiCapabilityGenerationOptions { projectRoot?: string }
export interface AiCapabilityGenerationResult {
  files: ReadonlyMap<string, string>
  capabilityBundle: string
  bundledSkillBundle: string
  indexBytes: number
}

function normalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeJson)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, nested]) => nested !== undefined)
      .sort(([left], [right]) => left.localeCompare(right, 'en'))
      .map(([key, nested]) => [key, normalizeJson(nested)]),
  )
}

/** Canonical UTF-8 JSON used for deterministic artifacts and their semantic identity. */
export function canonicalJson(value: unknown): string {
  return `${JSON.stringify(normalizeJson(value))}\n`
}

export function canonicalJsonByteLength(value: unknown): number {
  return Buffer.byteLength(canonicalJson(value), 'utf8')
}

/** Native file readers can cap each physical line; keep on-demand JSON navigable. */
function readableResourceJson(value: unknown): string {
  return `${JSON.stringify(normalizeJson(value), null, 2)}\n`
}

export function indexSizeWarning(index: unknown): string | undefined {
  const byteLength = canonicalJsonByteLength(index)
  if (byteLength > AI_CAPABILITY_INDEX_RECOMMENDED_BYTES) {
    return `AI 能力索引规范化后为 ${byteLength} 字节，超过建议 ${AI_CAPABILITY_INDEX_RECOMMENDED_BYTES} 字节；完整能力仍正常生成，按需读取。`
  }
  return undefined
}

/** Package the maintained method entry and its optional support files; model reads remain task scoped. */
async function methodSkillResourceFiles(projectRoot: string, skillName: string): Promise<Map<string, string>> {
  const skillRoot = await fs.realpath(path.join(projectRoot, '.agents', 'skills', skillName))
  const resources = new Map<string, string>()
  const read = async (relative: string) => {
    const filename = await fs.realpath(path.join(skillRoot, ...relative.split('/')))
    const difference = path.relative(skillRoot, filename)
    if (!difference || difference === '..' || difference.startsWith(`..${path.sep}`) || path.isAbsolute(difference)
      || !(await fs.stat(filename)).isFile()) throw new Error(`Bundled Skill file escapes root: ${skillName}/${relative}`)
    resources.set(relative, await fs.readFile(filename, 'utf8'))
  }
  const walk = async (relative: string): Promise<void> => {
    const entries = await fs.readdir(path.join(skillRoot, ...relative.split('/')), { withFileTypes: true }).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    })
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name, 'en'))) {
      const child = `${relative}/${entry.name}`
      if (entry.isDirectory()) await walk(child)
      else if (/\.(?:md|mjs|py|ps1|html)$/.test(entry.name)) await read(child)
    }
  }
  await read('SKILL.md')
  await walk('references')
  await walk('scripts')
  return resources
}

/** Rebuild only method resources when their real tool entry changes. */
export async function generateBundledSkillArtifacts(projectRoot: string) {
  const files = new Map<string, string>()
  const manifest = { skills: await Promise.all(courseAgentBundledSkills.map(async skill => {
    const resources = await methodSkillResourceFiles(projectRoot, skill.name)
    const entryKey = `skills/${skill.name}/SKILL.md`
    const entry = resources.get('SKILL.md')!
    const references = [...resources.keys()].filter(relative => relative !== 'SKILL.md').sort().map(relative => `skills/${skill.name}/${relative}`)
    for (const [relative, content] of resources) files.set(`skills/${skill.name}/${relative}`, content)
    const description = entry.match(/^description: (.+)$/m)?.[1]?.split('。')[0]?.trim()
    if (!description) throw new Error(`Bundled Skill missing description: ${entryKey}`)
    const version = createHash('sha256').update(canonicalJson(Object.fromEntries([entryKey, ...references].map(key => [key, files.get(key)])))).digest('hex')
    return { name: skill.name, description: `${description}。`, path: entryKey, references, version }
  })) }
  return { files, manifest, bundle: canonicalJson({ manifest, files: Object.fromEntries([...files].sort(([a], [b]) => a.localeCompare(b, 'en'))) }) }
}

/** Static documentation is projected from public registrations, never from retired authoring writers. */
export async function generateAiCapabilityArtifacts(
  options: AiCapabilityGenerationOptions = {},
): Promise<AiCapabilityGenerationResult> {
  const projectRoot = path.resolve(options.projectRoot ?? defaultProjectRoot)
  const skills = await generateBundledSkillArtifacts(projectRoot)
  const resources = new Map<string, string>(skills.files)
  resources.set('skills/manifest.json', readableResourceJson(skills.manifest))
  const entries: CourseAgentCapabilityEntry[] = []
  const allScopes = surfaces.flatMap(surface => owners.map(owner => `${surface}:${owner}`))
  const scopeNote = '工具目录列出宿主注册能力，实际可用项以当前授权和节点为准。桌面会话参见 desktop-nodes。'
  const desktopNodes = 'protocols/desktop-nodes.json'
  const nodes = Object.fromEntries(Object.entries(nodeSchemas).map(([node, schemas]) => [node,
    Object.fromEntries(Object.entries(schemas).map(([name, schema]) => [name, z.toJSONSchema(schema, { target: 'draft-7' })]))]))
  const summary = '主会话用 produce 委托作者，deliver 直接交付。交接结束当前批次。宿主保存和独立导出，按需零工具终答。'
  resources.set(desktopNodes, readableResourceJson({ summary, nodes,
    context: '内置会话可提问。选区工具按当前文档授权提供。受控 Codex 复用作者工具。produce.workflow 默认 create。create_review 使用 author_check 选取画面，回到原作者集中核查。create_refine 起稿即可使用 author_repeat。只报告时成稿后只读。' }))
  entries.push({ id: 'desktop-nodes', kind: 'reference', path: desktopNodes, label: '桌面执行节点',
    scopes: allScopes, carriers: ['workspace', 'html', 'markdown'], summary,
    keywords: Object.values(nodeSchemas).flatMap(schema => Object.keys(schema)).join(' ') })
  const serviceNamespaces = new Set(['web', 'image', 'delegate', 'programmatic', 'mcp', 'workflow', 'media', 'tools'])
  const extensions = [
    ...describeExtensionTools().map(({ name, description, schema, manual }) => ({
      name, description, inputSchema: schema, manual,
    })),
    loadToolsDefinition,
    workflowTool,
  ]
  const tools = [
    ...ordinaryTools.map(tool => ({ ...tool, catalog: 'core' as const })),
    ...extensions.map(tool => ({ ...tool, catalog: serviceNamespaces.has(tool.name.split('.')[0]) ? 'service' as const : 'extension' as const })),
  ].sort((a, b) => a.name.localeCompare(b.name, 'en')).map(tool => {
    const reference = { id: tool.name, path: `tools/${tool.name}.json`, catalog: tool.catalog }
    const invocation = ordinaryToolRoute(tool.name) === 'question' ? '仅内置会话可向用户提问。'
      : tool.name === creationEntry.name ? '内置会话提供 files 参数时，' + creationEntry.description
      : tool.name === 'project.edit' ? '需要整份 GLX v2 工程的编辑授权，目录写权限不足以修改工程关系。'
      : scopeNote
    resources.set(reference.path, readableResourceJson({ version: 1, ...tool, invocation }))
    const targets = tool.name === 'project.edit' ? ['glx-v2'] : tool.name.startsWith('office.') ? ['office', 'glx-v2', 'workspace'] : carriers
    entries.push({ ...reference, kind: 'tool', label: tool.name, scopes: allScopes, carriers: [...targets], summary: tool.description })
    return reference
  })

  const summaries = {
    manifest: '工程标识、入口、导出策略和媒体原件。',
    deck: '页面、章节目录和导航。',
    canvas: '画布原件块、镜头和命名状态。',
    bindings: '跨文件联动、工作簿变更、公开单元格和试算。',
  }
  const schemas = Object.fromEntries(Object.entries(projectDocumentSchemas).map(([key, schema]) => {
    const id = `glx-v2-${key}`
    const location = `schemas/${id}.json`
    resources.set(location, readableResourceJson(z.toJSONSchema(schema, { io: 'input', reused: 'ref' })))
    entries.push({ id, kind: 'protocol', label: `.guoling/${key}.json`, path: location,
      scopes: allScopes, carriers: ['glx-v2'], summary: summaries[key as keyof typeof summaries] })
    return [key, location]
  }))

  for (const [location, content] of skills.files) {
    const [, skillName, ...relativeParts] = location.split('/')
    const sourcePath = relativeParts.join('/')
    const label = content.match(/^# (.+)$/m)?.[1] ?? sourcePath
    const isEntry = sourcePath === 'SKILL.md'
    entries.push({ id: isEntry ? `skill:${skillName}` : `reference:${skillName}/${sourcePath.startsWith('scripts/') ? 'script-' : ''}${path.posix.basename(sourcePath, path.posix.extname(sourcePath))}`,
      kind: isEntry ? 'skill' : 'reference', label, path: location, scopes: allScopes, carriers: [...carriers],
      summary: isEntry ? content.match(/^description: (.+)$/m)?.[1]?.slice(0, 300) ?? label : label,
      keywords: content.split('\n').filter(line => /^#{1,3} /.test(line)).join(' '),
    })
  }
  resources.set('query-core.mjs', stripTypeScriptTypes(await fs.readFile(path.join(projectRoot, 'src/shared/courseAgentCapabilities.ts'), 'utf8')).split('\n').map(line => line.trimEnd()).join('\n'))
  resources.set('query.mjs', [
    "import {readFile} from 'node:fs/promises';",
    "import {readFileSync} from 'node:fs';",
    "import {runCourseAgentCapabilityQuery} from './query-core.mjs';",
    "const data=JSON.parse(await readFile(new URL('./discovery-data.json',import.meta.url),'utf8'));",
    "data.files=new Proxy({}, {get:(_target,name)=>typeof name==='string' && data.resourcePaths.includes(name) ? readFileSync(new URL(name,import.meta.url),'utf8') : undefined});",
    "try {const result=runCourseAgentCapabilityQuery(data,process.argv.slice(2));console.log(typeof result==='string'?result:JSON.stringify(result,null,2));}catch(error){console.error(error.message);process.exitCode=1;}",
  ].join('\n') + '\n')
  entries.sort((a, b) => a.id.localeCompare(b.id, 'en'))
  const semanticVersion = createHash('sha256').update(canonicalJson({ version: 1, entries,
    files: Object.fromEntries([...resources].sort(([a], [b]) => a.localeCompare(b, 'en'))) })).digest('hex')
  const protocols = { project: { version: 2, schemas } }
  const discovery = { version: 1, semanticVersion, query: 'query.mjs', data: 'discovery-data.json',
    usage: courseAgentCapabilityQueryHelp, scope: scopeNote,
    groups: { tools: 'query --kind tool', protocols: 'query --kind protocol', skills: 'query --kind skill', references: 'query --kind reference' },
    tools, desktopNodes,
    protocols: entries.filter(entry => entry.kind === 'protocol').map(entry => ({ id: entry.id, path: entry.path })),
    cache: 'Reuse only with the same semanticVersion and the same query scope; source/material/observation versions are separate.',
  }
  resources.set('discovery.json', readableResourceJson(discovery))
  const data: CourseAgentCapabilityData = { version: 1, semanticVersion, entries, files: Object.fromEntries(resources) }
  const files = new Map(resources)
  files.set('discovery-data.json', courseAgentCapabilityDiskIndex(data))
  const index = { manifestVersion: AI_CAPABILITY_MANIFEST_VERSION, semanticVersion, protocols,
    surfaces, owners, carriers,
    discovery: 'discovery.json', skills: 'skills/manifest.json',
    tools: discovery.tools, desktopNodes, scope: scopeNote }
  files.set('index.json', readableResourceJson(index))
  const sizeWarning = indexSizeWarning(index)
  if (sizeWarning) console.warn(sizeWarning)
  return { files, capabilityBundle: canonicalJson(data), bundledSkillBundle: skills.bundle,
    indexBytes: Buffer.byteLength(files.get('index.json')!, 'utf8') }
}

async function listResourceFiles(rootPath: string): Promise<string[]> {
  const output: string[] = []
  const visit = async (directory: string): Promise<void> => {
    let entries: import('node:fs').Dirent[]
    try {
      entries = await fs.readdir(directory, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name)
      if (entry.isDirectory()) await visit(absolute)
      else if (entry.isFile() && /\.(json|md|mjs|py|ps1|html)$/.test(entry.name)) {
        output.push(path.relative(rootPath, absolute).replaceAll('\\', '/'))
      }
    }
  }
  await visit(rootPath)
  return output.sort((left, right) => left.localeCompare(right, 'en'))
}

export async function writeAiCapabilityArtifacts(
  outputRoot: string,
  generated: AiCapabilityGenerationResult,
): Promise<void> {
  for (const [relativePath, content] of generated.files) {
    const absolute = path.join(outputRoot, ...relativePath.split('/'))
    await fs.mkdir(path.dirname(absolute), { recursive: true })
    await fs.writeFile(absolute, content, 'utf8')
  }
  const expectedPaths = new Set(generated.files.keys())
  for (const relativePath of await listResourceFiles(outputRoot)) {
    if (expectedPaths.has(relativePath)) continue
    await fs.rm(path.join(outputRoot, ...relativePath.split('/')), { force: true })
  }
}

export async function checkAiCapabilityArtifacts(
  outputRoot: string,
  generated: AiCapabilityGenerationResult,
): Promise<void> {
  const failures: string[] = []
  const stalePaths: string[] = []
  for (const [relativePath, expected] of generated.files) {
    const absolute = path.join(outputRoot, ...relativePath.split('/'))
    let actual: string
    try {
      actual = await fs.readFile(absolute, 'utf8')
    } catch {
      failures.push(`缺失 ${relativePath}`)
      continue
    }
    if (actual !== expected) stalePaths.push(relativePath)
  }
  const staleCapabilityPaths = stalePaths.filter(
    (relativePath) => relativePath !== 'generation-evidence.json',
  )
  if (staleCapabilityPaths.length > 0) {
    failures.push(
      ...staleCapabilityPaths.map(
        (relativePath) => `能力生成物过期 ${relativePath}`,
      ),
    )
  } else if (stalePaths.includes('generation-evidence.json')) {
    failures.push('来源溯源证据过期 generation-evidence.json')
  }
  const expectedPaths = new Set(generated.files.keys())
  for (const relativePath of await listResourceFiles(outputRoot)) {
    if (!expectedPaths.has(relativePath)) failures.push(`多余 ${relativePath}`)
  }
  if (failures.length > 0) {
    throw new Error(
      `AI 能力清单生成检查失败：\n${failures.map((item) => `- ${item}`).join('\n')}\n` +
      '请运行 npm run generate:ai-capabilities 后重试。',
    )
  }
}

interface CliOptions {
  check: boolean
  projectRoot: string
  outputRoot: string
}

function parseCliOptions(argv: readonly string[]): CliOptions {
  let check = false
  let projectRoot = defaultProjectRoot
  let outputRoot: string | undefined
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--check') {
      check = true
      continue
    }
    if (argument === '--project-root' || argument === '--output-root') {
      const value = argv[index + 1]
      if (!value) throw new Error(`${argument} 缺少路径参数。`)
      index += 1
      if (argument === '--project-root') projectRoot = path.resolve(value)
      else if (argument === '--output-root') outputRoot = path.resolve(value)
      continue
    }
    throw new Error(`未知参数：${argument}`)
  }
  return {
    check,
    projectRoot,
    outputRoot: outputRoot ?? path.join(projectRoot, 'artifacts', 'ai-capabilities'),
  }
}

async function main(): Promise<void> {
  const options = parseCliOptions(process.argv.slice(2))
  const generated = await generateAiCapabilityArtifacts({
    projectRoot: options.projectRoot,
  })
  if (options.check) {
    await checkAiCapabilityArtifacts(options.outputRoot, generated)
    if (options.outputRoot === path.join(options.projectRoot, 'artifacts', 'ai-capabilities')) {
      const bundle = await fs.readFile(path.join(options.projectRoot, 'src/shared/generated/courseAgentCapabilities.json'), 'utf8').catch(() => '')
      if (bundle !== generated.capabilityBundle) throw new Error('打包能力资源过期，请运行 generate:ai-capabilities')
      const skills = await fs.readFile(path.join(options.projectRoot, 'src/shared/generated/bundledSkills.json'), 'utf8').catch(() => '')
      if (skills !== generated.bundledSkillBundle) throw new Error('打包 Skill 资源过期，请运行 generate:ai-capabilities')
    }
    console.log(
      `AI 能力清单已是最新状态；索引 ${generated.indexBytes} 字节（建议 ${AI_CAPABILITY_INDEX_RECOMMENDED_BYTES} 字节）。`,
    )
    return
  }
  await writeAiCapabilityArtifacts(options.outputRoot, generated)
  if (options.outputRoot === path.join(options.projectRoot, 'artifacts', 'ai-capabilities')) {
    const target = path.join(options.projectRoot, 'src/shared/generated/courseAgentCapabilities.json')
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.writeFile(target, generated.capabilityBundle, 'utf8')
    await fs.writeFile(path.join(options.projectRoot, 'src/shared/generated/bundledSkills.json'), generated.bundledSkillBundle, 'utf8')
  }
  console.log(
    `已生成 ${generated.files.size} 个 AI 能力文件；索引 ${generated.indexBytes} 字节（建议 ${AI_CAPABILITY_INDEX_RECOMMENDED_BYTES} 字节）。`,
  )
}

const invokedPath = process.argv[1]
if (invokedPath && path.resolve(invokedPath) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
