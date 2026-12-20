import { authoredDocumentBootstrap, authoredDocumentProgramsSource } from './authoredDocumentBootstrap'
import { webModuleCompilationInput, type WebRuntimeData } from './moduleGraph'
import type { ComponentCompilationInput, ComponentCompilationResult } from '../../core/components/compilation/types'

export type CompileWebProgram = (input: ComponentCompilationInput) => Promise<ComponentCompilationResult>

/** Both plain HTML and the active GLX projection use the document's own
 * module entry order after applying edits and resolving local resources. */
export async function portablePrograms(instanceId: string, html: string, modules: Record<string, string> | undefined,
  compile: CompileWebProgram, unavailable: (reason: string) => Error = reason => new Error(reason)) {
  const document: WebRuntimeData = { html: html.replace(/^\uFEFF/, '') }
  if (modules) {
    document.modules = modules
    const prepared = webModuleCompilationInput(document)
    if (!prepared) throw unavailable('未找到本地 ES 模块的执行入口。')
    const result = await compile(prepared.input)
    if (result.status !== 'ready') throw unavailable(result.diagnostics.map(item => item.message).join('；'))
    if (!result.artifact.modules) throw unavailable('缺少本地 ES 模块编译结果。')
    document.moduleGraph = { modules: result.artifact.modules, entries: prepared.entries }
  }
  return document.moduleGraph || /data-cw-(?:defer|async)|data-guoling-classic-source/i.test(document.html)
    ? authoredDocumentBootstrap(document, { instanceId, nonce: 'standalone', resources: {},
      programsOnly: true, bridge: authoredDocumentProgramsSource })
    : document.html
}
