import type { CompiledComponentModule } from '../../core/components/compilation/types'
import { preparePublishedNativeComponent, type SandboxRuntimeSnapshots } from '../../player/components/runtime/SandboxComponentRuntime'
import { flowContentClientMatrix } from '../ui/flow/flowParagraphLayout'
import { createHtmlSourceLocator } from '../../shared/html/htmlSourceLocator'
import { createWebReadoutLocator } from '../../core/components/authoring/webReadout'
import { inlinePlot, type PlotHit } from '../../components/web/paintHit'
import { elementPaintOrigin } from '../../player/htmlPreview/elementPaintOrigin'
import { COMPONENT_AUTHOR_HIT } from './componentAuthorHit'

export type { RuntimeTargetSnapshot, ComponentBootstrapTransport } from '../../player/components/runtime/SandboxComponentRuntime'

// Inject the editor's paint reader only into authoring realms. A published
// reader has no inspector and does not need either of these source helpers.
function plotReader(markAt: typeof inlinePlot, origins: typeof elementPaintOrigin) {
  return (element: Element): PlotHit | undefined => {
    const mark = markAt(element)
    if (!mark) return
    const path = JSON.stringify(mark.path), style = JSON.stringify(mark.style)
    const plot: PlotHit = { mark: JSON.stringify({ path, style }), paints: [],
      rendered: mark.path.map(([tag, id, classes]) => tag + (id ? '#' + id : '')
        + (classes ? '.' + classes.trim().split(/\s+/).join('.') : '')).reverse().join(' > ') + ' ' + mark.style.join(' ') }
    try {
      for (const { selector, property, declaration } of origins(element, true)) {
        if (selector !== 'style') plot.paints.push({ selector, property, declaration, count: document.querySelectorAll(selector).length })
      }
    } catch { /* An unreadable rule must not prevent the original selection. */ }
    return plot
  }
}

const plotSource = '(' + plotReader.toString() + ')((' + inlinePlot.toString() + '),(' + elementPaintOrigin.toString() + '))'

/** Renderer composer only; the same scope/RPC/realm lifecycle also serves Published. */
export function prepareSandboxComponent(artifact: CompiledComponentModule, signal: AbortSignal, snapshots: SandboxRuntimeSnapshots) {
  let authorSource: string | undefined
  let authorLocator: ReturnType<typeof createHtmlSourceLocator> | undefined
  const locateTarget: NonNullable<NonNullable<SandboxRuntimeSnapshots['hostAdapter']>['locateTarget']> = (source, report, identity) => {
    if (source !== authorSource || !authorLocator) { authorSource = source; authorLocator = createHtmlSourceLocator(source) }
    return authorLocator.locateTarget(report, identity)
  }
  const desktop = window.desktopAPI
  const bootstrap = snapshots.bootstrap ?? (typeof desktop?.createComponentBootstrap === 'function'
    && typeof desktop?.releaseComponentBootstrap === 'function' ? {
      createComponentBootstrap: (input: Parameters<NonNullable<typeof desktop.createComponentBootstrap>>[0]) => desktop.createComponentBootstrap!(input),
      releaseComponentBootstrap: (input: Parameters<NonNullable<typeof desktop.releaseComponentBootstrap>>[0]) => desktop.releaseComponentBootstrap!(input),
    } : undefined)
  return preparePublishedNativeComponent(artifact, signal, { ...snapshots, bootstrap,
    hostAdapter: { clientMatrix: flowContentClientMatrix, locateTarget, locateReadout: createWebReadoutLocator(),
      authorHitEvent: COMPONENT_AUTHOR_HIT, plotSource: snapshots.htmlAuthoring ? plotSource : undefined, ...snapshots.hostAdapter } })
}
