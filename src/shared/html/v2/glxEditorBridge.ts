import { inspectProgramRoutes } from '../programRoutes'
import { installGlxFrameControl } from './glxFrameControl'
import { installGlxBehaviorPreview } from './glxBehaviorPreview'
import { observeGlxResize } from './glxResizeObservation'
import { observeGlxPassage } from './glxPassageObservation'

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
  // The source launcher may leave esbuild's keepNames helper in serialized functions.
  // The sandbox has no access to the bundler's outer closure.
  return String.raw`(() => {
    const __name = fn => fn;
    const observeResize = ${observeGlxResize.toString()};
    const observePassage = ${observeGlxPassage.toString()};
    const editable = (${installGlxFrameControl.toString()})(${html.includes('--glx-before-reveal')});
    (${installGlxBehaviorPreview.toString()})(editable);
    let previous;
    addEventListener('message', event => {
      const m = event.data;
      if (event.source !== parent || !document.body) return;
      ${navigate}
      if (m?.type === 'glx.edit.scroll') {
        let moved = false;
        if (editable() && [m.x,m.y,m.deltaX,m.deltaY].every(Number.isFinite)) {
          for (let node = document.elementFromPoint(m.x * innerWidth, m.y * innerHeight); node; node = node.parentElement) {
            const style = getComputedStyle(node), page = node === document.scrollingElement;
            const scrollable = v => page ? v !== 'hidden' && v !== 'clip' : /^(auto|scroll|overlay)$/.test(v);
            const dx = m.deltaX && scrollable(style.overflowX) && node.scrollWidth > node.clientWidth;
            const dy = m.deltaY && scrollable(style.overflowY) && node.scrollHeight > node.clientHeight;
            if (!dx && !dy) continue;
            const unit = size => m.deltaMode === 2 ? size : m.deltaMode === 1 ? parseFloat(style.lineHeight) || 16 : 1;
            const left = node.scrollLeft, top = node.scrollTop;
            node.scrollBy({ left: dx ? m.deltaX * unit(node.clientWidth) : 0,
              top: dy ? m.deltaY * unit(node.clientHeight) : 0, behavior: 'instant' });
            if (node.scrollLeft !== left || node.scrollTop !== top) { moved = true; break; }
          }
        }
        parent.postMessage({ type: 'glx.edit.scrolled', request: m.request, moved }, '*');
        return;
      }
      if (m?.type !== 'glx.edit.activate') return;
      const miss = () => parent.postMessage({ type: 'glx.edit.miss', request: m.request }, '*');
      if (!editable()) return miss();
      let x = m.x * innerWidth, y = m.y * innerHeight;
      const layers = [];
      if (m.address) {
        let item = document;
        for (const step of m.address) {
          item = item.children[step.index];
          if (!item || item.localName !== step.name || item.id !== step.id) return miss();
        }
        if (!document.body.contains(item)) return miss();
        if (m.reveal) item.scrollIntoView({block:'nearest',behavior:'instant'});
        const rect = item.getBoundingClientRect();
        x = rect.x + rect.width / 2;
        y = rect.y + rect.height / 2;
        layers.push(item);
      } else for (const item of document.elementsFromPoint(x, y)) {
        if (document.body.contains(item) && !layers.some(n => item.contains(n) || n.contains(item))) layers.push(item);
      }
      const top = layers[0];
      if (!top) return miss();
      let coverage = layers.length > 1 ? 'overlap' : undefined;
      for (let node = top; node; node = node.parentElement) {
        if (getComputedStyle(node).opacity === '0') { coverage = 'transparent'; break; }
      }
      let decoration = false;
      if (layers.length > 1 && !top.childNodes.length && /^(div|span)$/.test(top.localName)) {
        const css = getComputedStyle(top);
        if (css.backgroundColor === 'rgba(0, 0, 0, 0)' && css.backgroundImage === 'none') coverage = 'transparent';
        decoration = coverage === 'transparent' && Array.from(top.attributes).every(a => /^(class|style)$/.test(a.name))
          && !top.closest('a,button,[role],[tabindex]') && css.cursor !== 'pointer' && css.boxShadow === 'none'
          && css.backgroundImage === 'none' && css.backgroundColor === 'rgba(0, 0, 0, 0)'
          && [css.borderLeftWidth, css.borderTopWidth, css.borderBottomWidth, css.borderRightWidth].every(w => w === '0px')
          && ['::before','::after'].every(p => getComputedStyle(top, p).content === 'none');
      }
      const candidate = m.verify !== undefined ? previous?.candidate : m.candidate ?? (decoration ? 1 : 0);
      let el = layers[candidate];
      if (!el) return miss();
      const candidates = layers.length > 1 ? layers.map((node, index) => ({ index, name: node.localName,
        label: (node.getAttribute('aria-label') || node.getAttribute('alt') || node.textContent.trim() || node.id || node.localName)
          .replace(/\s+/g, ' ').slice(0, 32) })) : undefined;
      const math = el.closest('.katex,math')?.closest('.katex') || el.closest('math');
      if (math) el = math.parentElement;
      let text, origin, run, inline;
      if (!math) {
        const pos = !m.address && document.caretPositionFromPoint?.(x, y);
        const range = !m.address && !pos && document.caretRangeFromPoint?.(x, y);
        const caret = pos?.offsetNode || range?.startContainer;
        if (caret?.nodeType === 3 && el.contains(caret) && caret.data.trim()) {
          el = caret.parentElement;
          run = caret;
          text = caret.data;
          origin = caret.nextSibling?.nodeType === 8 && caret.nextSibling.data.startsWith('cw-text:') ? caret.nextSibling.data.slice(8) : undefined;
        } else {
          const runs = Array.from(el.childNodes).filter(n => n.nodeType === 3 && n.data.trim());
          if (runs.length === 1) {
            run = runs[0];
            text = runs[0].data;
            const marker = runs[0].nextSibling;
            if (marker?.nodeType === 8 && marker.data.startsWith('cw-text:')) origin = marker.data.slice(8);
          }
        }
        if (run) {
          const line = document.createRange();
          line.selectNodeContents(run);
          const rect = line.getBoundingClientRect(), css = getComputedStyle(el);
          let background = 'transparent';
          for (let node = el; node; node = node.parentElement) {
            const color = getComputedStyle(node).backgroundColor;
            if (color !== 'rgba(0, 0, 0, 0)' && color !== 'transparent') { background = color; break; }
          }
          inline = { x: rect.x, y: rect.y, width: rect.width, height: rect.height,
            offset: caret === run ? (pos?.offset ?? range?.startOffset ?? 0) : 0,
            font: css.fontStyle + ' ' + css.fontWeight + ' ' + css.fontSize + ' ' + css.fontFamily,
            color: css.color, background, lineHeight: parseFloat(css.lineHeight) || parseFloat(css.fontSize) * 1.2,
            letterSpacing: css.letterSpacing, underline: css.textDecorationLine.includes('underline') };
        }
      }
      if (m.verify !== undefined) {
        if (!run || previous?.request !== m.verify || run !== previous.run || text !== previous.text) return miss();
      } else if (!m.hover) previous = { request: m.request, run, text, candidate };
      const path = node => {
        const out = [];
        for (; node; node = node.parentElement) out.unshift({
          name: node.localName, index: node.parentElement ? Array.prototype.indexOf.call(node.parentElement.children, node) : 0,
          id: node.id || '', className: node.getAttribute('class') || ''
        });
        return out;
      };
      // A rendered index can change after sorting. Observe the key on the
      // actual row and leave the source/field lookup to the editor.
      const row = el.closest('[data-id],[data-key],[data-code],[data-slug],[data-uuid]');
      const host = row?.parentElement;
      let list;
      if (host?.id && document.getElementById(host.id) === host) {
        const names = ['id','key','code','slug','uuid'].filter(name => row.hasAttribute('data-' + name));
        const attribute = names[0], key = row.getAttribute('data-' + attribute);
        if (names.length === 1 && key && Array.from(host.children).filter(child => child.getAttribute('data-' + attribute) === key).length === 1) {
          const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
          let index = 0, textIndex;
          while (walker.nextNode()) {
            if (!walker.currentNode.data.trim()) continue;
            if (walker.currentNode === run) { textIndex = index; break }
            index++;
          }
          list = { host: host.id, tag: row.localName, attribute, key, textIndex };
        }
      }
      const image = el.localName === 'img' && el.getAttribute('data-guoling-source-image');
      const imageIndex = image && /^\d+$/.test(image) &&
        document.querySelectorAll('img[data-guoling-source-image="' + image + '"]').length === 1 ? Number(image) : undefined;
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
      let motion;
      if (!m.hover) {
        const actual = el === box ? style : getComputedStyle(el);
        const media = new Set();
        function activeMedia(rules) {
          for (const rule of rules) if (rule.media && window.matchMedia?.(rule.media.mediaText)?.matches) {
            media.add(rule.media.mediaText);
            if (rule.cssRules) activeMedia(rule.cssRules);
          }
        }
        for (const sheet of document.styleSheets) {
          if (sheet.disabled || sheet.href) continue;
          if (sheet.media?.length && !window.matchMedia?.(sheet.media.mediaText)?.matches) continue;
          if (sheet.media?.length) media.add(sheet.media.mediaText);
          activeMedia(sheet.cssRules);
        }
        motion = { animationName: actual.animationName, transitionProperty: actual.transitionProperty, media: Array.from(media) };
      }
      parent.postMessage({ type: 'glx.edit.hit', request: m.request, path: path(el), box: path(box), text, origin, list, imageIndex,
        motion, passage: !m.hover && !origin && !list && !coverage ? observePassage(el, run, inline?.offset, layers[candidate]) : undefined,
        inline, coverage, candidates, candidate, modal: !!el.closest('dialog[open],[role=dialog],[aria-modal=true]'),
        resize: observeResize(box, style, rect, matrix),
        latex: math?.querySelector('annotation[encoding="application/x-tex"]')?.textContent,
        pageIndex: section ? siblings.indexOf(section) : undefined,
        display: style.display, translate: style.translate, inverse: [inv.a, inv.b, inv.c, inv.d],
        rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height }
      }, '*');
    });
  })();`
}
