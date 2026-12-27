import { nativeFrameSource } from '../../../shared/html/nativeFrameSource'
import { markTextOrigins } from '../../../shared/html/htmlTextOrigin'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { innerPageControls, programPageControl } from '../../../shared/html/preview/htmlInnerPages'
import { htmlPageContext } from '../../../shared/html/preview/htmlPageContext'
import { revealSlides } from '../../../shared/html/v2/glxRevealSlides'
import { htmlPanelNavigation, htmlTabNavigation, panelTurns } from '../../../shared/html/v2/htmlPanelNavigation'
import { previewPageRoutes } from '../../../shared/html/v2/previewPageRoutes'

/** The native frame is opaque to the renderer. Only the preview transport
 * receives the temporary link alongside the actual program's setter. */
export function previewPageProjection(source: string) {
  const native = nativeFrameSource(source)
  // A verified single-document export has no outer author fields. Its
  // embedded player is not a text writer and the child owns all bindings.
  let html = native?.html ?? markTextOrigins(source)
  const { cursor, program, menu } = previewPageRoutes(html, next => { html = next })
  const plan = JSON.stringify({program,menu}).replaceAll('<', '\\u003c')
  if (!native) return { html, native: false, setup: program || menu.length
    ? '<script>window[Symbol.for("guoling.preview.pages")]={...' + plan + ',readCursor:' + cursor + '}</script>' : '' }
  const setup = `((readCursor) => {
    const __name = fn => fn, { program, menu } = ${plan};
    const turns = (${panelTurns.toString()})(document);
    const panels = (${htmlPanelNavigation.toString()})(document, turns, menu, node => {
      const key = Symbol.for('guoling.preview.turn');
      window[key] = node;
      try { node.click() } finally { delete window[key] }
    }, (${htmlTabNavigation.toString()})(document,turns));
    const control = (${programPageControl.toString()})(program, panels, readCursor);
    const pages = (${innerPageControls.toString()})(program, panels, control, (${revealSlides.toString()}));
    addEventListener('message', event => {
      const m = event.data;
      if (event.source !== parent || m?.type !== 'html-preview.native-pages') return;
      if (m.restore) return pages.restore();
      const receipt = event.ports[0];
      if (!receipt) return;
      try {
        const result = m.target ? pages.locate(m.target) : pages.read();
        if (m.context && !m.target) receipt.postMessage({ items: m.editMode ? result : [], page: (${htmlPageContext.toString()})(document, result) });
        else Promise.resolve(result).then(v => receipt.postMessage(v), () => receipt.postMessage(false));
      } catch { receipt.postMessage(false) }
    });
  })(${cursor})`.replace(/<\/script/gi, '<\\/script')
  const tokens = scanHtmlSource(html).tokens
  const at = (tokens.find(t => t.kind === 'start-tag' && t.name === 'head') ??
    tokens.find(t => t.kind === 'start-tag' && t.name === 'html'))?.span.end
  if (!at) return { html: source, native: true, setup: '' }
  html = html.slice(0, at) + '<script>' + setup + '</script>' + html.slice(at)
  return { html: native.replace(html), native: true, setup: '<script>window[Symbol.for("guoling.preview.pages")]={native:true}</script>' }
}
