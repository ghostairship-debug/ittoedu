import type { WebData } from '../../../components/web/data'
import { webModuleCompilationInput } from '../../../components/web/moduleGraph'
import { builtinWebRouteSource } from '../../../core/components/source/builtinSources'
import { webNetworkDiagnostics } from '../../../core/publish/componentPlatform/buildPublishedCourseV3'
import { htmlDocumentKind } from '../../../shared/html/documentKind'
import { standaloneProgramHtml } from '../../composition/programOriginal'
import type { PublishedCourseV3 } from '../../../shared/contracts/component-platform/published'
import type { CourseDeliverySnapshot } from '../../app/courseDeliverySnapshot'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import { exportSuggestedName } from '../../../shared/workbench/documentDelivery'
import { isLinkableProgram } from '../../../core/course/embeddedProgram'
import { buildComponentHtml, buildComponentPublished, buildComponentWebPackage, buildNativeWebPackage, nativeWebFonts, type ComponentCompilePort } from './buildHtml'
import { buildComponentPptx } from './pptx'
import { buildComponentDocx } from './document'
import { buildComponentPrintHtml, composeComponentPrintHtml } from './print'
import type { SingleHtmlExportMode } from '../course/coursePackagePreflight'
import { uniqueFlowDocxFilename } from '../docxFilename'
import type { PdfPrintImage } from '../course/pdfPrintHtml'
import { base64ToBytes } from '../../../shared/base64'
import { bytesToDataUrl } from '../base64'
import { resolveCourseProjectDeliveryFindingRoute } from '../../diagnostics/projectHealthNavigation'
import { componentDeliveryPages } from './deliveryPages'
import { identityTransform } from '../../../shared/contracts/component-platform/frame'
import { componentContainerBuiltinKey, componentDefinitionBuiltinKey, componentSurface, componentSurfaces, hasEmbeddedDocumentView,
  type ComponentInstance, type CourseProjectV10 } from '../../../shared/contracts/component-platform/project'
import { componentStaticRootOmissions } from './presentation'

import type { ComponentDeliveryFormat, ComponentDeliveryFinding, ComponentDeliveryReport, ComponentDeliveryArtifact, BuiltComponentDelivery } from '../../../shared/workbench/frozenDelivery'
export type { ComponentDeliveryFormat, ComponentDeliveryFinding, ComponentDeliveryReport, ComponentDeliveryArtifact, BuiltComponentDelivery } from '../../../shared/workbench/frozenDelivery'
export interface ComponentOutputCapture {
  captureInstance(surfaceId: string, instanceId: string): Promise<PdfPrintImage | undefined>
  captureSurface(surfaceId: string, spatialFrameId?: string): Promise<PdfPrintImage | undefined>
  /** Only the effective formal background; authored objects and global planes are absent. */
  captureBackground?(surfaceId: string, layer?: 'project' | 'surface'): Promise<PdfPrintImage | undefined>
  dispose(): void | Promise<void>
}
function captureBytes(image: PdfPrintImage) {
  const [header, data] = image.dataUrl.split(',')
  if (!header?.includes(';base64') || !data) throw new Error('实际捕获没有返回图片字节')
  return { bytes: base64ToBytes(data), mimeType: header.slice(5).split(';')[0]!, width: image.width, height: image.height }
}

/** Web is also the carrier for ordinary text cards and Office projections.
 * Only an authored program or an explicit program binding is a web export. */
function isProgram(project: CourseProjectV10, item: ComponentInstance) {
  if (item.authoring?.workbookProgram || item.authoring?.workbookSnapshot) return !hasEmbeddedDocumentView(item)
  if (!isLinkableProgram(project, item)) return false
  const key = item.implementationOverride?.kind === 'builtin' ? item.implementationOverride.key
    : componentDefinitionBuiltinKey(project.definitions[item.definitionId])
  return key === 'guoling.html-program' || !!(item.authoring?.programLink || item.authoring?.programOriginal)
}

function requiresCourse(item: ComponentInstance) {
  return !!(item.container || item.childIds?.length || item.attachments?.length || item.stateBindings && Object.keys(item.stateBindings).length)
}

/** A plain full-bleed slide can carry one self-contained document. Any
 * layout, authored state or additional page still belongs to the player. */
function documentRoot(project: CourseProjectV10, root: ComponentInstance) {
  const page = root.container
  if (!page) return root
  const impl = root.implementationOverride ?? project.definitions[root.definitionId]?.implementation
  if (page.kind !== 'slide' || !page.designSize || page.background || page.presentation
    || impl?.kind !== 'builtin' || impl.key !== componentContainerBuiltinKey('slide')
    || root.visible === false || root.playbackInitialVisibility === 'hidden' || root.frame || root.frameLink
    || root.childIds?.length !== 1 || root.attachments?.length || root.stateBindings || root.authoring
    || root.style && Object.keys(root.style).length) return
  const child = project.instances[root.childIds[0]!], frame = child?.frame
  const identity = identityTransform()
  if (!frame || child?.frameLink || frame.width !== page.designSize.width || frame.height !== page.designSize.height
    || !frame.transform.every((value, i) => value === identity[i])) return
  return child
}

function needsWebHost(source: string) {
  return /\b(?:courseProgressReady|courseNavigationReady|__runtime\.activity|__guolingRuntimeActivity)\b/.test(source)
}

async function nativeWebDelivery(snapshot: DocumentSnapshot, packaged: boolean, compile: ComponentCompilePort) {
  const model = snapshot.model
  if (model.kind !== 'course-v10') return
  const { project } = model, id = project.entry?.rootInstanceId
  if (!id || project.rootIds.length !== 1 || project.rootIds[0] !== id
    || project.global.overlay.length || project.global.underlay.length) return
  const { playback, logic } = project
  if (logic?.courseState.length || logic?.navigationGuards.length || logic?.network?.connectOrigins?.length
    || project.media || project.background || playback?.controls === 'canvas'
    || playback?.presenter.additionalBindings.length || playback?.presenter.strategy === 'authored-command') return
  const root = project.instances[id], item = root && documentRoot(project, root)
  if (!item || !isLinkableProgram(project, item) || requiresCourse(item)
    || item.visible === false || item.playbackInitialVisibility === 'hidden' || item.tableLink
    || item.authoring?.programCameras?.length || item.authoring?.programBookmarks?.length
    || item.style && Object.keys(item.style).length) return
  const implementation = item.implementationOverride ?? project.definitions[item.definitionId]?.implementation
  if (!implementation || implementation.kind === 'source' && !await builtinWebRouteSource(implementation.source)) return
  const data = item.data as WebData
  if (data.lessonPages || data.authoringRecords || htmlDocumentKind(data.html.replace(/^\uFEFF/, '')) !== 'document'
    || needsWebHost(data.html) || Object.values(data.modules ?? {}).some(needsWebHost)) return
  try {
    // A source directory may keep separate scripts or images that the
    // current runnable document has already incorporated.
    const projected = webModuleCompilationInput(data) || (item.authoring?.programOriginal?.files.length ?? 0) > 1
    const page = await standaloneProgramHtml(model, item.id, projected ? compile : undefined)
    const { html, fonts, diagnostics } = await nativeWebFonts(page.html, packaged)
    return { html, urls: page.urls, fonts, diagnostics: [
      ...diagnostics,
      ...webNetworkDiagnostics(data, ['instances', item.id, 'data']),
      ...page.notices.map(message => ({ code: 'program-source', message, instanceId: item.id })),
    ] }
  } catch {
    // A directory or a resource that cannot be inlined still has the normal
    // publisher, including its compilation and file diagnostics.
    return
  }
}

function programName(item: ComponentInstance) {
  const path = item.authoring?.programLink?.path ?? item.authoring?.programOriginal?.entry
  return item.name?.trim() || path?.split('/').at(-1) || '互动网页'
}

export function componentDeliveryPrograms(project: CourseProjectV10) {
  const programs: { id: string; name: string }[] = []
  const visit = (id: string, location: string) => {
    const item = project.instances[id]
    if (!item) return
    if (isProgram(project, item) && !requiresCourse(item)) programs.push({ id, name: location + ' · ' + programName(item) })
    for (const child of item.childIds ?? []) visit(child, location)
  }
  project.rootIds.forEach((id, index) => {
    const title = componentSurface(project, id)?.title.trim()
    visit(id, '第 ' + (index + 1) + ' 页' + (title ? ' · ' + title : ''))
  })
  for (const id of [...project.global.underlay, ...project.global.overlay]) visit(id, '全局图层')
  return programs
}

/** Publish the current program, its author edits and its referenced resources.
 * The placement and the rest of the project stay in the author's snapshot. */
function standaloneProgram(snapshot: DocumentSnapshot, id: string): DocumentSnapshot {
  const model = snapshot.model
  if (model.kind !== 'course-v10') throw new Error('请选择当前作品中的互动程序。')
  const project = model.project, program = project.instances[id]
  if (!program || !isProgram(project, program)) throw new Error('选定的网页程序已移除或改变，请重新选择。')
  if (requiresCourse(program))
    throw new Error('这个程序还使用画布中的子对象、行为或共享状态，请从整件作品导出网页。')
  const { frame, frameLink, flowPlacement, flowLayout, visibility, ...root } = program
  const title = project.title + ' · ' + programName(program).replace(/\.html?$/i, '')
  return { ...snapshot, model: { ...model, project: {
    schemaVersion: project.schemaVersion, id: project.id, revision: project.revision, title,
    definitions: project.definitions, assets: project.assets, theme: project.theme, designTokens: project.designTokens,
    instances: { [id]: { ...root, visible: true, playbackInitialVisibility: 'inherit' } },
    entry: { rootInstanceId: id }, rootIds: [id], global: { underlay: [], overlay: [] },
  } } }
}

/** Every format consumes this one drained snapshot. No live store reads or reimport. */
export async function buildComponentDelivery(snapshot: CourseDeliverySnapshot, format: ComponentDeliveryFormat, options: {
  compile: ComponentCompilePort
  singleHtmlMode?: SingleHtmlExportMode
  signal?: AbortSignal
  onProgress?: () => void
  createCapture?: (payload: PublishedCourseV3) => Promise<ComponentOutputCapture>
}): Promise<BuiltComponentDelivery> {
  const { project } = snapshot, items: ComponentDeliveryFinding[] = [], artifacts: ComponentDeliveryArtifact[] = []
  const check = () => { options.signal?.throwIfAborted(); options.onProgress?.() }
  let programNames: Map<string, string> | undefined
  const note = (values: readonly { code: string; message: string; severity?: ComponentDeliveryFinding['severity']; surfaceId?: string; instanceId?: string; path?: readonly (string | number)[] }[]) => {
    items.push(...values.map(value => {
      const route = resolveCourseProjectDeliveryFindingRoute(project, value)
      let message = value.message
      if (value.code === 'network-dependency' && route.available && route.instanceId) {
        programNames ??= new Map(componentDeliveryPrograms(project).map(program => [program.id, program.name]))
        const name = programNames.get(route.instanceId)
        if (name) message = name + '　' + message
      }
      return { ...value, message, ...(route.available && route.surfaceId ? { surfaceId: route.surfaceId } : {}),
        ...(route.available && route.instanceId ? { instanceId: route.instanceId } : {}), severity: value.severity ?? 'warning' }
    }))
  }
  check()
  const choices = snapshot.deliveryOptions ?? {}
  if (choices.programId && format !== 'single-html' && format !== 'web-package') throw new Error('单独交付互动程序请选择网页格式。')
  const webSnapshot = choices.programId ? standaloneProgram(snapshot.snapshot, choices.programId) : snapshot.snapshot
  const surfaces = componentSurfaces(project)
  const selectedPages = componentDeliveryPages(surfaces, format === 'single-html' || format === 'web-package' ? undefined : choices.pageIds)
  const native = !choices.programId && (format === 'web-package'
    || format === 'single-html' && options.singleHtmlMode !== 'online-lightweight')
    ? await nativeWebDelivery(webSnapshot, format === 'web-package', input => options.compile(input, options.signal, options.onProgress)) : undefined
  if (format === 'single-html') {
    const result = native ?? await buildComponentHtml(webSnapshot, options.compile, options.singleHtmlMode, options.signal, options.onProgress)
    note(result.diagnostics)
    artifacts.push({ suggestedName: choices.programId ? exportSuggestedName(webSnapshot, 'html-offline') : `${project.title}.html`, extension: 'html', html: result.html })
  } else if (format === 'web-package') {
    const result = native ? { diagnostics: native.diagnostics, bytes: buildNativeWebPackage(native.html, native.urls, native.fonts) }
      : await buildComponentWebPackage(webSnapshot, options.compile, options.signal, options.onProgress)
    note(result.diagnostics)
    artifacts.push({ suggestedName: choices.programId ? exportSuggestedName(webSnapshot, format) : `${project.title}-网页包.zip`, extension: 'zip', bytes: result.bytes })
  } else {
    if (!surfaces.length && project.entry) throw new Error(`当前作品为自主管理程序入口，没有可映射的 ${format.toUpperCase()} 页面；请使用可运行 HTML/Web 包，工程内容与资源已保留。`)
    // PPTX reports these same omissions in its direct builder, then feeds them
    // through note below. Explicit page selections already declare their scope.
    if (!choices.pageIds && format !== 'pptx') note(componentStaticRootOmissions(project))
    let capture: ComponentOutputCapture | undefined
    // Prepare a fresh Player only when a format consumer actually requests a captured region.
    const getCapture = async () => {
      if (!capture && options.createCapture) {
        check()
        const published = await buildComponentPublished(snapshot.snapshot, options.compile, undefined, undefined, options.signal, options.onProgress)
        note(published.diagnostics)
        check()
        capture = await options.createCapture(published.payload)
        check()
      }
      return capture
    }
    const resolveAsset = (id: string) => {
      const bytes = snapshot.assetFiles[id], asset = project.assets[id]
      return bytes && asset ? { bytes, mimeType: asset.mimeType ?? 'application/octet-stream', filename: asset.path } : undefined
    }
    const captureInstance = options.createCapture ? async ({ surfaceId, instanceId }: { surfaceId: string; instanceId: string }) => {
      check(); const result = await (await getCapture())?.captureInstance(surfaceId, instanceId); check()
      return result ? captureBytes(result) : undefined
    } : undefined
    try {
      if (format === 'pptx') {
        const result = await buildComponentPptx(project, {
          ...choices,
          resolveAsset: id => {
            const value = resolveAsset(id)
            if (!value) return undefined
            return bytesToDataUrl(value.bytes, value.mimeType)
          },
          captureInstance: options.createCapture ? async ({ surface, instance }) => {
            check(); const image = await (await getCapture())?.captureInstance(surface.id, instance.id); check(); return image?.dataUrl
          } : undefined,
          captureSurface: options.createCapture ? async ({ surface, page }) => {
            check(); const image = await (await getCapture())?.captureSurface(surface.id, page.spatialFrameId); check(); return image?.dataUrl
          } : undefined,
          captureBackground: options.createCapture ? async ({ surface, layer }) => {
            check(); const image = await (await getCapture())?.captureBackground?.(surface.id, layer); check(); return image?.dataUrl
          } : undefined,
          onDiagnostic: () => check(),
        })
        check()
        note(result.diagnostics)
        if (!result.bytes.length) throw new Error('当前课程没有可生成的 PPTX 页面；内容与资源已保留')
        artifacts.push({ suggestedName: `${project.title}.pptx`, extension: 'pptx', bytes: result.bytes })
      } else if (format === 'docx') {
        const flows = selectedPages.map(page => componentSurface(project, page.surfaceId)!).filter(surface => surface.kind === 'flow'), names = new Set<string>()
        if (!flows.length) throw new Error('当前课程没有流式讲义，无法导出 DOCX')
        for (const surface of flows) {
          check()
          const result = await buildComponentDocx(project, { surfaceId: surface.id, resolveAsset, captureInstance, pageSize: choices.pageSize, orientation: choices.orientation })
          note(result.diagnostics)
          for (const message of result.warnings) items.push({ severity: 'warning', code: 'document-output', message })
          const suggestedName = uniqueFlowDocxFilename(surface.title, names); names.add(suggestedName)
          artifacts.push({ suggestedName, extension: 'docx', bytes: result.bytes })
        }
      } else {
        const fragments: string[] = []
        if (!surfaces.length) throw new Error('当前课程没有可打印的页面')
        const printPages = choices.pageIds ? selectedPages : surfaces.map(surface => ({ id: surface.id, surfaceId: surface.id, title: surface.title, spatialFrameId: undefined }))
        for (const page of printPages) {
          const surface = componentSurface(project, page.surfaceId)!
          check()
          const result = await buildComponentPrintHtml(project, {
            surfaceId: surface.id, resolveAsset, captureInstance, pageSize: choices.pageSize, orientation: choices.orientation, pageId: page.id,
            captureSurface: options.createCapture ? async ({ surfaceId }) => {
              const frames = componentSurface(project, surfaceId)?.spatial?.frames
              const ids = choices.pageIds ? [page.spatialFrameId] : frames?.length ? frames.map(frame => frame.id) : [undefined]
              const images: PdfPrintImage[] = []
              for (const id of ids) { check(); const image = await (await getCapture())?.captureSurface(surfaceId, id); check(); if (image) images.push(image) }
              return images
            } : undefined,
          })
          note(result.diagnostics)
          fragments.push(result.html)
        }
        artifacts.push({ suggestedName: `${project.title}.pdf`, extension: 'pdf', html: composeComponentPrintHtml(project.title, fragments) })
      }
    } finally { await capture?.dispose() }
  }
  check()
  const summary = { error: 0, warning: 0, info: 0, total: items.length, canExport: artifacts.length > 0 }
  for (const item of items) summary[item.severity]++
  return { artifacts, report: { reportVersion: 1, schemaVersion: 11, projectId: project.id, target: format,
    generatedAt: new Date().toISOString(), items, summary } }
}
