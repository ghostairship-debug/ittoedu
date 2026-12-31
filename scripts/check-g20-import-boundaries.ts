import { readdirSync, statSync } from 'node:fs'
import { dirname, join, posix, relative, resolve } from 'node:path'
import { API } from 'typescript/unstable/sync'
import {
  SyntaxKind, isCallExpression, isExportDeclaration, isIdentifier, isImportDeclaration, isNoSubstitutionTemplateLiteral,
  isPropertyAssignment, isStringLiteral,
  type Node, type SourceFile,
} from 'typescript/unstable/ast'

export interface ImportEdge {
  from: string
  specifier: string
  to: string | null
}

export interface BoundaryViolation {
  rule: 'core-runtime' | 'renderer-cli' | 'wrapper-canvas' | 'tool-schema-source' | 'semantic-owner' | 'retired-authoring'
  detail: string
}

const slash = (path: string) => path.replaceAll('\\', '/')
const local = (path: string) => path.startsWith('src/')
const isCore = (path: string) => path.startsWith('src/core/')
const isRenderer = (path: string) => path.startsWith('src/renderer/')
const isRuntimeOwner = (path: string) => /^src\/(?:renderer|main|runtime|player)\//.test(path)
const isWrapper = (path: string) => /^src\/main\/workbench\/providers\//.test(path)
  || /^src\/main\/workbench\/images\/[^/]*Provider\.tsx?$/.test(path)
  || /^src\/main\/workbench\/external\/[^/]*(?:Mcp|MCP)[^/]*\.tsx?$/.test(path)
const isCanvas = (path: string) => /^src\/renderer\/(?:ui|glx|documentFiles|lessonWorkspace)\//.test(path)
const retiredModule = (path: string) => /^src\/(?:player|components|core\/(?:course|publish|components)|renderer\/phaser)(?:\/|$)/.test(path)
  || /\/(?:courseProjectV10Archive|CourseV10Driver|courseV10Operations|createBlankCourseProjectV10|createCourseProjectV10|FlowWorkspace|professionalTools|componentBuiltinSources[^/]*)(?:\.[cm]?[tj]sx?)?$/.test(path)

// A dangling import still depends on the retired module, even when resolution fails.
function intendedTarget({ from, specifier, to }: ImportEdge) {
  if (to) return to
  if (specifier.startsWith('@/')) return posix.normalize('src/' + specifier.slice(2))
  if (specifier.startsWith('.')) return posix.join(posix.dirname(from), specifier)
  return local(specifier) ? specifier : ''
}
const isConcreteCli = (path: string) => /(?:^|\/)(?:localAgent|cli)(?:\/|$)/i.test(path)
  || /(?:codex|claude|opencode)[^/]*cli/i.test(path)
const cliPackages = new Set(['node:child_process', 'child_process', 'execa', 'cross-spawn',
  '@openai/codex-sdk', '@anthropic-ai/claude-agent-sdk', '@opencode-ai/sdk'])

function sourceFiles(directory: string): string[] {
  const result: string[] = []
  const visit = (path: string) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const next = join(path, entry.name)
      if (entry.isDirectory()) visit(next)
      else if (entry.isFile() && /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) result.push(next)
    }
  }
  visit(directory)
  return result.sort()
}

function moduleSpecifiers(source: SourceFile, onRetiredUse?: (detail: string) => void): string[] {
  const found: string[] = []
  const visit = (node: Node) => {
    if ((isImportDeclaration(node) || isExportDeclaration(node))
      && node.moduleSpecifier && isStringLiteral(node.moduleSpecifier)) {
      found.push(node.moduleSpecifier.text)
    } else if (isCallExpression(node)) {
      const first = node.arguments[0]
      if (first && (isStringLiteral(first) || isNoSubstitutionTemplateLiteral(first))) {
        if (node.expression.kind === SyntaxKind.ImportKeyword || isIdentifier(node.expression) && node.expression.text === 'require')
          found.push(first.text)
        else if (first.text === 'project.apply') onRetiredUse?.(first.text)
      }
    } else if (isPropertyAssignment(node) && (isIdentifier(node.name) || isStringLiteral(node.name))
      && (isStringLiteral(node.initializer) || isNoSubstitutionTemplateLiteral(node.initializer))) {
      // Preserve read-only display of historical receipts, while rejecting
      // production of another old document or tool request.
      const key = node.name.text, value = node.initializer.text
      if (key === 'kind' && value === 'course-v10' || key === 'name' && value === 'project.apply') onRetiredUse?.(value)
    }
    node.forEachChild(child => { visit(child); return undefined })
  }
  visit(source)
  return found
}

function resolveLocalImport(root: string, from: string, specifier: string): string | null {
  const target = specifier.startsWith('@/') ? resolve(root, 'src', specifier.slice(2))
    : specifier.startsWith('.') ? resolve(dirname(resolve(root, from)), specifier) : null
  if (!target) return null
  const candidates = /\.jsx?$/.test(target)
    ? [target.replace(/\.jsx?$/, '.ts'), target.replace(/\.jsx?$/, '.tsx')]
    : [target, `${target}.ts`, `${target}.tsx`, join(target, 'index.ts'), join(target, 'index.tsx')]
  const resolved = candidates.find(candidate => statSync(candidate, { throwIfNoEntry: false })?.isFile())
  if (!resolved) return null
  const path = slash(relative(root, resolved))
  return local(path) ? path : null
}

export function collectImportEdges(root: string, selectedFiles?: readonly string[], retired?: BoundaryViolation[]): ImportEdge[] {
  const filenames = selectedFiles ? selectedFiles.map(file => resolve(root, file)) : sourceFiles(join(root, 'src'))
  const api = new API({ cwd: root })
  const snapshot = api.updateSnapshot({ openProjects: [join(root, 'tsconfig.json'), join(root, 'tsconfig.electron.json')], openFiles: filenames })
  const edges: ImportEdge[] = []
  try {
    const parsed = new Map<string, SourceFile>()
    for (const project of snapshot.getProjects()) {
      for (const filename of project.program.getSourceFileNames()) {
        const path = slash(relative(root, resolve(filename)))
        if (!local(path)) continue
        const source = project.program.getSourceFile(filename)
        if (source) parsed.set(path, source)
      }
    }
    for (const filename of filenames) {
      const from = slash(relative(root, filename))
      const source = parsed.get(from)
      if (!source) throw new Error(`TypeScript AST unavailable: ${from}`)
      for (const specifier of moduleSpecifiers(source, value => retired?.push({ rule: 'retired-authoring', detail: `${from} -> ${value}` }))) {
        edges.push({ from, specifier, to: resolveLocalImport(root, from, specifier) })
      }
    }
  } finally {
    snapshot.dispose()
    api.close()
  }
  return edges
}

/** Existing S11 boundaries plus the concrete shared semantic adapters changed by S2. */
export function checkImportBoundaries(edges: readonly ImportEdge[], files: ReadonlySet<string>): BoundaryViolation[] {
  const violations: BoundaryViolation[] = []
  const add = (rule: BoundaryViolation['rule'], detail: string) => violations.push({ rule, detail })
  for (const file of files) if (retiredModule(file)) add('retired-authoring', file)
  for (const edge of edges) {
    const intended = intendedTarget(edge)
    if (retiredModule(intended)) add('retired-authoring', `${edge.from} -> ${intended}`)
    if (isCore(edge.from) && edge.to && isRuntimeOwner(edge.to)) {
      add('core-runtime', `${edge.from} -> ${edge.to}`)
    }
    if (isRenderer(edge.from) && (edge.to && isConcreteCli(edge.to) || cliPackages.has(edge.specifier))) {
      add('renderer-cli', `${edge.from} -> ${edge.to ?? edge.specifier}`)
    }
    if (isWrapper(edge.from) && edge.to && isCanvas(edge.to)) {
      add('wrapper-canvas', `${edge.from} -> ${edge.to}`)
    }
  }

  const catalog = 'src/core/tools/ToolCatalog.ts'
  const gateway = 'src/core/tools/DocumentToolGateway.ts'
  const engine = 'src/main/workbench/execution/thin/ThinExecutionEngine.ts'
  const external = 'src/main/workbench/external/ExternalMcpService.ts'
  const required = [[gateway, catalog], [engine, gateway], [external, gateway]] as const
  for (const [from, to] of required) {
    if (!files.has(from) || !files.has(to) || !edges.some(edge => edge.from === from && edge.to === to)) {
      add('tool-schema-source', `required tool definition edge missing: ${from} -> ${to}`)
    }
  }
  // Preserve the actual shared planning edges. This is a dependency check;
  // consumer behavior and retirement of duplicated decisions still require review.
  const model = 'src/core/v2/glxDocumentModel.ts'
  const project = 'src/core/v2/guolingProject.ts'
  const edit = 'src/core/v2/projectEdit.ts'
  const adapter = 'src/main/workbench/glx/GlxV2ProjectAdapter.ts'
  const chapters = 'src/core/v2/chapterOperations.ts'
  const semanticOwners: readonly [string, readonly string[]][] = [
    [gateway, [model, project, 'src/core/tools/GlxWorkflowScope.ts']],
    ['src/main/workbench/DocumentHostService.ts', [gateway, adapter, 'src/core/drivers/GlxV2Driver.ts']],
    [adapter, [model, project, edit]],
    [model, [project]],
    ['src/renderer/glx/GlxWorkspace.tsx', [model, edit]],
    ['src/renderer/glx/GlxSurface.tsx', [project, edit]],
    ['src/renderer/glx/GlxPageRail.tsx', [chapters, 'src/renderer/glx/glxPageOperations.ts']],
    ['src/renderer/glx/glxPageOperations.ts', [edit]],
    ['src/core/delivery/navigation.ts', [chapters]],
    ['src/core/delivery/index.ts', [project, 'src/core/delivery/navigation.ts']],
    ['src/main/workbench/glx/GlxDelivery.ts', [adapter, 'src/core/delivery/index.ts']],
  ]
  for (const [from, owners] of semanticOwners) for (const to of owners) {
    if (!files.has(from) || !files.has(to) || !edges.some(edge => edge.from === from && edge.to === to))
      add('semantic-owner', `shared authoring edge missing: ${from} -> ${to}`)
  }
  // Transport wrappers receive their tool schema from the Gateway. Their own
  // connection/protocol schemas are separate; only these business-tool entrypoints
  // are forbidden from declaring another domain schema or importing a second catalog.
  // The 2.0 ThinExecutionEngine is the unified executor itself, not a transport wrapper:
  // it consumes the same-source ToolCatalog/AgentFileTools and declares only its own
  // meta-tool input schema, so it is constrained by the required chain edges above.
  // The resident ExternalMcpService plays the same role for external sessions; its
  // HTTP framing lives in ResidentMcpServer, which is the transport checked below.
  const toolTransports = ['src/main/workbench/external/ResidentMcpServer.ts',
    'src/main/workbench/providers/OpenAIChatProvider.ts',
    'src/main/workbench/providers/ChatGPTResponsesProvider.ts']
  for (const from of toolTransports) {
    if (!files.has(from)) add('tool-schema-source', `tool transport missing: ${from}`)
    for (const edge of edges.filter(edge => edge.from === from)) {
      if (edge.specifier === 'zod' || edge.to && edge.to.startsWith('src/core/tools/') && edge.to !== gateway) {
        add('tool-schema-source', `${from} -> ${edge.to ?? edge.specifier}`)
      }
    }
  }
  return violations.sort((a, b) => a.rule.localeCompare(b.rule) || a.detail.localeCompare(b.detail))
}

export function scanImportBoundaries(root: string) {
  const files = new Set(sourceFiles(join(root, 'src')).map(filename => slash(relative(root, filename))))
  const retired: BoundaryViolation[] = []
  const edges = collectImportEdges(root, [...files], retired)
  return { files: files.size, edges: edges.length, violations: [...checkImportBoundaries(edges, files), ...retired] }
}

if (process.argv[1] && slash(resolve(process.argv[1])) === slash(resolve(dirname(__filename), 'check-g20-import-boundaries.ts'))) {
  const result = scanImportBoundaries(resolve(dirname(__filename), '..'))
  for (const violation of result.violations) process.stderr.write(`[${violation.rule}] ${violation.detail}\n`)
  process.stdout.write(`S11 import boundaries: ${result.files} source files, ${result.edges} import edges, ${result.violations.length} violations\n`)
  if (result.violations.length) process.exitCode = 1
}
