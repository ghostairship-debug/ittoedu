import { authoredDocumentBootstrap, authoredDocumentProgramsSource } from '../../../components/web/authoredDocumentBootstrap'
import { webModuleCompilationInput, type WebRuntimeData } from '../../../components/web/moduleGraph'
import type { InMemoryComponentCompilation } from '../../../core/components/compilation/InMemoryComponentCompilation'
import type { ComponentProjectFileInput } from '../../../core/projectFiles/componentPlatform'
import { ToolError } from '../../../core/tools/ToolError'
import { UserFacingError } from '../../../shared/errors'
import { HTML_AUTHORING_DATA_ID, patchHtmlAuthoringRecords, readHtmlAuthoringRecords } from '../../../shared/html/htmlAuthoringRecords'
import { createHtmlSourceLocator } from '../../../shared/html/htmlSourceLocator'
import { encodePortableHtml } from '../../../shared/html/sourceEncoding'
import { extractHtmlResources } from './extractHtmlResources'
import type { ExtractHtmlResourcesResult } from './types'

type OfflineDocument = { filename: string; text: string; closure: ExtractHtmlResourcesResult }

export function portableHtmlWarnings(closure: ExtractHtmlResourcesResult): string[] {
  return closure.diagnostics.some(issue => ['unsupported-dynamic-url-sink', 'unsupported-framework-resource-input',
    'dynamic-html-preserved', 'unresolved-module-reference', 'unsupported-html-capability'].includes(issue.code))
    ? ['部分动态内容无法预先检查，请断网打开导出的文件确认。'] : []
}

/** The saved consumer matches images by both DOM identity and src. Move only a
 * proven source binding to the same placeholder as its rewritten img. */
function relocateAuthorImages(source: string, rewritten: string): string {
  if (!source.includes(HTML_AUTHORING_DATA_ID)) return rewritten
  const records = readHtmlAuthoringRecords(source)
  const before = createHtmlSourceLocator(source), after = createHtmlSourceLocator(rewritten)
  let changed = false
  for (const [key, record] of Object.entries(records)) {
    if (record.kind !== 'image' || !before.locateAuthorRecord(record, key)) continue
    const target = after.locateAuthorRecord(record, key, true)
    if (!target?.value.startsWith('cw-resource:')) continue
    record.binding.baseline = target.value
    changed = true
  }
  return changed ? patchHtmlAuthoringRecords(rewritten, records) : rewritten
}

/** Consume a sealed worker group or Main's already resolved document. Never read disk or network here. */
export async function preparePortableHtml(group: ComponentProjectFileInput | OfflineDocument,
  compilation: Pick<InMemoryComponentCompilation, 'compile'>): Promise<Uint8Array> {
  const offline = 'closure' in group
  const unavailable = (reason: string) => offline
    ? new UserFacingError('未能导出离线网页', '下列内容无法打包到单个 HTML 文件中。' + reason, '请补齐缺少的文件，或将外部资源和数据内嵌到网页中。')
    : new ToolError('workflow-product-contract', '未能把本地依赖打包为单文件 HTML，未写入交付文件，封存候选仍可读取。' + reason)
  if (group.text === undefined) throw unavailable('HTML 入口无法解码。')
  const closure = offline ? group.closure : extractHtmlResources({ html: group.text, siblingFiles: group.siblingFiles, portableData: true })
  const missing = closure.diagnostics.filter(issue => ['missing-relative-resource', 'missing-relative-directory',
    'unmanaged-relative-resource', 'unsupported-css-import', 'recursive-html-document', 'unresolved-project-resource',
    'css-import-cycle', 'conflicting-js-rewrite', 'script-rewrite'].includes(issue.code)
    || issue.code === 'unsupported-script-source' && issue.reference && !/^data:/i.test(issue.reference)
    || offline && (issue.level === 'error' || ['remote-script', 'unsupported-network-sink', 'resource-read'].includes(issue.code)
      || issue.code === 'unresolved-module-reference' && issue.reference && !/^data:/i.test(issue.reference)))
  const problems = new Set(missing.map(issue => issue.code === 'unsupported-network-sink'
    ? '脚本需要在运行时请求数据或加载外部程序' : issue.reference ?? issue.message))
  if (offline) for (const resource of closure.remoteReferences) problems.add(resource.url)
  if (problems.size) throw unavailable([...problems].join('、'))
  // Keep the authored bytes, encoding, script text and markup when nothing needs relocation.
  if (!closure.localReferences.length) return offline ? encodePortableHtml(group.text) : group.bytes
  const media = new Map(closure.resources.map(resource =>
    [resource.key, 'data:' + resource.mediaType + ';base64,' + Buffer.from(resource.bytes).toString('base64')]))
  const embed = (text: string) => text.replace(/cw-resource(:|%3A)([a-f0-9]{64})/gi, (raw, colon: string, key: string) => {
    const url = media.get(key)
    return url ? colon === ':' ? url : encodeURIComponent(url) : raw
  })
  const document: WebRuntimeData = { html: embed(relocateAuthorImages(group.text, closure.html)) }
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
  return encodePortableHtml(html)
}
