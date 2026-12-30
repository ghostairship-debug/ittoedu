import { dialog, type BrowserWindow } from 'electron'
import type { AnyNode } from 'acorn'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { UserFacingError } from '../../../shared/errors'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { syntax, type Syntax } from '../../../shared/html/programRouteSyntax'
import { webModuleCompilationInput } from '../../../shared/html/modules/moduleGraph'
import { parseSourceSyntax, type SourceSyntaxNode } from '../../../shared/html/modules/sourceSyntax'
import type { ExtractHtmlResourcesResult } from '../../../core/htmlImport/types'
import type { HtmlDocumentExportRequest } from '../../../shared/workbench/htmlDocumentExport'
import type { DocumentHostService } from '../DocumentHostService'
import { readViteDevScript } from '../htmlPreview/localDevelopment'
import { captureProjectSources, viteProjectCopy } from '../viteProjectCopy'
import { resolveHtmlPreviewResource } from '../htmlPreview/htmlPreviewResources'
import { readViteBuild, runViteBuild, viteBuildPlan } from './localViteBuild'

export interface HtmlBuildControl {
  signal: AbortSignal
  started(): void
}

function viteMember(value: unknown) {
  const node = value as SourceSyntaxNode | undefined
  if (node?.type !== 'MemberExpression') return
  const owner = node.object as SourceSyntaxNode, property = node.property as SourceSyntaxNode
  const key = node.computed ? property.value : property.name
  if (owner.type === 'MetaProperty' && (owner.meta as SourceSyntaxNode).name === 'import'
    && (key === 'env' || key === 'glob')) return key
}

// These Vite expressions are valid JavaScript even without the build, but the
// browser's import.meta does not supply them. Inspect executable module syntax
// only; a comment or example in an ordinary page must not request a build.
export function usesViteTransforms(document: ExtractHtmlResourcesResult, scope: 'project' | 'single-file' = 'project') {
  // Vite also substitutes HTML environment constants without a module entry.
  const htmlEnv = /%(?:MODE|BASE_URL|PROD|DEV|SSR|VITE_[\w.-]+)%/
  if (scope === 'project' && htmlEnv.test(document.html) && scanHtmlSource(document.html).tokens.some(token =>
    token.kind !== 'comment' && htmlEnv.test(document.html.slice(token.span.start, token.span.end)))) return true
  const candidate = (text: string) => text.includes('import') && text.includes('meta') && /\b(env|glob)\b/.test(text)
  if (!candidate(document.html) && !Object.values(document.modules ?? {}).some(candidate)) return false
  // Match portablePrograms: import() in a classic script can be the only entry.
  const graph = webModuleCompilationInput(document, document.classicImports)
  return !!graph && Object.values(graph.input.files).some(text =>
    candidate(text) && moduleUsesVite(text, scope === 'single-file'))
}

function testsMissingEnv(test: SourceSyntaxNode) {
  if (test.type === 'UnaryExpression' && test.operator === '!') return viteMember(test.argument) === 'env'
  if (test.type !== 'BinaryExpression' || test.operator !== '==' && test.operator !== '===') return false
  const left = test.left as SourceSyntaxNode, right = test.right as SourceSyntaxNode
  const matches = (value: SourceSyntaxNode, expected: SourceSyntaxNode) =>
    viteMember(value) === 'env'
      ? expected.type === 'Identifier' && expected.name === 'undefined' || test.operator === '==' && expected.value === null
      : value.operator === 'typeof' && viteMember(value.argument) === 'env' && expected.value === 'undefined'
  return matches(left, right) || matches(right, left)
}

function moduleUsesVite(code: string, singleFile: boolean) {
  const program = parseSourceSyntax(code)
  if (!program) return false
  // import.meta belongs to one module. A local default only protects reads
  // after its initializer, including reads in a function called afterwards.
  let suppliedEnv = false
  let pendingCall: { atAwait?: boolean } | undefined
  let scopes: Syntax | undefined
  const initializedObjects = new Set<AnyNode>()
  const pendingDefaults = new Map<AnyNode, boolean>()
  const bindings = new Map<unknown, SourceSyntaxNode>()
  function bindingOf(node: SourceSyntaxNode) {
    scopes ??= syntax([{ root: program as unknown as AnyNode, code, offset: 0, module: true }])
    return scopes.bindingAt(node as unknown as AnyNode, String(node.name))
  }
  function knownObject(value?: SourceSyntaxNode) {
    if (value?.type === 'ObjectExpression') return true
    if (value?.type !== 'Identifier' || !initializedObjects.size) return false
    const id = bindingOf(value)
    return !!id && initializedObjects.has(id)
  }
  function promiseKey(value: SourceSyntaxNode | null) {
    if (!value || !pendingDefaults.size) return
    return value.type === 'Identifier' ? bindingOf(value) : value as unknown as AnyNode
  }
  if (singleFile) for (const item of program.body as SourceSyntaxNode[]) {
    const declaration = (item.declaration ?? item) as SourceSyntaxNode
    if (declaration.type === 'FunctionDeclaration' && declaration.id)
      bindings.set((declaration.id as SourceSyntaxNode).name, declaration)
  }
  function visit(value: unknown, parent?: SourceSyntaxNode, moduleScope = false): boolean {
    if (Array.isArray(value)) return value.some(item => visit(item, parent, moduleScope))
    if (!value || typeof value !== 'object' || !('type' in value)) return false
    const node = value as SourceSyntaxNode
    const key = viteMember(node)
    if (singleFile) {
      // Without the project, only a required evaluation can justify stopping
      // export. A condition always runs, its branches or a callback may not.
      if (node.type === 'LogicalExpression') return visit(node.left, node, moduleScope)
      if (node.type === 'ConditionalExpression' || node.type === 'IfStatement') {
        const test = node.test as SourceSyntaxNode
        if (!suppliedEnv && testsMissingEnv(test))
          return visit(node.consequent, node, moduleScope)
        return visit(test, node, moduleScope)
      }
      if (node.type === 'TryStatement' && node.handler) return visit(node.finalizer, node)
      if (node.type === 'AwaitExpression') {
        const argument = node.argument as SourceSyntaxNode
        const required = visit(argument, node, moduleScope)
        if (pendingCall) pendingCall.atAwait ??= suppliedEnv
        const promise = promiseKey(argument)
        if (promise && pendingDefaults.has(promise)) {
          suppliedEnv = pendingDefaults.get(promise)!
          pendingDefaults.delete(promise)
        }
        return required
      }
      if (node.type === 'UnaryExpression' && node.operator === 'delete' && viteMember(node.argument) === 'env') suppliedEnv = false
      if (node.type === 'AssignmentExpression') {
        const left = node.left as SourceSyntaxNode
        if (viteMember(left) === 'env' && ['=', '??=', '||='].includes(String(node.operator))) {
          const right = node.right as SourceSyntaxNode
          if (suppliedEnv && node.operator !== '=') return false
          if (visit(right, node, moduleScope)) return true
          // Missing host data still selects the last fallback in a ?? or || chain.
          let fallback = right
          while (fallback.type === 'LogicalExpression' && (fallback.operator === '??' || fallback.operator === '||'))
            fallback = fallback.right as SourceSyntaxNode
          suppliedEnv = knownObject(fallback)
          return false
        }
        if (left.type === 'Identifier') {
          if (moduleScope) bindings.delete(left.name)
          const id = (initializedObjects.size || pendingDefaults.size) && bindingOf(left)
          if (id && node.operator !== '??=' && node.operator !== '||=') {
            pendingDefaults.delete(id)
            if (node.operator !== '=' || !knownObject(node.right as SourceSyntaxNode)) initializedObjects.delete(id)
          }
        }
      }
      // Follow direct module calls only. A callback or a same-named local in
      // a nested scope does not establish that the module function ran.
      if (node.type === 'VariableDeclarator') {
        const id = node.id as SourceSyntaxNode, init = node.init as SourceSyntaxNode | undefined
        if (id.type === 'Identifier' && parent?.kind === 'const' && init?.type === 'ObjectExpression')
          initializedObjects.add(id as unknown as AnyNode)
        if (moduleScope && id.type === 'Identifier' && (init?.type === 'FunctionExpression' || init?.type === 'ArrowFunctionExpression'))
          bindings.set(id.name, init)
      }
      if (node.type === 'CallExpression') {
        const callee = node.callee as SourceSyntaxNode
        const args = node.arguments as SourceSyntaxNode[]
        const result = (parent?.type === 'VariableDeclarator' ? parent.id : node) as AnyNode
        // The aggregate can itself be awaited directly or saved for later.
        if (callee.type === 'MemberExpression' && !callee.computed && (callee.object as SourceSyntaxNode).name === 'Promise'
          && (callee.property as SourceSyntaxNode).name === 'all' && args[0]?.type === 'ArrayExpression') {
          if (visit(args, node, moduleScope)) return true
          for (const item of args[0].elements as (SourceSyntaxNode | null)[]) {
            const promise = promiseKey(item)
            if (promise && pendingDefaults.has(promise)) pendingDefaults.set(result, pendingDefaults.get(promise)!)
          }
          return false
        }
        const fn = callee.type === 'Identifier' && moduleScope ? bindings.get(callee.name) : callee
        if (fn && !fn.generator && ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(fn.type)) {
          if (visit(args, node, moduleScope)) return true
          const parameters: AnyNode[] = []
          for (const [i, param] of (fn.params as SourceSyntaxNode[]).entries()) {
            let arg = args[i]
            if (arg?.type === 'SpreadElement') break
            const id = (param.type === 'AssignmentPattern' ? param.left : param) as AnyNode
            if (param.type === 'AssignmentPattern' && (!arg || arg.type === 'Identifier' && arg.name === 'undefined')) {
              arg = param.right as SourceSyntaxNode
              if (visit(arg, param)) return true
            }
            if (id.type === 'Identifier' && knownObject(arg)) {
              parameters.push(id)
              initializedObjects.add(id)
            }
          }
          // Only the synchronous prefix has run when the caller gets the promise.
          const outer = pendingCall
          pendingCall = fn.async ? {} : undefined
          const required = visit(fn.body, fn)
          if (pendingCall?.atAwait !== undefined && pendingCall.atAwait !== suppliedEnv) {
            pendingDefaults.set(result, suppliedEnv)
            suppliedEnv = pendingCall.atAwait
          }
          pendingCall = outer
          for (const id of parameters) initializedObjects.delete(id)
          return required
        }
      }
      if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression') return false
      if (node.type === 'BlockStatement') {
        // An early return may protect the rest of an immediately invoked body.
        for (const statement of node.body as SourceSyntaxNode[]) {
          if (visit(statement, node)) return true
          if (statement.type === 'IfStatement' || statement.type === 'ReturnStatement' || statement.type === 'ThrowStatement') break
        }
        return false
      }
      if (key) {
        if (!parent || parent.optional) return false
        if (key === 'glob') return parent.type === 'CallExpression' && parent.callee === node
        if (suppliedEnv) return false
        return parent.type === 'MemberExpression' && parent.object === node
          || parent.type === 'VariableDeclarator' && (parent.id as SourceSyntaxNode).type === 'ObjectPattern'
          || (parent.type === 'AssignmentExpression' || parent.type === 'AssignmentPattern') && (parent.left as SourceSyntaxNode).type === 'ObjectPattern'
      }
    } else if (key) {
      return true
    }
    return Object.values(node).some(child => visit(child, node, moduleScope))
  }
  return visit(program, undefined, singleFile)
}

/** Both export paths recognize the same project without executing its scripts. */
export async function readViteExportProject(sourcePath: string | undefined, requiredTransforms?: ExtractHtmlResourcesResult) {
  if (!sourcePath || path.basename(sourcePath).toLowerCase() !== 'index.html') return
  if (requiredTransforms && !usesViteTransforms(requiredTransforms)) return
  const root = path.dirname(sourcePath)
  const spec = await readViteBuild(root)
  if (!spec && !await readViteDevScript(root)) return
  return { root, spec, sourcePath }
}

/** The build and its dependency capture share a lifetime. Only captured bytes
 * leave the temporary directory, never file handles or an implicit fallback. */
export async function captureViteExport(
  window: BrowserWindow, documents: DocumentHostService, input: HtmlDocumentExportRequest,
  filename: string | undefined, capture: (entry: string, frozenEntry?: string) => ReturnType<DocumentHostService['captureHtmlExport']>,
  control?: HtmlBuildControl,
) {
  const project = await readViteExportProject(filename)
  if (!project) return
  const { root, spec, sourcePath } = project
  const previous = await resolveHtmlPreviewResource(root, 'dist/index.html')
  const existing = previous && previous !== sourcePath ? previous : undefined
  const existingBuildRoot = await fs.realpath(path.join(root, 'dist')).catch(() => undefined)
  if (!spec && !existing) throw new UserFacingError('缺少可用的 Vite 构建',
    '未找到构建入口 ' + path.join(root, 'dist', 'index.html') + '，也没有可单独运行的 Vite 构建命令。',
    '请先在项目中完成构建，或打开已有构建的 HTML 入口再导出。')

  const sources = spec ? await captureProjectSources(documents, root) : []
  const pending = sources.filter(s => s.dirty).map(s => s.name)
  const signal = control?.signal ?? new AbortController().signal
  const outDir = spec ? await fs.mkdtemp(path.join(tmpdir(), 'guoling-vite-')) : undefined
  let copy: Awaited<ReturnType<typeof viteProjectCopy>> | undefined
  let version = ''
  try {
    const buildOptions = !spec ? [] : pending.length ? ['构建当前稿', '构建已存版'] : ['构建并导出']
    const buttons = [...buildOptions, ...(existing ? ['使用已有构建'] : []), '取消']
    const plan = spec && outDir ? viteBuildPlan(spec, outDir) : undefined
    const details = plan ? [
      `项目目录　${root}`,
      ...plan.detail,
      '项目配置和插件会以你的本机权限运行。只构建你信任的工程。',
      ...(pending.length ? [
        `当前稿含未保存的修改　${pending.slice(0, 4).join('、')}${pending.length > 4 ? ' 等' : ''}`,
        '构建当前稿会在临时副本中使用这些修改。构建已存版只使用磁盘文件。两者都不会替你保存源文件。',
      ] : ['使用已保存的源码，在独立临时目录构建。网页上的可视编辑记录会另外带入。']),
    ] : []
    if (existing) details.push(`已有构建　${existing}`,
      '使用已有构建时只带入当前网页的可视编辑记录，可能缺少后续源码修改。')
    if (signal.aborted) return null
    const { response, checkboxChecked } = await dialog.showMessageBox(window, {
      ...plan?.options,
      type: 'question', title: spec ? '构建并导出离线网页' : '从已有构建导出离线网页',
      message: spec ? '允许在本机运行以下命令并导出离线网页吗？' : '使用现有的 dist/index.html 导出？',
      detail: details.join('\n'), buttons, defaultId: buttons.length - 1, cancelId: buttons.length - 1, noLink: true,
    })
    if (signal.aborted) return null
    if (existing && buttons[response] === '使用已有构建')
      return { captured: await capture(existing), entry: existing, existingBuildRoot, fresh: false,
        status: '使用已有构建，未重新构建或检查类型。' }
    if (!plan || !spec || !outDir || !buildOptions.includes(buttons[response])) return null
    const chosen = plan.select(checkboxChecked)
    const draft = buttons[response] === '构建当前稿'
    version = draft ? '当前稿' : '已存版'

    const [confirmed, identity] = await Promise.all([
      readViteBuild(root), documents.registry.get(input.documentId).drainIdentity(),
    ])
    if (signal.aborted) return null
    if (confirmed?.script !== spec.script || confirmed.direct !== spec.direct)
      throw new UserFacingError('构建命令已变化', '确认期间项目脚本发生了变化。', '请重新导出并核对命令。')
    if (identity.epoch !== input.epoch || identity.revision !== input.revision || identity.binding.kind !== 'file'
      || identity.binding.path !== sourcePath || identity.binding.bindingVersion !== input.bindingVersion)
      throw new UserFacingError('网页已变化', '确认期间网页内容或文件位置已变化。', '请重新导出。')
    // Even a clean project can change while Vite is loading its graph. Start
    // the build only once every project file and the entry's records are held.
    copy = await viteProjectCopy(root, draft ? sources : [], signal)
    const selected = await readViteBuild(copy.directory)
    if (selected?.script !== spec.script || selected.direct !== spec.direct)
      throw new UserFacingError('构建命令已变化', '所选版本的命令与已确认的命令不同。', '请核对 package.json。')
    const frozenEntry = await fs.readFile(path.join(copy.directory, path.basename(sourcePath)), 'utf8')
    if (signal.aborted) return null
    control?.started()
    await runViteBuild(copy.directory, outDir, signal, chosen.direct)
    if (signal.aborted) return null
    const entry = await resolveHtmlPreviewResource(await fs.realpath(outDir), 'index.html')
    if (!entry) throw new UserFacingError('构建未生成网页入口', '本次构建的独立目录中没有 index.html。',
      '请检查项目的入口和输出设置。未使用旧构建。')
    return { captured: await capture(entry, frozenEntry), entry, existingBuildRoot, fresh: true,
      status: version + ' · ' + chosen.status }
  } catch (error) {
    if (signal.aborted && error === signal.reason) return null
    if (error instanceof UserFacingError) throw error
    throw new UserFacingError('未能完成项目构建', [version, error instanceof Error ? error.message : '构建失败。'].filter(Boolean).join(' · '),
      '请检查本机 Node.js、工程依赖和项目配置。未自动切换到旧构建。')
  } finally {
    await copy?.dispose()
    if (outDir) await fs.rm(outDir, { recursive: true, force: true, maxRetries: 3 })
      .catch(error => console.warn('本次构建临时目录未能回收', outDir, error))
  }
}
