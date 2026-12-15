import { promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { marked } from 'marked'
import { captureHtmlDirectoryClosure, readHtmlClosure } from '../htmlImport/readHtmlClosure'
import { fileResourceMime } from '../../../shared/document/fileResourceMime'
import type { ImportDiagnostic } from '../htmlImport/types'
import { readComponentSourceClosure, type ComponentSourceAnalysisCache } from '../projectFiles/componentSourceClosure'
import { decodeHtmlSource } from '../../../shared/html/sourceEncoding'
import { TaskSourceBindingError, validateSealedTaskModuleBindings, type FrozenTaskSourceBindings } from '../../../shared/workbench/taskSourceBindings'
import { componentModuleSpecifier } from '../../../core/components/source/moduleSpecifier'
import type { SnapshotCaptureMetrics } from './snapshotCaptureMetrics'
import type { JavaScriptAnalysisCache } from '../htmlImport/extractHtmlResources'

const SOURCE = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx'])
const inside = (root: string, target: string) => {
  const relative = path.relative(root, target)
  return relative === '' || relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

/** A final reply has a logical entry path but no file. Never overwrite a source
 * with that name to discover its relative images. */
export async function delegationTextImages(root: string, entry: string, text: string, signal: AbortSignal) {
  const base = path.dirname(path.join(root, entry))
  let html = text
  if (/\.(?:md|markdown)$/i.test(entry)) {
    const renderer = new marked.Renderer()
    renderer.code = ({ lang, text }) => lang === 'html' ? text : lang === 'css' ? `<style>${text}</style>` : ''
    html = marked.parse(text, { async: false, renderer })
  }
  const closure = await captureHtmlDirectoryClosure({ root, base, html, portableData: true, readFile: filename => fs.readFile(filename, { signal }) })
  const images = new Map<string, Uint8Array>()
  for (const [relative, bytes] of closure.siblingFiles) {
    const name = path.relative(root, path.resolve(base, relative)).split(path.sep).join('/')
    if (fileResourceMime(name).startsWith('image/')) images.set(name, bytes)
  }
  return { images, diagnostics: closure.diagnostics }
}

/** Follow actual supported relative consumers from declared entries, never enumerate the workspace. */
export async function delegationArtifactClosure(copyRoot: string, entries: readonly string[], signal: AbortSignal,
  sourceBindings: readonly FrozenTaskSourceBindings[] = [], metrics?: SnapshotCaptureMetrics,
  readFile?: (filename: string) => Promise<Uint8Array>): Promise<{
  names: readonly string[]; diagnostics: readonly string[]
}> {
  const root = await fs.realpath(copyRoot), names = new Set(entries), pending = [...entries], diagnostics = new Set<string>()
  const bindings = new Map(sourceBindings.map(source => [source.name, source.moduleBindings]))
  if (bindings.size !== sourceBindings.length) throw new TaskSourceBindingError('同次捕获的模块绑定入口重名')
  const expected = new Map<string, string>()
  for (const source of sourceBindings) {
    if (!source.moduleBindings || typeof source.moduleBindings !== 'object' || Array.isArray(source.moduleBindings))
      throw new TaskSourceBindingError('同次捕获的模块绑定不完整')
    for (const value of [source, ...Object.values(source.moduleBindings)]) {
      if (!value || typeof value.name !== 'string' || !/^[a-f0-9]{64}$/.test(value.digest)
        || expected.has(value.name) && expected.get(value.name) !== value.digest)
        throw new TaskSourceBindingError('同次捕获的模块绑定混合了无效或不同文件版本')
      expected.set(value.name, value.digest)
    }
  }
  const pool = [...expected].map(([name, digest]) => ({ name, digest }))
  for (const source of sourceBindings) validateSealedTaskModuleBindings(source.moduleBindings, pool)
  const analysisCache: ComponentSourceAnalysisCache = new Map()
  const mediaAnalysisCache: JavaScriptAnalysisCache = new Map()
  const analyzed = new Set<string>()
  const readBytes = readFile ?? (async (filename: string) => {
    const started = performance.now(), bytes = await fs.readFile(filename, { signal })
    metrics?.read(bytes, performance.now() - started)
    return bytes
  })
  const readBound = async (name: string) => {
    signal.throwIfAborted()
    const requested = path.resolve(root, name)
    if (!inside(root, requested) || requested === root) throw new TaskSourceBindingError('模块绑定离开当前授权候选副本')
    try {
      const filename = await fs.realpath(requested)
      if (!inside(root, filename) || !(await fs.stat(filename)).isFile()) throw new Error('不是授权普通文件')
      const bytes = await readBytes(filename)
      if ((metrics?.hash(bytes) ?? createHash('sha256').update(bytes).digest('hex')) !== expected.get(name)) throw new Error('来源字节版本不符')
      return { name, bytes }
    } catch (error) {
      signal.throwIfAborted()
      throw new TaskSourceBindingError(`冻结模块 ${name} 缺失、改名或版本不符：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const boundModule = async (name: string, reference: string) => {
    const owner = bindings.get(name), pathname = componentModuleSpecifier(reference).pathname
    const binding = owner && (Object.hasOwn(owner, reference) ? owner[reference] : Object.hasOwn(owner, pathname) ? owner[pathname] : undefined)
    return binding ? readBound(binding.name) : undefined
  }
  const add = (filename: string) => {
    if (!inside(root, filename) || filename === root) return
    const name = path.relative(root, filename).split(path.sep).join('/')
    if (!names.has(name)) { names.add(name); pending.push(name) }
  }
  while (pending.length) {
    signal.throwIfAborted()
    const name = pending.shift()!, extension = path.posix.extname(name).toLowerCase()
    const bound = expected.has(name) ? await readBound(name) : undefined
    for (const target of Object.values(bindings.get(name) ?? {})) add(path.resolve(root, target.name))
    if (analyzed.has(name)) continue
    if (!SOURCE.has(extension) && !['.html', '.htm', '.css', '.md', '.markdown'].includes(extension)) continue
    try {
      const filename = await fs.realpath(path.resolve(root, name))
      if (!inside(root, filename)) { diagnostics.add(`${name}：成果依赖离开当前候选副本，保留入口及其他可用文件`); continue }
      const bytes = bound?.bytes ?? await readBytes(filename)
      const html = extension === '.html' || extension === '.htm'
      const text = html ? decodeHtmlSource(bytes).text
        : new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      if (SOURCE.has(extension)) {
        const closure = await readComponentSourceClosure({ filename, rootDir: root, bytes, text, signal, analysisCache, boundModule, readFile: readBytes,
          onAnalysis: metrics?.analysis, mediaAnalysisCache, onMediaAnalysis: metrics?.mediaAnalysis })
        for (const relative of closure.files.keys()) {
          add(path.resolve(root, relative))
          // The source owner already traversed every source/CSS dependency. Keep
          // binding verification above, without preparing that closure again.
          const extension = path.posix.extname(relative).toLowerCase()
          if (SOURCE.has(extension) || extension === '.css') analyzed.add(relative)
        }
        // The source closure owner may add diagnostics without changing its file map contract.
        for (const diagnostic of (closure as typeof closure & { diagnostics?: readonly ImportDiagnostic[] }).diagnostics ?? [])
          diagnostics.add(`${name}：${diagnostic.message}`)
      } else {
        const sourceHtml = extension === '.css' ? `<style>${text.replace(/<\/style/gi, '<\\/style')}</style>`
          : extension === '.md' || extension === '.markdown' ? await marked.parse(text, { async: false }) : text
        const closure = await readHtmlClosure({ htmlPath: filename, rootDir: root, sourceHtml, readFile: readBytes, portableData: html,
          javascriptAnalysisCache: mediaAnalysisCache, onJavaScriptAnalysis: metrics?.mediaAnalysis })
        for (const relative of closure.siblingFiles.keys()) add(path.resolve(path.dirname(filename), relative))
        for (const diagnostic of closure.diagnostics)
          diagnostics.add(`${name}：${diagnostic.message}`)
      }
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof TaskSourceBindingError) throw error
      diagnostics.add(`${name}：无法完整读取成果依赖（${error instanceof Error ? error.message : String(error)}）；保留原入口及其他可用文件`)
    }
  }
  signal.throwIfAborted()
  return { names: [...names], diagnostics: [...diagnostics] }
}
