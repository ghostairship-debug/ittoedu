import { authoredDocumentBootstrap, authoredDocumentProgramsSource } from '../../../components/web/authoredDocumentBootstrap'
import { webModuleCompilationInput, type WebRuntimeData } from '../../../components/web/moduleGraph'
import type { InMemoryComponentCompilation } from '../../../core/components/compilation/InMemoryComponentCompilation'
import type { ComponentProjectFileInput } from '../../../core/projectFiles/componentPlatform'
import { ToolError } from '../../../core/tools/ToolError'
import { extractHtmlResources } from './extractHtmlResources'

const unavailable = (reason: string) => new ToolError('workflow-product-contract',
  '未能把本地依赖打包为单文件 HTML，未写入交付文件，封存候选仍可读取。' + reason)

/** Only the worker's sealed file group is available here. No disk or network fallback. */
export async function preparePortableHtml(group: ComponentProjectFileInput,
  compilation: Pick<InMemoryComponentCompilation, 'compile'>): Promise<Uint8Array> {
  if (group.text === undefined) throw unavailable('HTML 入口无法解码。')
  const closure = extractHtmlResources({ html: group.text, siblingFiles: group.siblingFiles })
  const missing = closure.diagnostics.filter(issue => ['missing-relative-resource', 'missing-relative-directory',
    'unmanaged-relative-resource', 'unsupported-css-import', 'recursive-html-document', 'unresolved-project-resource',
    'css-import-cycle', 'conflicting-js-rewrite', 'script-rewrite'].includes(issue.code)
    || issue.code === 'unsupported-script-source' && issue.reference && !/^data:/i.test(issue.reference))
  if (missing.length) throw unavailable([...new Set(missing.map(issue => issue.reference ?? issue.message))].join('、'))
  // Keep the authored bytes, encoding, script text and markup when nothing needs relocation.
  if (!closure.localReferences.length) return group.bytes
  const media = new Map(closure.resources.map(resource =>
    [resource.key, 'data:' + resource.mediaType + ';base64,' + Buffer.from(resource.bytes).toString('base64')]))
  const embed = (text: string) => text.replace(/cw-resource(:|%3A)([a-f0-9]{64})/gi, (raw, colon: string, key: string) => {
    const url = media.get(key)
    return url ? colon === ':' ? url : encodeURIComponent(url) : raw
  })
  const document: WebRuntimeData = { html: embed(closure.html) }
  if (closure.modules) {
    document.modules = Object.fromEntries(Object.entries(closure.modules).map(([key, code]) => [key, embed(code)]))
    const prepared = webModuleCompilationInput(document)
    if (!prepared) throw unavailable('未找到本地 ES 模块的执行入口。')
    const result = await compilation.compile(prepared.input)
    if (result.status !== 'ready') throw unavailable(result.diagnostics.map(item => item.message).join('；'))
    if (!result.artifact.modules) throw unavailable('缺少本地 ES 模块编译结果。')
    document.moduleGraph = { modules: result.artifact.modules, entries: prepared.entries }
  }
  const html = document.moduleGraph || /data-cw-(?:defer|async)|data-guoling-classic-source/i.test(document.html)
    ? authoredDocumentBootstrap(document, { instanceId: group.filename, nonce: 'standalone', resources: {},
      programsOnly: true, bridge: authoredDocumentProgramsSource })
    : document.html
  // The original may declare a legacy charset. A BOM makes browsers consume the emitted UTF-8.
  return new TextEncoder().encode('\uFEFF' + html)
}
