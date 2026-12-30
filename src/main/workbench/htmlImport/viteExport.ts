import { dialog, type BrowserWindow } from 'electron'
import type { AnyNode, Function as FunctionNode, Identifier } from 'acorn'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { UserFacingError } from '../../../shared/errors'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { isFunction, property, scripts, syntax, type Script } from '../../../shared/html/programRouteSyntax'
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
export function usesViteTransforms(document: ExtractHtmlResourcesResult, scope: 'project' | 'single-file' = 'project', warnings?: string[]) {
  // Vite also substitutes HTML environment constants without a module entry.
  const htmlEnv = /%(?:MODE|BASE_URL|PROD|DEV|SSR|VITE_[\w.-]+)%/
  if (scope === 'project' && htmlEnv.test(document.html) && scanHtmlSource(document.html).tokens.some(token =>
    token.kind !== 'comment' && htmlEnv.test(document.html.slice(token.span.start, token.span.end)))) return true
  const candidate = (text: string) => text.includes('import') && text.includes('meta') && /\b(env|glob)\b/.test(text)
  if (!candidate(document.html) && !Object.values(document.modules ?? {}).some(candidate)) return false
  // Match portablePrograms: import() in a classic script can be the only entry.
  const graph = webModuleCompilationInput(document, document.classicImports)
  if (!graph) return false
  // A project still needs transforms for code used later. Standalone startup
  // follows only actual reads in module bodies and their page configuration.
  const files = Object.entries(graph.input.files).filter(([, code]) => candidate(code))
  const page = scope === 'single-file' && files.some(([, code]) => /\b(window|globalThis)\b/.test(code))
    ? scripts(document.html) : undefined
  const classic: Script[] = [], deferred = new Map<string, Script>()
  if (page) {
    const inline = new Map(page.inputs.filter(input => !input.attribute).map(input => [input.offset, input]))
    let index = 0
    for (const tag of page.tokens) {
      if (tag.kind !== 'start-tag' || tag.name !== 'script') continue
      const path = graph.entries[index++], script = inline.get(tag.span.end)
      if (!script || tag.attributes?.some(attr => attr.name === 'async' || attr.name === 'src')) continue
      if (!script.module) classic.push(script)
      else if (path) deferred.set(path, script)
    }
  }
  function uses(value: unknown): boolean {
    if (Array.isArray(value)) return value.some(uses)
    return !!value && typeof value === 'object' && 'type' in value && (!!viteMember(value) || Object.values(value).some(uses))
  }
  const active = new Set<Script>()
  for (const [path, code] of files) {
    const script = deferred.get(path)
    const root = script?.root ?? parseSourceSyntax(code) as unknown as AnyNode
    if (!root || !uses(root)) continue
    if (scope === 'project') return true
    if (script) active.add(script)
    else {
      const standalone = { root, code, offset: 0, module: true }
      if (startupRequiresVite([standalone], new Set([standalone]), warnings)) return true
    }
  }
  return active.size > 0 && startupRequiresVite([...classic, ...deferred.values()], active, warnings)
}

// Only an unconditional access to an absent value justifies refusing an
// external, single-file grant. Follow direct synchronous initializers, not a
// simulated event loop. A callback can provide configuration after suspension.
function startupRequiresVite(inputs: Script[], active: Set<Script>, warnings?: string[]) {
  const ast = syntax(inputs)
  type Value = 'missing-env' | 'undefined' | 'null' | 'glob' | undefined | {
    fields?: Map<string, Value>; fn?: FunctionNode
  }
  const slots = new Map<AnyNode, Value>()
  const host = { fields: new Map<string, Value>() }
  const binding = (id: Identifier) => ast.bindingAt(id, id.name)
  const global = (id: AnyNode, name: string) => id.type === 'Identifier' && id.name === name && binding(id) === undefined
  const pageVars = new Set<string>()
  const writers = new Set<FunctionNode>()
  const writes = new Set<Script>()
  const hostWrites = new Set<string>()
  for (const node of ast.nodes) {
    if (node.type === 'FunctionDeclaration' && node.id) slots.set(node.id, { fn: node })
    if (node.type === 'VariableDeclaration' && node.kind === 'var' && !ast.script(node).module && ast.parent(node)?.type === 'Program')
      for (const { id } of node.declarations) if (id.type === 'Identifier') pageVars.add(id.name)
    if (node.type !== 'AssignmentExpression') continue
    if (viteMember(node.left) === 'env') {
      writes.add(ast.script(node))
      const fn = ast.enclosing(node)
      for (let owner = fn; owner && isFunction(owner); owner = ast.enclosing(owner)) writers.add(owner)
    }
    if (node.left.type === 'MemberExpression' && isFunction(ast.enclosing(node))) {
      const key = property(node.left.property, node.left.computed)
      if (key && (global(node.left.object, 'window') || global(node.left.object, 'globalThis'))) hostWrites.add(key)
    }
  }
  let env: Value, required = false, uncertain = false, suspended = false, pendingConfig = false
  // Bound direct-call expansion; recursive or opaque code is not proof of a missing value.
  let remaining = ast.nodes.length * 2
  const calls = new Set<FunctionNode>()
  function assign(target: AnyNode, value: Value) {
    if (target.type === 'Identifier') {
      const key = binding(target)
      if (key) slots.set(key, value)
      if (pageVars.has(target.name) && !ast.script(target).module && ast.enclosing(target)?.type === 'Program')
        host.fields.set(target.name, value)
    } else if (target.type === 'AssignmentPattern') {
      assign(target.left, value === 'undefined' ? visit(target.right) : value)
    } else if (target.type === 'ObjectPattern' || target.type === 'ArrayPattern') {
      if (value === 'missing-env') required = true
      const parts = target.type === 'ObjectPattern' ? target.properties : target.elements
      for (const [i, part] of parts.entries()) {
        if (!part) continue
        const key = part.type === 'Property' ? property(part.key, part.computed) : String(i)
        const fields = typeof value === 'object' && value.fields
        assign(part.type === 'Property' ? part.value : part, fields && key != null ? get(fields, key) : undefined)
      }
    } else if (target.type === 'MemberExpression') {
      if (viteMember(target) === 'env') env = value === 'undefined' || value === 'null' ? 'missing-env' : value
      else {
        const object = visit(target.object), key = property(target.property, target.computed)
        if (typeof object === 'object' && key != null) object.fields?.set(key, value)
      }
    }
  }
  function get(fields: Map<string, Value>, key: string) {
    return fields.has(key) ? fields.get(key) : 'undefined' as const
  }
  function visit(node: AnyNode | null | undefined): Value {
    if (!node || required || suspended) return
    if (calls.size && --remaining < 0) { if (writes.has(ast.script(node))) env = undefined; return }
    if (node.type === 'Identifier') {
      if (global(node, 'window') || global(node, 'globalThis')) return host
      if (global(node, 'undefined')) return 'undefined'
      const key = binding(node)
      return key ? slots.get(key) : undefined
    }
    if (node.type === 'Literal') return node.value === null ? 'null' : undefined
    if (node.type === 'Program' || node.type === 'BlockStatement') {
      for (const item of node.body) {
        if (item.type === 'ReturnStatement') return visit(item.argument)
        if (item.type === 'ThrowStatement') break
        if (item.type === 'IfStatement' && item.test.type === 'UnaryExpression' && item.test.operator === '!') {
          const value = visit(item.test.argument)
          if (typeof value === 'object') { visit(item.alternate); continue }
          if (value && item.consequent.type === 'ReturnStatement') return visit(item.consequent.argument)
        }
        visit(item)
        if (node.type === 'BlockStatement' && item.type === 'IfStatement') break
      }
      return 'undefined'
    }
    if (isFunction(node)) return { fn: node }
    if (node.type === 'VariableDeclarator') {
      if (node.init) assign(node.id, visit(node.init))
      return
    }
    if (node.type === 'MemberExpression') {
      const name = viteMember(node)
      if (name === 'env') return env
      if (name === 'glob') return 'glob'
      const object = visit(node.object)
      if (viteMember(node.object) === 'env' && !node.optional && !object) uncertain = true
      if (object === 'missing-env' && !node.optional) required = true
      const key = property(node.property, node.computed)
      if (object === host && key != null && !host.fields.has(key) && hostWrites.has(key)) return
      if (typeof object === 'object' && object.fields && key != null) return get(object.fields, key)
      return
    }
    if (node.type === 'ObjectExpression' || node.type === 'ArrayExpression') {
      const fields = new Map<string, Value>()
      for (const [i, part] of (node.type === 'ObjectExpression' ? node.properties : node.elements).entries()) {
        if (!part) continue
        if (part.type === 'SpreadElement') {
          const spread = visit(part.argument)
          if (typeof spread !== 'object' || !spread.fields) return
          for (const [name, value] of spread.fields) fields.set(name, value)
        } else {
          const key = part.type === 'Property' ? property(part.key, part.computed) : String(i)
          const value = visit(part.type === 'Property' ? part.value : part)
          if (key != null) fields.set(key, value)
        }
      }
      return { fields }
    }
    if (node.type === 'UnaryExpression') {
      if (node.operator === 'delete') assign(node.argument, 'undefined')
      else visit(node.argument)
      return node.operator === 'void' ? 'undefined' : undefined
    }
    if (node.type === 'AssignmentExpression') {
      if ((node.operator === '??=' || node.operator === '||=') && typeof visit(node.left) === 'object') return
      const value = visit(node.right)
      if (!suspended) assign(node.left, value)
      return value
    }
    if (node.type === 'LogicalExpression') {
      const left = visit(node.left)
      if (node.operator === '&&' || typeof left === 'object' || !left) return left
      return visit(node.right)
    }
    if (node.type === 'ConditionalExpression' || node.type === 'IfStatement') {
      const test = node.test
      if (test.type === 'UnaryExpression' && test.operator === '!' && visit(test.argument))
        return visit(node.consequent)
      if (env === 'missing-env' && test.type === 'BinaryExpression' && (test.operator === '==' || test.operator === '===')) {
        const missing = (left: AnyNode, right: AnyNode) => viteMember(left) === 'env'
          ? right.type === 'Identifier' && visit(right) === 'undefined' || test.operator === '==' && right.type === 'Literal' && right.value === null
          : left.type === 'UnaryExpression' && left.operator === 'typeof' && viteMember(left.argument) === 'env'
            && right.type === 'Literal' && right.value === 'undefined'
        if (missing(test.left, test.right) || missing(test.right, test.left)) return visit(node.consequent)
      }
      return visit(test)
    }
    if (node.type === 'TryStatement' && node.handler) return visit(node.finalizer)
    if (node.type === 'AwaitExpression') {
      visit(node.argument)
      // A direct call runs its synchronous prefix. An unrelated await cannot
      // prove when an initializer passed to a callback has (or hasn't) run.
      if (!active.has(ast.script(node)) || calls.size && writes.has(ast.script(node))) suspended = true
      else if (pendingConfig && env === 'missing-env') env = undefined
      return
    }
    if (node.type === 'CallExpression' || node.type === 'NewExpression') {
      const callee = visit(node.callee)
      if (callee === 'glob' && node.type === 'CallExpression' && !node.optional) required = true
      const args = node.arguments.map(visit)
      if (args[0] === host && node.callee.type === 'MemberExpression' && global(node.callee.object, 'Object')
        && property(node.callee.property, node.callee.computed) === 'assign') {
        for (const source of args.slice(1)) if (typeof source === 'object' && source.fields)
          for (const [name, value] of source.fields) host.fields.set(name, value)
      }
      const fn = typeof callee === 'object' && callee.fn
      if (args.some(arg => typeof arg === 'object' && arg.fn && writers.has(arg.fn))) pendingConfig = true
      if (!fn || fn.generator || calls.has(fn) || suspended) return
      if (fn.async && writers.has(fn)) pendingConfig = true
      calls.add(fn)
      fn.params.forEach((param, i) => assign(param, i < args.length ? args[i] : 'undefined'))
      const result = visit(fn.body)
      calls.delete(fn)
      suspended = false
      return fn.async ? undefined : result
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) { for (const item of child) if (item?.type) visit(item) }
      else if (child?.type) visit(child)
    }
  }
  for (const script of inputs) {
    env = 'missing-env'
    required = suspended = pendingConfig = false
    visit(script.root)
    if (active.has(script) && required) return true
  }
  const warning = '网页依赖动态配置的 import.meta.env，无法确认启动时是否已加载。请断网试开，若缺少环境值，请使用「导出离线网页」构建 Vite 项目。'
  if (uncertain && warnings && !warnings.includes(warning)) warnings.push(warning)
  return false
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
