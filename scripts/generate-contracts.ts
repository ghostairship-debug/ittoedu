import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { projectDocumentSchemas } from '../src/core/v2/guolingProject'
import { projectEditInputSchema } from '../src/core/v2/projectEdit'
import { glxDeliveryRequestSchema } from '../src/shared/workbench/glxDelivery'
import { nodeSchemas } from '../src/main/workbench/execution/thin/nodeSchemas'
import { executionDirectOutputSchema, executionDocumentReferenceSchema } from '../src/shared/workbench/executionDesktop'
import { executionPermissionModeSchema } from '../src/shared/workbench/executionPermission'
import { agentFileSchemas } from '../src/core/tools/AgentFileTools'
import { ordinaryProjectSchemas } from '../src/core/tools/ordinaryProject'
import { targetRead, targetWrite, targetPatch } from '../src/core/tools/ordinaryInput'
import { fileSaveInputSchema, documentExportInputSchema } from '../src/core/tools/DocumentDeliveryTools'
import { hostArtifactSaveSchema } from '../src/core/tools/HostArtifactTools'

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url))
const defaultProjectRoot = path.resolve(scriptDirectory, '..')

function sha256(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex')
}

export interface ContractGenerationOptions {
  projectRoot?: string
  outputRoot?: string
}

export interface ContractGenerationResult {
  files: ReadonlyMap<string, string>
}

export function generateContractArtifacts(
  options: ContractGenerationOptions = {},
): ContractGenerationResult {
  const files = new Map<string, string>()

  const contracts: { name: string; file: string; sourceOfTruth: string; sha256: string }[] = []
  function add(name: string, sourceOfTruth: string, schema: z.ZodType) {
    // Inputs preserve optional defaults and pre-transform values. Source refinements,
    // cross-file checks and the live authorization lease still belong to their owners.
    const content = JSON.stringify(z.toJSONSchema(schema, { io: 'input', reused: 'ref' }), null, 2) + '\n'
    const file = name + '.schema.json'
    files.set(file, content)
    contracts.push({ name, file, sourceOfTruth, sha256: sha256(content) })
  }

  for (const [name, schema] of Object.entries(projectDocumentSchemas))
    add('glx-v2.' + name, 'src/core/v2/guolingProject.ts', schema)
  add('project.edit', 'src/core/v2/projectEdit.ts', projectEditInputSchema)
  add('desktop.glx-delivery', 'src/shared/workbench/glxDelivery.ts', glxDeliveryRequestSchema)
  add('execution.document-reference', 'src/shared/workbench/executionDesktop.ts', executionDocumentReferenceSchema)
  add('execution.direct-output', 'src/shared/workbench/executionDesktop.ts', executionDirectOutputSchema)
  for (const [node, schemas] of Object.entries(nodeSchemas)) for (const [name, schema] of Object.entries(schemas))
    add('execution.' + node + '.' + name, 'src/main/workbench/execution/thin/nodeSchemas.ts', schema)
  add('execution.permission-mode', 'src/shared/workbench/executionPermission.ts', executionPermissionModeSchema)

  // Snapshot the parsers for each file address separately. A target, a GLX original
  // and an ordinary workspace file are resolved under different grants.
  for (const name of Object.keys(ordinaryProjectSchemas) as (keyof typeof ordinaryProjectSchemas)[]) {
    add('workspace.' + name, 'src/core/tools/AgentFileTools.ts', agentFileSchemas[name])
    add('project.' + name, 'src/core/tools/ordinaryProject.ts', ordinaryProjectSchemas[name])
  }
  for (const [name, schema] of Object.entries({ read: targetRead, write: targetWrite, patch: targetPatch }))
    add('target.file.' + name, 'src/core/tools/ordinaryInput.ts', schema)
  add('file.save', 'src/core/tools/DocumentDeliveryTools.ts', fileSaveInputSchema)
  add('artifact.file.save', 'src/core/tools/HostArtifactTools.ts', hostArtifactSaveSchema)
  add('document.export', 'src/core/tools/DocumentDeliveryTools.ts', documentExportInputSchema)

  const manifest = {
    manifestVersion: 1,
    generator: 'scripts/generate-contracts.ts',
    generationCommand: 'npm run generate:contracts',
    protocols: { project: projectDocumentSchemas.manifest.shape.schemaVersion.value },
    runtimeSourceOfTruth: 'src/core/v2/guolingProject.ts',
    contracts,
  }

  const manifestFormatted = `${JSON.stringify(manifest, null, 2)}\n`
  files.set('contract-manifest.json', manifestFormatted)

  return { files }
}

async function listJsonFiles(rootPath: string): Promise<string[]> {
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
      else if (entry.isFile() && entry.name.endsWith('.json')) {
        output.push(path.relative(rootPath, absolute).replaceAll('\\', '/'))
      }
    }
  }
  await visit(rootPath)
  return output.sort((left, right) => left.localeCompare(right, 'en'))
}

export async function writeContractArtifacts(
  outputRoot: string,
  generated: ContractGenerationResult,
): Promise<void> {
  for (const [relativePath, content] of generated.files) {
    const absolute = path.join(outputRoot, ...relativePath.split('/'))
    await fs.mkdir(path.dirname(absolute), { recursive: true })
    await fs.writeFile(absolute, content, 'utf8')
  }
  const expectedPaths = new Set(generated.files.keys())
  for (const relativePath of await listJsonFiles(outputRoot)) {
    if (expectedPaths.has(relativePath)) continue
    await fs.rm(path.join(outputRoot, ...relativePath.split('/')), { force: true })
  }
}

export async function checkContractArtifacts(
  outputRoot: string,
  generated: ContractGenerationResult,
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
  if (stalePaths.length > 0) {
    failures.push(...stalePaths.map((relativePath) => `合同生成物过期 ${relativePath}`))
  }
  const expectedPaths = new Set(generated.files.keys())
  for (const relativePath of await listJsonFiles(outputRoot)) {
    if (!expectedPaths.has(relativePath)) failures.push(`多余 ${relativePath}`)
  }
  if (failures.length > 0) {
    throw new Error(
      `合同清单生成检查失败：\n${failures.map((item) => `- ${item}`).join('\n')}\n` +
      '请运行 npm run generate:contracts 后重试。',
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
    outputRoot: outputRoot ?? path.join(projectRoot, 'artifacts', 'contracts'),
  }
}

async function main(): Promise<void> {
  const options = parseCliOptions(process.argv.slice(2))
  const generated = generateContractArtifacts({
    projectRoot: options.projectRoot,
    outputRoot: options.outputRoot,
  })
  if (options.check) {
    await checkContractArtifacts(options.outputRoot, generated)
    console.log(
      `合同 JSON 快照已是最新状态；共 ${generated.files.size} 个合同产物文件通过校验。`,
    )
    return
  }
  await writeContractArtifacts(options.outputRoot, generated)
  console.log(
    `已生成 ${generated.files.size} 个合同产物文件到 ${options.outputRoot}。`,
  )
}

const invokedPath = process.argv[1]
if (invokedPath && path.resolve(invokedPath) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
