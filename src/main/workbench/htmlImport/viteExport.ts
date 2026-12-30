import { dialog, type BrowserWindow } from 'electron'
import type { AnyNode, Function as FunctionNode, Identifier, MemberExpression } from 'acorn'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { UserFacingError } from '../../../shared/errors'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { isFunction, property, scripts, syntax } from '../../../shared/html/programRouteSyntax'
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
  if (!graph) return false
  let injected: ReturnType<typeof pageGlobals> | undefined
  return Object.entries(graph.input.files).some(([path, text]) =>
    candidate(text) && moduleUsesVite(text, scope === 'single-file', name =>
      (injected ??= pageGlobals(document.html, graph.entries))(path, name)))
}

// Classic scripts run during parsing. Deferred modules can also share window
// properties, but only earlier writes can supply another module's startup.
function pageGlobals(html: string, entries: Record<string, string>) {
  const { inputs, tokens } = scripts(html)
  const order = new Map<string, number>(), position = new Map<number, number>()
  let index = 0
  for (const tag of tokens) {
    if (tag.kind !== 'start-tag' || tag.name !== 'script') continue
    const path = entries[index++]
    if (!path || tag.attributes?.some(attr => attr.name === 'async')) continue
    position.set(tag.span.end, index)
    if (!order.has(path)) order.set(path, index)
  }
  const first = new Map<string, number>()
  const page = syntax(inputs.filter(input => !input.attribute))
  // A write finishes after its right-hand side, including nested awaits.
  const suspendAt = new Map<number, number>()
  for (const node of page.nodes) {
    if (node.type !== 'AwaitExpression' || page.enclosing(node)?.type !== 'Program') continue
    const { offset } = page.script(node)
    if (!suspendAt.has(offset)) suspendAt.set(offset, node.start)
  }
  for (const node of page.nodes) {
    if (node.type !== 'VariableDeclaration' && node.type !== 'AssignmentExpression') continue
    const script = page.script(node)
    if (node.end > (suspendAt.get(script.offset) ?? Infinity) || page.enclosing(node)?.type !== 'Program') continue
    if (node.type === 'VariableDeclaration') {
      if (!script.module && node.kind === 'var') for (const { id, init } of node.declarations)
        if (id.type === 'Identifier' && init) first.set(id.name, 0)
      continue
    }
    if (node.left.type !== 'MemberExpression') continue
    const { object, property: key, computed } = node.left
    if (object.type !== 'Identifier' || object.name !== 'window' && object.name !== 'globalThis'
      || page.bindingAt(object, object.name) !== undefined) continue
    const name = property(key, computed), at = script.module ? position.get(script.offset) : 0
    if (name != null && at !== undefined && (!first.has(name) || !at)) first.set(name, at)
  }
  return (path: string, name: string) => (first.get(name) ?? Infinity) < (order.get(path) ?? 1)
}

function moduleUsesVite(code: string, singleFile: boolean, supplied: (name: string) => boolean) {
  const program = parseSourceSyntax(code)
  if (!program) return false
  // Reject text-only matches before building bindings. A real project needs
  // Vite even for transforms in code that runs later.
  function uses(value: unknown): boolean {
    if (Array.isArray(value)) return value.some(uses)
    return !!value && typeof value === 'object' && 'type' in value && (!!viteMember(value) || Object.values(value).some(uses))
  }
  if (!uses(program)) return false
  if (!singleFile) return true
  const root = program as unknown as AnyNode
  const scopes = syntax([{ root, code, offset: 0, module: true }])
  const binding = (id: Identifier) => scopes.bindingAt(id, id.name)
  const global = (id: AnyNode, name: string) => id.type === 'Identifier' && id.name === name && binding(id) === undefined

  // Follow only the module's initial evaluation. Values describe known syntax,
  // never results obtained by running author scripts or invoking browser APIs.
  type Frame = { slots: Map<AnyNode, Value>; outer?: Frame; caller?: Frame; fn?: FunctionNode; returned?: boolean }
  type Value = 'missing-env' | 'undefined' | 'null' | 'glob' | 'rejected' | undefined | {
    fields?: Map<string, Value>
    callable?: { fn: FunctionNode; frame: Frame }
    task?: Task
    chain?: { source: Task; method: 'then' | 'catch' | 'finally' }
    resolve?: Task
  }
  type Task = { waiting?: (() => void)[]; result?: Value }
  type Trace = Generator<Value, Value, void>
  // Calls can fan out exponentially even in a tiny module. Limit expansion
  // to two extra syntax walks. An omitted initializer isn't proof of failure.
  let remaining = 2 * scopes.nodes.length
  const writesEnv = scopes.nodes.some(node => node.type === 'AssignmentExpression' && viteMember(node.left) === 'env')
  const host = { fields: new Map<string, Value>() }
  let env: Value = 'missing-env', required = false
  function owner(frame: Frame, key: AnyNode) {
    while (!frame.slots.has(key) && frame.outer) frame = frame.outer
    return frame
  }
  function lookup(id: Identifier, frame: Frame): Value {
    const key = binding(id)
    if (key) return owner(frame, key).slots.get(key)
    if (key === undefined && (id.name === 'globalThis' || id.name === 'window')) return host
    if (key === undefined && id.name === 'undefined') return 'undefined'
  }
  function condition(test: AnyNode, frame: Frame): boolean | undefined {
    if (test.type === 'UnaryExpression' && test.operator === '!') {
      const value = condition(test.argument, frame)
      return value === undefined ? undefined : !value
    }
    if (test.type === 'Identifier' || viteMember(test) === 'env') {
      const value = test.type === 'Identifier' ? lookup(test, frame) : env
      return value === undefined ? undefined : typeof value === 'object'
    }
    if (env !== 'missing-env' || test.type !== 'BinaryExpression' || test.operator !== '==' && test.operator !== '===') return
    const matches = (value: AnyNode, expected: AnyNode) =>
      viteMember(value) === 'env'
        ? expected.type === 'Identifier' && lookup(expected, frame) === 'undefined' || test.operator === '==' && expected.type === 'Literal' && expected.value === null
        : value.type === 'UnaryExpression' && value.operator === 'typeof' && viteMember(value.argument) === 'env'
          && expected.type === 'Literal' && expected.value === 'undefined'
    if (matches(test.left, test.right) || matches(test.right, test.left)) return true
  }

  // A called async function runs up to its first await. Queue one continuation
  // per actual suspension, so that an unrelated await cannot finish the whole
  // initializer. A promise alias waits for the same task as its original.
  const ready: (() => void)[] = [], external: Task[] = []
  function after(value: Value, resume: () => void) {
    const task = typeof value === 'object' && value.task
    if (task && task.waiting) task.waiting.push(resume)
    else ready.push(resume)
  }
  function settle(task: Task, result?: Value) {
    if (!task.waiting) return
    if (typeof result === 'object' && result.task) {
      after(result, () => settle(task, result.task?.result))
      return
    }
    task.result = result
    ready.push(...task.waiting)
    task.waiting = undefined
  }
  function start(trace: Trace): Value {
    const task: Task = { waiting: [] }
    function resume() {
      const step = trace.next()
      if (step.done) settle(task, step.value)
      else after(step.value, resume)
    }
    resume()
    return { task }
  }

  // Aliases share the same fields, including replacement and deletion.
  function* member(node: MemberExpression, frame: Frame, write?: { value: Value }): Trace {
    const key = viteMember(node)
    if (key === 'env') {
      // Unknown calls can supply valid local defaults. Only a known absent
      // value, including a missing global, establishes a required Vite read.
      if (write) env = write.value === 'undefined' || write.value === 'null' ? 'missing-env' : write.value
      return env
    }
    if (key === 'glob') return 'glob'
    const object = yield* visit(node.object, frame)
    if (object === 'missing-env' && !node.optional) required = true
    if (node.computed) yield* visit(node.property, frame)
    if (typeof object !== 'object') return
    const name = property(node.property, node.computed)
    if (object.task && (name === 'then' || name === 'catch' || name === 'finally'))
      return { chain: { source: object.task, method: name } }
    if (name == null || !object.fields) return
    if (write) object.fields.set(name, write.value)
    if (object.fields.has(name)) return object.fields.get(name)
    return object === host && supplied(name) ? undefined : 'undefined'
  }

  // Bind declarations, actual arguments and subsequent assignments alike.
  // A destructuring write replaces the old value even when the key is absent.
  function* assign(target: AnyNode, value: Value, frame: Frame): Trace {
    if (target.type === 'Identifier') {
      const key = binding(target)
      if (key) (key === target ? frame : owner(frame, key)).slots.set(key, value)
    } else if (target.type === 'AssignmentPattern') {
      if (value === 'undefined' || value === 'missing-env') value = yield* visit(target.right, frame)
      yield* assign(target.left, value, frame)
    } else if (target.type === 'ObjectPattern' || target.type === 'ArrayPattern') {
      if (value === 'missing-env') required = true
      const fields = typeof value === 'object' && value.fields
      const parts = target.type === 'ObjectPattern' ? target.properties : target.elements
      for (const [i, part] of parts.entries()) {
        if (!part) continue
        const key = part.type === 'Property' ? property(part.key, part.computed) : String(i)
        const field = fields && key != null ? fields.has(key) ? fields.get(key) : 'undefined' : undefined
        yield* assign(part.type === 'Property' ? part.value : part, field, frame)
      }
    } else if (target.type === 'RestElement') {
      yield* assign(target.argument, {}, frame)
    } else if (target.type === 'MemberExpression') yield* member(target, frame, { value })
    return value
  }

  // Only a known promise schedules a continuation. A fulfilled catch and a
  // finally both pass the original result on, after any cleanup has finished.
  function* continuation(source: Task, method: string, caller: Frame, args: Value[]): Trace {
    yield { task: source }
    if (method === 'finally') {
      const cleanup = yield* invoke(args[0], caller, [])
      if (typeof cleanup === 'object' && cleanup.task) yield cleanup
      return source.result
    }
    const rejected = source.result === 'rejected'
    if (method === 'catch' && !rejected) return source.result
    const handler = args[method === 'then' && rejected ? 1 : 0]
    if (typeof handler !== 'object' || !handler.callable) return source.result
    return yield* invoke(handler, caller, [rejected ? undefined : source.result])
  }

  function* invoke(callee: Value, caller: Frame, args: Value[]): Trace {
    if (typeof callee !== 'object') return
    if (callee.chain) return start(continuation(callee.chain.source, callee.chain.method, caller, args))
    if (callee.resolve) settle(callee.resolve, args.length ? args[0] : 'undefined')
    if (!callee.callable || callee.callable.fn.generator) return
    const { fn, frame: outer } = callee.callable
    for (let parent: Frame | undefined = caller; parent; parent = parent.caller) if (parent.fn === fn) return
    const frame = { slots: new Map(), outer, caller, fn }
    for (const [i, param] of fn.params.entries())
      yield* assign(param, i < args.length ? args[i] : 'undefined', frame)
    const body = visit(fn.body, frame)
    return fn.async ? start(body) : yield* body
  }

  function* visit(node: AnyNode | null | undefined, frame: Frame): Trace {
    if (!node || required) return
    if (frame.fn && --remaining < 0) {
      if (writesEnv) env = undefined
      return
    }
    if (node.type === 'Identifier') return lookup(node, frame)
    if (node.type === 'Literal') return node.value === null ? 'null' : undefined
    if (node.type === 'Program' || node.type === 'BlockStatement') {
      for (const item of node.body) {
        const fn = item.type === 'ExportDefaultDeclaration' || item.type === 'ExportNamedDeclaration' ? item.declaration : item
        if (fn?.type === 'FunctionDeclaration' && fn.id) frame.slots.set(fn.id, { callable: { fn, frame } })
      }
      for (const item of node.body) {
        let statement: AnyNode | null | undefined = item
        if (item.type === 'IfStatement') {
          const branch = condition(item.test, frame)
          if (branch !== undefined) statement = branch ? item.consequent : item.alternate
          if (!statement) continue
        }
        if (statement.type === 'ReturnStatement') {
          frame.returned = true
          return statement.argument ? yield* visit(statement.argument, frame) : 'undefined'
        }
        const result = yield* visit(statement, frame)
        if (frame.returned) return result
        // An early return may protect the rest of an immediately invoked body.
        if (required || statement.type === 'ThrowStatement' || node.type === 'BlockStatement' && statement.type === 'IfStatement') return
      }
      return 'undefined'
    }
    if (isFunction(node)) return { callable: { fn: node, frame } }
    if (node.type === 'VariableDeclarator')
      return yield* assign(node.id, node.init ? yield* visit(node.init, frame) : 'undefined', frame)
    if (node.type === 'MemberExpression') return yield* member(node, frame)
    if (node.type === 'ObjectExpression' || node.type === 'ArrayExpression') {
      let fields: Map<string, Value> | undefined = new Map()
      const parts = node.type === 'ObjectExpression' ? node.properties : node.elements
      for (const [i, part] of parts.entries()) {
        if (!part) continue
        if (part.type === 'SpreadElement') {
          const spread = yield* visit(part.argument, frame)
          if (typeof spread !== 'object' || !spread.fields) fields = undefined
          else if (fields) for (const [key, value] of spread.fields)
            fields.set(node.type === 'ArrayExpression' ? String(fields.size) : key, value)
          continue
        }
        if (part.type === 'Property' && part.computed) yield* visit(part.key, frame)
        const key = part.type === 'Property' ? property(part.key, part.computed) : String(i)
        const value = yield* visit(part.type === 'Property' ? part.value : part, frame)
        if (key != null) fields?.set(key, value)
      }
      return { fields }
    }
    if (node.type === 'UnaryExpression') {
      if (node.operator === 'delete' && node.argument.type === 'MemberExpression') {
        yield* member(node.argument, frame, { value: 'undefined' })
        return
      }
      yield* visit(node.argument, frame)
      return node.operator === 'void' ? 'undefined' : undefined
    }
    if (node.type === 'AssignmentExpression') {
      if (node.operator === '??=' || node.operator === '||=') {
        const prior = yield* visit(node.left, frame)
        if (typeof prior === 'object') return prior
      }
      const value = yield* visit(node.right, frame)
      return yield* assign(node.left, ['=', '??=', '||='].includes(node.operator) ? value : undefined, frame)
    }
    if (node.type === 'LogicalExpression') {
      const left = yield* visit(node.left, frame)
      if (node.operator === '&&' || typeof left === 'object') return left
      // An unknown host value may use the local fallback. Do not require
      // reads in a conditional operand unless we know it will run.
      if (!left) return node.right.type === 'ObjectExpression' ? {} : node.right.type === 'Identifier' ? lookup(node.right, frame) : undefined
      return yield* visit(node.right, frame)
    }
    if (node.type === 'ConditionalExpression' || node.type === 'IfStatement') {
      const branch = condition(node.test, frame)
      if (branch !== undefined) return yield* visit(branch ? node.consequent : node.alternate, frame)
      yield* visit(node.test, frame)
      return
    }
    if (node.type === 'TryStatement' && node.handler) return yield* visit(node.finalizer, frame)
    if (node.type === 'AwaitExpression') {
      const operand = yield* visit(node.argument, frame)
      yield operand
      return typeof operand === 'object' && operand.task ? operand.task.result : operand
    }
    if (node.type === 'CallExpression' || node.type === 'NewExpression') {
      const callee = yield* visit(node.callee, frame)
      if (callee === 'glob' && node.type === 'CallExpression' && !node.optional) required = true
      const args: Value[] = []
      for (const arg of node.arguments) {
        const value = yield* visit(arg.type === 'SpreadElement' ? arg.argument : arg, frame)
        if (arg.type === 'SpreadElement' && typeof value === 'object' && value.fields) args.push(...value.fields.values())
        else args.push(value)
      }
      if (node.type === 'NewExpression' && global(node.callee, 'Promise')) {
        // The executor runs immediately. A later timer cannot complete before
        // the current queue of immediate continuations.
        const task: Task = { waiting: [] }
        yield* invoke(args[0], frame, [{ resolve: task }])
        if (task.waiting) external.push(task)
        return { task }
      }
      if (node.callee.type === 'MemberExpression' && global(node.callee.object, 'Promise')) {
        const method = property(node.callee.property, node.callee.computed)
        if (method === 'reject') return { task: { result: 'rejected' } }
        if (method === 'resolve') return typeof args[0] === 'object' && args[0].task ? args[0] : { task: { result: args.length ? args[0] : 'undefined' } }
        if (method === 'all' || method === 'allSettled') {
          const input = args[0]
          if (typeof input !== 'object' || !input.fields?.size) return
          const task: Task = { waiting: [] }
          let pending = input.fields.size
          for (const item of input.fields.values()) after(item, () => { if (!--pending) settle(task) })
          return { task }
        }
      }
      return yield* invoke(callee, frame, args)
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) { for (const item of child) if (item?.type) yield* visit(item, frame) }
      else if (child?.type) yield* visit(child, frame)
    }
  }

  start(visit(root, { slots: new Map() }))
  while (!required && (ready.length || external.length)) {
    if (ready.length) ready.shift()!()
    else settle(external.shift()!)
  }
  return required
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
