import { changesMetaUrl, isMetaUrl, localJsonImportEdits } from '../../../shared/html/modules/moduleMetadata'
import { parse, tokenizer } from 'acorn'
import { createWebModuleResolver, localModulePath, moduleBindingKey } from '../../../shared/html/modules/moduleGraph'
import type { ModuleCompilationInput, ModuleCompilationResult, ModuleCompilationDiagnostic, CompiledJavaScriptModule } from '../../../shared/html/modules/contracts'
import { cssImportReferences } from '../../../shared/composition/projectReferences'
import { isRawTextModule, wrapCssImport } from '../../../core/htmlImport/extractHtmlResources'
import { browserCompatibilityTarget } from '../../../shared/browser/browserCompatibility'
import { moduleImportReferences } from '../../../shared/runtime/moduleImportReferences'
import { csvModule, loadRuntimeEsbuild, sourceLoader } from '../../../core/delivery/esbuildRuntime'

type AstNode = { type: string; start: number; end: number; [name: string]: unknown }
const pathname = (value: string) => value.split(/[?#]/, 1)[0]!
const isImportMeta = (node: AstNode) => node.type === 'MetaProperty' && (node.meta as AstNode).name === 'import'
const resolveModuleReference = createWebModuleResolver({ URL, decodeURI })

/** Transpile supplied local HTML modules without bundling or running them. Native ESM owns evaluation. */
export async function compileHtmlModules(input: ModuleCompilationInput): Promise<ModuleCompilationResult> {
  const modules: Record<string, CompiledJavaScriptModule> = {}, diagnostics: ModuleCompilationDiagnostic[] = []
  if (input.htmlModuleDocuments?.length) {
    for (const document of input.htmlModuleDocuments) {
      const result = await compileHtmlModules({ ...input, htmlModuleDocuments: undefined, htmlModuleBindings: document.bindings,
        files: document.overrides ? { ...input.files, ...document.overrides } : input.files,
        entry: document.entries[0] ?? input.entry, moduleEntries: document.entries })
      diagnostics.push(...(result.status === 'ready' ? result.artifact.diagnostics : result.diagnostics))
      if (result.status !== 'ready') continue
      for (const [path, module] of Object.entries(result.artifact.modules ?? {})) {
        let code = module.code
        if (document.namespace && code.includes('guoling-module-url:')) {
          const edits: Array<{ start: number; end: number; value: string }> = []
          for (const token of tokenizer(code, { ecmaVersion: 'latest', sourceType: 'module' })) {
            const value = 'value' in token ? token.value : undefined
            if (token.type.label === 'string' && typeof value === 'string' && value.startsWith('guoling-module-url:')) edits.push({
              start: token.start, end: token.end, value: JSON.stringify(`guoling-module-url:${document.namespace}${value.slice('guoling-module-url:'.length)}`) })
          }
          for (const edit of edits.reverse()) code = code.slice(0, edit.start) + edit.value + code.slice(edit.end)
        }
        const oldReferences = moduleImportReferences(module.code), references = moduleImportReferences(code)
        const imports = module.imports.map(reference => {
          const index = oldReferences.findIndex(value => value.start === reference.start && value.end === reference.end)
          const projected = references[index]!
          return { start: projected.start, end: projected.end, path: document.namespace + reference.path }
        })
        const moduleUrls = module.moduleUrls?.map(path => document.namespace + path)
        Object.defineProperty(modules, document.namespace + path, { enumerable: true, configurable: true, writable: true,
          value: { code, imports, ...(moduleUrls?.length ? { moduleUrls } : {}) } })
      }
    }
    return { status: 'ready', artifact: { modules, diagnostics } }
  }
  const { transform } = await loadRuntimeEsbuild()
  // A projected data: or blob: module has no directory for relative import
  // map keys. Keep bare names (including shared libraries) on the page map.
  const embedded = new Map(Object.entries(input.htmlModuleBindings ?? {})
    .filter(([key, url]) => /^(?:\.{1,2}\/|\/)/.test(key) && /^data:/i.test(url)))
  // Supplied files may include unused drafts. Only executable entries and their
  // actual imports belong to the runtime graph; the complete source stays in input.
  const pending = [...new Set(input.moduleEntries ?? [input.entry])]
  const seen = new Set<string>()
  const closeCss = (name: string, stack = new Set<string>()): string => {
    const source = input.files[pathname(name)]
    if (source === undefined) { diagnostics.push({ stage: 'compile', severity: 'warning', file: name, message: `本地样式缺失：${name}；其他样式已保留` }); return '' }
    if (stack.has(name)) return ''
    const next = new Set(stack); next.add(name)
    let result = source
    for (const reference of cssImportReferences(source).reverse()) {
      const target = localModulePath(reference.reference, name, true)
      if (!target) continue
      const imported = closeCss(target, next)
      const wrapped = wrapCssImport(imported, reference.conditions)
      if (wrapped === undefined) { diagnostics.push({ stage: 'compile', severity: 'warning', file: name, message: '本地样式导入条件暂不能等价承载；原引用已保留' }); continue }
      result = result.slice(0, reference.start) + wrapped + result.slice(reference.end)
    }
    return result
  }
  while (pending.length) {
    const name = pending.shift()!
    if (seen.has(name)) continue
    seen.add(name)
    const raw = isRawTextModule(name)
    const source = input.files[raw ? name : pathname(name)]
    if (source === undefined) {
      diagnostics.push({ stage: 'compile', severity: 'error', file: name, message: `本地模块缺失：${name}；原引用和其他内容已保留` })
      continue
    }
    try {
      // A local side-effect CSS import uses the same editable graph. The browser
      // receives an ordinary module that installs the closed stylesheet once.
      if (/\.css$/i.test(pathname(name))) {
        const output = await transform(closeCss(name), { loader: 'css', target: browserCompatibilityTarget, minify: input.options?.minify ?? false })
        const css = JSON.stringify(output.code).replace(/</g, '\\u003c')
        modules[name] = { code: `const css=${css};const style=document.createElement('style');style.textContent=css;document.head.append(style);export default css;`, imports: [] }
        diagnostics.push(...output.warnings.map(warning => ({ stage: 'compile' as const, severity: 'warning' as const, file: name, message: warning.text })))
        continue
      }
      const csv = !raw && /\.csv$/i.test(pathname(name)) ? await csvModule(source) : undefined
      const loader = csv?.loader ?? sourceLoader(name) ?? 'js'
      const output = await transform(csv?.contents ?? source, { loader, charset: 'utf8', format: 'esm', target: browserCompatibilityTarget, supported: { 'import-attributes': true },
        sourcefile: pathname(name), sourcemap: input.options?.sourceMap ? 'inline' : false,
        minify: input.options?.minify ?? false })
      let code = output.code
      const resolveImport = (reference: string) => resolveModuleReference(reference, name, false,
        { namespace: '', bindings: input.htmlModuleBindings ?? {} })
      const metadata: { start: number; end: number; value: string }[] = []
      const moduleUrls = new Set<string>()
      const tree = parse(code, { ecmaVersion: 'latest', sourceType: 'module' }) as unknown as AstNode
      const identifiers = new Set<string>()
      let mutable = false, sharedMeta = false
      const inspect = (node: AstNode): void => {
        // A direct .url read can stay a literal. A destructuring pattern or
        // alias observes the same metadata object as all other reads.
        if (isMetaUrl(node)) return
        sharedMeta ||= isImportMeta(node)
        if (node.type === 'Identifier') identifiers.add(node.name as string)
        mutable ||= changesMetaUrl(node)
        for (const child of Object.values(node)) {
          if (Array.isArray(child)) child.forEach(value => { if (value && typeof value === 'object' && 'type' in value) inspect(value as AstNode) })
          else if (child && typeof child === 'object' && 'type' in child) inspect(child as AstNode)
        }
      }
      inspect(tree)
      let index = 0
      while (identifiers.has(`__guoling_meta_url_cell${index}`) || identifiers.has(`__guoling_meta_url_get${index}`)) index++
      const cell = `__guoling_meta_url_cell${index}`, getter = `__guoling_meta_url_get${index}`
      const originalUrl = JSON.stringify(new URL(name, 'https://guoling.local/').href)
      const visitMetadata = (node: AstNode): void => {
        // The local JSON loader emits ESM. Drop its JSON-only request before
        // computing import offsets, leaving external and missing modules alone.
        const options = node.type === 'ImportExpression' ? node.options as AstNode | null : undefined
        if (node.source && (options || (node.attributes as AstNode[] | undefined)?.length)) {
          const source = node.source as AstNode
          const target = source.type === 'Literal' && typeof source.value === 'string' && resolveImport(source.value)
          if (target && sourceLoader(target) === 'json' && Object.hasOwn(input.files, pathname(target))) {
            metadata.push(...localJsonImportEdits(node))
          }
        }
        if (!mutable && node.type === 'NewExpression' && (node.callee as AstNode)?.type === 'Identifier' && (node.callee as AstNode).name === 'URL' && isMetaUrl((node.arguments as AstNode[])[1])) {
          const first = (node.arguments as AstNode[])[0], reference = first?.type === 'Literal' && typeof first.value === 'string' ? first.value : undefined
          const target = reference && localModulePath(reference, name)
          if (target && Object.hasOwn(input.files, pathname(target)) && /\.[cm]?js(?:[?#]|$)/i.test(target)) {
            metadata.push({ start: node.start, end: node.end, value: `new URL(${JSON.stringify(`guoling-module-url:${target}`)})` })
            moduleUrls.add(target); pending.push(target); return
          }
          if (!reference) diagnostics.push({ stage: 'compile', severity: 'warning', file: name, message: '动态模块相对 URL 保留源基址；其运行时目标无法静态投影，原源码已保留' })
        }
        if (isMetaUrl(node)) {
          metadata.push({ start: node.start, end: node.end,
            value: mutable || sharedMeta ? `${getter}().url` : originalUrl })
          return
        }
        if (isImportMeta(node)) metadata.push({ start: node.start, end: node.end, value: `(${getter}())` })
        for (const child of Object.values(node)) {
          if (Array.isArray(child)) child.forEach(value => { if (value && typeof value === 'object' && 'type' in value) visitMetadata(value as AstNode) })
          else if (child && typeof child === 'object' && 'type' in child) visitMetadata(child as AstNode)
        }
      }
      visitMetadata(tree)
      if (embedded.size) for (const { start, end, reference } of moduleImportReferences(code)) {
        const url = reference && embedded.get(moduleBindingKey(reference, name))
        if (url) metadata.push({ start, end, value: JSON.stringify(url) })
      }
      for (const span of metadata.sort((a, b) => b.start - a.start || b.end - a.end)) code = code.slice(0, span.start) + span.value + code.slice(span.end)
      // ESM cycles can call a hoisted export before this module evaluates. The
      // var has no initializer, so it neither adds TDZ nor resets an early write.
      if (mutable || sharedMeta) {
        const insertion = (tree.body as AstNode[])[0]!.start
        // Preserve host-provided members and writes through an alias.
        const initialize = sharedMeta
          ? `if(!${cell}){${cell}=import.meta;${cell}.url=${originalUrl}}return ${cell}`
          : `return ${cell} ||= {__proto__:null,url:${originalUrl}}`
        const declarations = `var ${cell};function ${getter}(){${initialize}}\n`
        code = code.slice(0, insertion) + declarations + code.slice(insertion)
      }
      const imports: CompiledJavaScriptModule['imports'] = []
      for (const value of moduleImportReferences(code)) {
        // The browser consumes this document's embedded import map alongside
        // our projected local files. It has no sibling path to compile.
        const binding = value.reference && input.htmlModuleBindings?.[moduleBindingKey(value.reference, name)]
        if (binding && /^data:/i.test(binding)) continue
        const target = value.reference === undefined ? undefined : resolveImport(value.reference)
        if (target) { imports.push({ start: value.start, end: value.end, path: target }); pending.push(target) }
        else if (!value.reference || !/^data:/i.test(value.reference)) diagnostics.push({
          stage: 'compile', severity: value.reference === undefined ? 'warning' : 'error', file: name,
          message: `模块引用 ${value.reference ?? '（运行时动态表达式）'} 保留原样；当前仅收集可静态读取的本地模块` })
      }
      modules[name] = { code, imports, ...(moduleUrls.size ? { moduleUrls: [...moduleUrls] } : {}) }
      diagnostics.push(...output.warnings.map(warning => ({ stage: 'compile' as const, severity: 'warning' as const, file: name, message: warning.text })))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      diagnostics.push({ stage: 'compile', severity: 'error', file: name, message })
      // Keep this failure local. Valid sibling entries still have their own browser modules.
      modules[name] = { code: `throw new Error(${JSON.stringify(`${name}: ${message}`)})`, imports: [] }
    }
  }
  return { status: 'ready', artifact: { modules, diagnostics } }
}
