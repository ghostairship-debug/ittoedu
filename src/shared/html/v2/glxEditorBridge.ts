import { inspectProgramRoutes } from '../programRoutes'

/** Only the editor sandbox receives this bridge. The page setter comes from
 * the parsed author program, never from a message or a saved annotation. */
export function glxEditorBridgeScript(html = '') {
  const routes = html && inspectProgramRoutes(html)
  const navigate = routes && routes.previewFunction ? `
      if (m?.type === 'glx.edit.page' && Number.isInteger(m.index) && m.index >= 0 && m.index < ${routes.pages.length}) {
        const show = window[${JSON.stringify(routes.previewFunction)}];
        if (typeof show === 'function') show(m.index);
        return;
      }` : ''
  return String.raw`(() => {
    addEventListener('message', event => {
      const m = event.data;
      if (event.source !== parent || !document.body) return;
      ${navigate}
      if (m?.type !== 'glx.edit.activate') return;
      const x = m.x * innerWidth, y = m.y * innerHeight;
      let el = document.elementFromPoint(x, y);
      if (!el || !document.body.contains(el)) return;
      const math = el.closest('.katex,math')?.closest('.katex') || el.closest('math');
      if (math) el = math.parentElement;
      let text, origin;
      if (!math) {
        const caret = document.caretPositionFromPoint?.(x, y)?.offsetNode || document.caretRangeFromPoint?.(x, y)?.startContainer;
        if (caret?.nodeType === 3 && el.contains(caret) && caret.data.trim()) {
          el = caret.parentElement;
          text = caret.data;
          origin = caret.nextSibling?.nodeType === 8 && caret.nextSibling.data.startsWith('cw-text:') ? caret.nextSibling.data.slice(8) : undefined;
        } else {
          const runs = Array.from(el.childNodes).filter(n => n.nodeType === 3 && n.data.trim());
          if (runs.length === 1) {
            text = runs[0].data;
            const marker = runs[0].nextSibling;
            if (marker?.nodeType === 8 && marker.data.startsWith('cw-text:')) origin = marker.data.slice(8);
          }
        }
      }
      const path = node => {
        const out = [];
        for (; node; node = node.parentElement) out.unshift({
          name: node.localName, index: node.parentElement ? Array.prototype.indexOf.call(node.parentElement.children, node) : 0,
          id: node.id || '', className: node.getAttribute('class') || ''
        });
        return out;
      };
      const box = el.closest('a,button,[role=button]') || el;
      const rect = box.getBoundingClientRect(), style = getComputedStyle(box);
      let matrix = new DOMMatrix();
      for (let p = box.parentElement; p; p = p.parentElement) {
        const s = getComputedStyle(p);
        if (s.transform !== 'none') matrix = new DOMMatrix(s.transform).multiply(matrix);
        if (s.scale && s.scale !== 'none') {
          const [sx, sy] = s.scale.split(' ').map(Number);
          matrix = new DOMMatrix().scale(sx, sy ?? sx).multiply(matrix);
        }
        if (s.rotate && s.rotate !== 'none') matrix = new DOMMatrix().rotate(parseFloat(s.rotate)).multiply(matrix);
      }
      const inv = matrix.inverse();
      const section = el.closest('section');
      const siblings = section && Array.from(section.parentElement.children).filter(n => n.localName === 'section');
      parent.postMessage({ type: 'glx.edit.hit', request: m.request, path: path(el), box: path(box), text, origin,
        latex: math?.querySelector('annotation[encoding="application/x-tex"]')?.textContent,
        pageIndex: section ? siblings.indexOf(section) : undefined,
        display: style.display, translate: style.translate, inverse: [inv.a, inv.b, inv.c, inv.d],
        rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height }
      }, '*');
    });
  })();`
}
