import { previewPageRoutes } from './previewPageRoutes'
import { programPageControl } from '../preview/htmlInnerPages'
import { liveTarget, liveReactRecord } from '../liveTarget'
import { scopeLiveStyles } from '../liveStyleScope'
import { componentPaintStack } from '../preview/paintHit'
import { imageFrame } from '../preview/imageFrame'
import { observeRegionFormState } from '../preview/regionFormState'
import { mapSrcsetUrls } from '../responsiveImage'
import { createHtmlProjection } from '../htmlFrameAuthoring'
import { syncReadAloud } from '../syncReadAloud'
import { installGlxFrameControl } from './glxFrameControl'
import { installGlxBehaviorPreview } from './glxBehaviorPreview'
import { trialViewportScript } from './glxTrialViewport'
import { observeGlxResize } from './glxResizeObservation'
import { observeDragBasis } from '../preview/dragBasis'
import { observeGlxPassage } from './glxPassageObservation'
import { canvasRowObserver } from './glxCanvasRows'
import { revealSlides } from './glxRevealSlides'
import { htmlPanelNavigation, htmlTabNavigation, panelTurns } from './htmlPanelNavigation'
import { watchGlxLocators } from './glxLocators'
import { glxGeometryPreview } from './glxGeometryPreview'
import { glxViewThumbnail } from './glxViewThumbnail'

/** Only the editor sandbox receives this bridge. The page setter comes from
 * the parsed author program, never from a message or a saved annotation. */
export function glxEditorBridgeScript(html = '', canvasRows = false, localScript?:(src:string)=>string|undefined,
  inline?:(content:string)=>void, prepared?:ReturnType<typeof previewPageRoutes>) {
  const { menu, program, cursor } = prepared ?? previewPageRoutes(html, inline)
  // The source launcher may leave esbuild's keepNames helper in serialized functions.
  // The sandbox has no access to the bundler's outer closure.
  return String.raw`((readCursor) => {
    const __name = fn => fn;
    const faults = new Set();
    function noteFault(message) {
      if (typeof message !== 'string' || !message || faults.size >= 12) return;
      const text = message.slice(0, 280);
      if (faults.has(text)) return;
      faults.add(text);
      parent.postMessage({ type: 'glx.edit.previewIssue', message: text }, '*');
    }
    addEventListener('error', event => {
      if (event.message) noteFault(event.message);
      else if (event.target?.matches?.('img,script[src],video,audio,link[rel=stylesheet]'))
        noteFault(event.target.localName + ' 资源加载失败');
    }, true);
    addEventListener('unhandledrejection', event =>
      noteFault(typeof event.reason === 'string' ? event.reason : event.reason?.message || '异步操作失败'));
    const canvasRows = ${canvasRows ? '(globalThis.__glxCanvas = (' + canvasRowObserver.toString() + ')())' : 'undefined'};
    const componentPaintStack = ${componentPaintStack.toString()};
    const artworkAt = ${imageFrame.toString()};
    const readRecord = ${liveReactRecord.toString()};
    const liveTarget = (el, node) => (${liveTarget.toString()})(el, node, readRecord);
    const turns = (${panelTurns.toString()})(document);
    const panelNavigation = (${htmlPanelNavigation.toString()})(document, turns, ${JSON.stringify(menu).replaceAll('<','\\u003c')},
      undefined, (${htmlTabNavigation.toString()})(document, turns));
    const pageControl = (${programPageControl.toString()})(${JSON.stringify(program)?.replaceAll('<','\\u003c')}, panelNavigation, readCursor);
    const watchLocators = ${watchGlxLocators.toString()};
    let locators;
    const mapSrcsetUrls = ${mapSrcsetUrls.toString()};
    function rendition(img) {
      const picture = img.closest('picture');
      const variants = picture ? Array.from(picture.children).slice(0, Array.from(picture.children).indexOf(img))
        .filter(el => el.localName === 'source' && el.getAttribute('srcset')) : [];
      if (!variants.length && !img.srcset) return;
      const matches = [];
      function current(url) {
        try { return !!url && new URL(url, document.baseURI).href === img.currentSrc; }
        catch { return false; }
      }
      for (const [index, node] of [...variants, img].entries()) {
        const media = node.getAttribute('media') || '';
        if (media && !matchMedia(media).matches) continue;
        let ordinal = 0;
        const hits = [];
        const descriptors = mapSrcsetUrls(node.getAttribute('srcset') || '', url => {
          if (current(url)) hits.push(ordinal);
          ordinal++;
          return '*';
        });
        for (const candidate of hits) matches.push({
          source: node === img ? -1 : index, media, descriptors, candidate
        });
      }
      if (current(img.getAttribute('src'))) matches.push({source:-1, candidate:-1, media:'', descriptors:''});
      return matches.length === 1 ? matches[0] : null;
    }
    const observeResize = ${observeGlxResize.toString()};
    const observeBasis = ${observeDragBasis.toString()};
    const observePassage = ${observeGlxPassage.toString()};
    const geometry = (${glxGeometryPreview.toString()})();
    // Restore the page before frame control evaluates a patch or resumes trial.
    addEventListener('message', event => {
      if (event.source !== parent) return;
      const m = event.data;
      if (geometry.active && (m?.type === 'glx.edit.control' || m?.type === 'glx.edit.patch' || m?.type === 'glx.edit.page' ||
          m?.type === 'glx.edit.region' || (m?.type === 'glx.edit.activate' && !m.hover))) {
        geometry.clear();
        locators?.pause(false);
      }
    });
    const editable = (${installGlxFrameControl.toString()})(${html.includes('--glx-before-reveal')}, doc => (${createHtmlProjection.toString()})(doc, readRecord, (${syncReadAloud.toString()})),
      sheet => (${scopeLiveStyles.toString()})(sheet, readRecord));
    ${trialViewportScript(html,localScript)}
    (${installGlxBehaviorPreview.toString()})(editable);
    let previous;
    const trialEscapes = new WeakSet();
    addEventListener('keydown', event => {
      // Remember who owned Escape before page handlers can close a dialog or
      // move focus. A consumed key must never close the trial as well.
      if (event.key === 'Escape' && event.isTrusted && !event.repeat && !event.isComposing && !editable()
        && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey
        && !document.fullscreenElement && !document.pointerLockElement
        && !event.composedPath().some(el => el instanceof Element &&
          (el.isContentEditable || el.matches('input,textarea,select,[role=textbox],[role=combobox]')))
        && !document.querySelector('dialog[open],:popover-open')
        && !Array.from(document.querySelectorAll('[role=dialog],[role=alertdialog],[aria-modal=true]')).some(el => el.getClientRects().length))
        trialEscapes.add(event);
      if (event.isTrusted && !event.repeat && !event.isComposing && (event.ctrlKey || event.metaKey)
        && event.shiftKey && !event.altKey && event.code === 'KeyX') {
        event.preventDefault();
        event.stopPropagation();
        parent.postMessage({ type: 'glx.edit.regionShortcut' }, '*');
      }
    }, true);
    addEventListener('keydown', event => {
      if (!trialEscapes.has(event) || event.cancelBubble) return;
      // The author can register window handlers after this bridge.
      setTimeout(() => {
        if (!event.defaultPrevented && !editable() && document.activeElement === event.target)
          parent.postMessage({ type: 'glx.trial.escape' }, '*');
      }, 0);
    });
    // A brush is drawn on a photograph. Never sample a later screen as if it
    // were the one in the photograph. Observe only while the picker is open.
    let photo;
    function region(m) {
      const reply = hits => parent.postMessage({ type: 'glx.edit.region.result', request: m.request, hits }, '*');
      if (m.action === 'start') {
        photo?.release();
        if (!editable()) return reply();
        const events = ['scroll','input','change','resize','pagehide','load'];
        const watcher = new MutationObserver(release);
        function release() {
          watcher.disconnect();
          for (const type of events) removeEventListener(type, release, true);
          if (photo?.release === release) photo = undefined;
        }
        watcher.observe(document.documentElement, { subtree: true, attributes: true, characterData: true, childList: true });
        for (const type of events) addEventListener(type, release, true);
        photo = { token: m.token, release, current: (${observeRegionFormState.toString()})(document) };
        return reply([]);
      }
      if (!photo || photo.token !== m.token) return reply();
      if (m.action === 'release') return photo.release();
      if (!editable() || !Array.isArray(m.points)) return reply();
      if (!photo.current()) { photo.release(); return reply(); }
      const hits = [];
      for (const point of m.points) {
        activate({ x: point.x, y: point.y, request: m.request, hover: true, region: true }, hit => hits.push(hit));
      }
      reply(hits);
    }
    let restoreDisclosure;
    function locatePage(m) {
      if (!Number.isInteger(m.index) || m.index < 0) return false;
      restoreDisclosure?.();
      if (m.disclosure) {
        const { name, id, text } = m.disclosure;
        const node = document.querySelectorAll('details,dialog')[m.index];
        if (!node || node.id !== id || node.localName !== name || !text ||
          node.closest('[hidden],[inert],[aria-hidden=true]')) return false;
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        let match;
        while (walker.nextNode()) {
          const item = walker.currentNode;
          if (item.data.trim().slice(0,160) === text && !item.parentElement.closest('style,script')) {
            match = item.parentElement;
            break;
          }
        }
        if (!match || match.closest('[hidden],[inert],[aria-hidden=true]')) return false;
        const closed = [], previous = [];
        // A preview never clicks an opener, submits a form or saves the open attribute.
        for (let item = node; item; item = item.parentElement) {
          if (!item.matches('details:not([open]),dialog:not([open])')) continue;
          if (item.localName === 'details' && item.getAttribute('name')) {
            for (const other of document.querySelectorAll('details[open][name]'))
              if (other.getAttribute('name') === item.getAttribute('name')) previous.push(other);
          }
          item.setAttribute('open','');
          closed.push(item);
        }
        restoreDisclosure = () => {
          for (const item of closed) item.removeAttribute('open');
          for (const item of previous) item.setAttribute('open','');
          restoreDisclosure = undefined;
        };
        if (match.checkVisibility?.({ checkOpacity:true, checkVisibilityCSS:true }) === false) {
          restoreDisclosure();
          return false;
        }
        match.scrollIntoView({ behavior:'instant', block:'center', inline:'nearest' });
        return true;
      }
      if (m.panel) return panelNavigation.locate(m.index, m.panel);
      if (m.reveal && m.heading) {
        const slides = (${revealSlides.toString()})(document);
        const { id, title } = m.heading, deck = window.Reveal;
        const matches = id ? slides.filter(item => item.page.id === id) : [slides[m.index]];
        const target = matches[0];
        if (matches.length !== 1 || !target || !id && (target.page.id || target.title !== title) ||
          !deck?.isReady?.() || deck.getSlidesElement?.() !== target.page.closest('.slides')) return false;
        const { h, v } = deck.getIndices(target.page);
        if (!Number.isInteger(h) || (v !== undefined && !Number.isInteger(v)) || deck.getSlide(h, v) !== target.page) return false;
        if (deck.getCurrentSlide() !== target.page) deck.slide(h, v);
        return deck.getCurrentSlide() === target.page;
      }
      if (m.heading) {
        const { id, name, title, area } = m.heading;
        const selector = area ? 'section[aria-label],article[aria-label],[role=region][aria-label]' : 'h1,h2,h3,h4,h5,h6';
        const node = document.querySelectorAll(selector)[m.index];
        if (!node || node.localName !== name || node.id !== id ||
          (area ? node.getAttribute('aria-label') : node.textContent).trim().replace(/\s+/g,' ') !== title ||
          node.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false) return false;
        node.scrollIntoView({ behavior: 'instant', block: 'start', inline: 'nearest' });
        return true;
      }
      return pageControl.navigate(m.index);
    }
    addEventListener('message', event => {
      const m = event.data;
      if (event.source !== parent || !document.body) return;
      if (m?.type === 'glx.edit.control' && !editable()) restoreDisclosure?.();
      if (m?.type === 'glx.edit.control' && m.playing) panelNavigation.restore();
      if (photo && (m?.type === 'glx.edit.control' || m?.type === 'glx.edit.patch' || m?.type === 'glx.edit.page'))
        photo.release();
      if (m?.type === 'glx.edit.geometry') {
        if (editable()) geometry.paint(m.selector, m.style);
        locators?.pause(geometry.active);
        return;
      }
      if (m?.type === 'glx.edit.locators' || (m?.type === 'glx.edit.control' && !editable())) {
        locators?.stop();
        const port = event.ports[0];
        locators = port && editable() ? watchLocators(port, control, componentPaintStack) : undefined;
        locators?.pause(geometry.active);
        return;
      }
      ${prepared ? `if (m?.type === 'glx.edit.thumbnail') {
        const port = event.ports[0];
        if (!port) return;
        try { port.postMessage((${glxViewThumbnail.toString()})(m.index, m.labels)) }
        catch { port.postMessage(undefined) }
        return;
      }` : ''}
      if (m?.type === 'glx.edit.outline') {
        if (editable()) event.ports[0]?.postMessage(panelNavigation.read());
        return;
      }
      if (m?.type === 'glx.edit.page.current') {
        const receipt = event.ports[0];
        if (!receipt) return;
        try { receipt.postMessage(editable() ? pageControl.current() : undefined) }
        catch { receipt.postMessage(undefined) }
        return;
      }
      if (m?.type === 'glx.edit.page') {
        const receipt = event.ports[0];
        try {
          const accepted = (receipt ? editable() : m.panel?.kind !== 'menu') && locatePage(m);
          if (receipt) Promise.resolve(accepted).then(result => receipt.postMessage(result), () => receipt.postMessage(false));
        } catch (error) {
          if (!receipt) throw error;
          receipt.postMessage(false);
        }
        return;
      }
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
      if (m?.type === 'glx.edit.region') return region(m);
      if (m?.type === 'glx.edit.box') return enclosed(m);
      if (m?.type === 'glx.edit.activate') activate(m, hit => parent.postMessage(hit, '*'));
    });
    function textAt(run, x, y) {
      const range = document.createRange();
      range.selectNodeContents(run);
      for (const r of range.getClientRects()) if (x >= r.left && y >= r.top && x < r.right && y < r.bottom) return true;
      return false;
    }
    // A miss (including a form field) is not evidence of transparency.
    // Pass only bare document space and ordinary, unpainted layout boxes.
    function clearBox(node, x, y) {
      if (node.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false) return true;
      if (!/^(html|body|div|span|section|article|main|aside|header|footer)$/.test(node.localName)) return false;
      const css = getComputedStyle(node);
      if (css.backgroundColor !== 'rgba(0, 0, 0, 0)' || css.backgroundImage !== 'none' ||
          css.boxShadow !== 'none' || css.backdropFilter !== 'none' ||
          [css.borderLeftWidth, css.borderTopWidth, css.borderRightWidth, css.borderBottomWidth].some(w => w !== '0px') ||
          ['::before','::after'].some(p => getComputedStyle(node,p).content !== 'none')) return false;
      for (const child of node.childNodes) if (child.nodeType === 3 && child.data.trim()) {
        if (textAt(child, x, y)) return false;
      }
      return true;
    }
    const control = 'a,button,[role=button],svg g[onclick],svg g[data-jump]';
    // A positioned child or display:contents link can supply the entire
    // interactive region. An empty wrapper has no usable selection geometry.
    function controlBox(el) {
      const owner = el.closest(control);
      if (!owner || owner === el) return owner;
      const r = owner.getBoundingClientRect();
      return r.width && r.height ? owner : null;
    }
    function ownerOf(el) {
      return artworkAt(el)?.frame || controlBox(el) || el;
    }
    function nonVisual(node) {
      const r = node.getBoundingClientRect();
      if (!r.width || !r.height || node.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false) return true;
      if (node.localName !== 'input' || (node.type !== 'checkbox' && node.type !== 'radio')) return false;
      const css = getComputedStyle(node);
      return css.appearance === 'none' && css.backgroundColor === 'rgba(0, 0, 0, 0)' && css.backgroundImage === 'none' &&
        css.boxShadow === 'none' && [css.borderLeftWidth,css.borderTopWidth,css.borderRightWidth,css.borderBottomWidth].every(w => w === '0px');
    }
    // Rectangle selection is a separate action, evaluated once on release.
    // Retain a real exposed point per object so a later move can use exactly
    // the same hit and hot-area checks as a direct drag.
    function enclosed(m) {
      const hits = [], points = [];
      const scope = { readOnly:true, prepared:new Map(), paint:new Map(), shown:new Map(), restore:[] };
      const inside = r => r.width && r.height && r.left >= m.left && r.right <= m.right &&
        r.top >= m.top && r.bottom <= m.bottom;
      // Hit-testing only pointer recipients misses both opaque decorations
      // and exposed text beneath a clear pixel. Batch paint reads on release.
      function probe(el, r, run) {
        const edgeX = Math.min(.5 / r.width, .1), edgeY = Math.min(.5 / r.height, .1);
        for (const [u,v] of [[.5,.5],[.15,.15],[.85,.85],[.85,.15],[.15,.85],
            [edgeX,.5],[1-edgeX,.5],[.5,edgeY],[.5,1-edgeY]]) {
          const x = r.left + r.width * u, y = r.top + r.height * v;
          const painted = componentPaintStack(document.body,x,y,'',undefined,scope);
          const visible = painted[0];
          if (!visible || ownerOf(visible) !== el || run && visible !== run.parentElement) continue;
          points.push({ x:x/innerWidth, y:y/innerHeight, painted, el, run });
          break;
        }
      }
      const range = document.createRange();
      function collect(el) {
        const runs = Array.from(el.childNodes).filter(n => n.nodeType === 3 && n.data.trim());
        if (!runs.length && !el.matches(control + ',img,canvas,video,svg,input,textarea,select,iframe,object,embed') && !artworkAt(el)) return;
        if (el.closest(':disabled,[aria-disabled=true]')) return;
        const owner = ownerOf(el), r = owner.getBoundingClientRect();
        if (nonVisual(owner)) return;
        if (inside(r)) {
          if (el === owner) probe(owner, r);
          return;
        }
        // An author can frame two labels without enclosing their entire
        // button. Keep separate text references but just one movable owner.
        for (const run of runs) {
          range.selectNodeContents(run);
          const rect = range.getBoundingClientRect();
          if (inside(rect)) probe(owner, rect, run);
        }
      }
      try {
        if (editable()) document.body.querySelectorAll('*').forEach(collect);
      } finally { for (const restore of scope.restore.reverse()) restore(); }
      for (const { x,y,painted,el,run } of points) {
        activate({ request:m.request, x, y, hover:true, enclosed:true }, (hit, box, actual) => {
          if (box === el && (!run || run === actual) && hit.type === 'glx.edit.hit' && hit.coverage !== 'transparent')
            hits.push({ x,y,hit,field:!!run });
        }, painted);
      }
      parent.postMessage({ type:'glx.edit.box.result', request:m.request, hits }, '*');
    }
    function activate(m, send, observedPaint) {
      const miss = () => send({ type: 'glx.edit.miss', request: m.request });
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
      } else {
        let elements = document.elementsFromPoint(x, y);
        // A label can paint outside its button while passing all input to a
        // photograph underneath, and a clear photo can pass through to the
        // label beneath it. Resolve both from the same displayed pixel.
        if (!m.region) {
          const painted = observedPaint || componentPaintStack(document.body, x, y);
          const front = painted[0];
          const hole = elements[0] instanceof HTMLImageElement && !painted.includes(elements[0]);
          if (hole) elements = elements.filter(el => !(el instanceof HTMLImageElement) || painted.includes(el));
          if (front && (hole || !elements.includes(front) && (artworkAt(front) ||
            Array.from(front.childNodes).some(n => n.nodeType === 3 && n.data.trim() && textAt(n, x, y)))))
            elements = [front, ...elements.filter(node => node !== front)];
        }
        if (m.region && elements.every(node => clearBox(node, x, y)) &&
            (elements.includes(document.body) || clearBox(document.body, x, y))) return send('clear');
        for (const item of elements) {
          if (m.region && item.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false) continue;
          if (document.body.contains(item) && !layers.some(n => item.contains(n) || n.contains(item))) layers.push(item);
        }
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
      // Keep the same point for a second pick of an enclosing control or SVG
      // group. A nested owner is a choice, not an occluding layer.
      if (!m.region && !m.address && !m.enclosed) {
        const front = layers[decoration ? 1 : 0];
        if (front instanceof SVGElement && !front.closest('text')) {
          for (let parent = front.parentElement; parent instanceof SVGElement; parent = parent.parentElement) {
            if (parent.matches('g,svg') && !nonVisual(parent)) layers.push(parent);
          }
        }
        if (front && (artworkAt(front) || front instanceof SVGElement)) {
          const owner = controlBox(front);
          if (owner && !layers.includes(owner)) layers.push(owner);
        }
      }
      const candidate = m.verify !== undefined ? previous?.candidate : m.candidate ?? (decoration ? 1 : 0);
      let el = layers[candidate];
      if (!el) return miss();
      const candidates = !m.region && layers.length > 1 ? layers.map((node, index) => {
        const { width, height } = node.getBoundingClientRect();
        return { index, name: node.localName, width, height, nonVisual: nonVisual(node),
          label: (node.getAttribute('aria-label') || node.getAttribute('alt') || node.textContent.trim() || node.id || node.localName)
            .replace(/\s+/g, ' ').slice(0, 32) };
      }) : undefined;
      const math = el.closest('.katex,math')?.closest('.katex') || el.closest('math');
      if (math) el = math.parentElement;
      let text, origin, run, inline, wrapping;
      if (!math) {
        const pos = !m.address && document.caretPositionFromPoint?.(x, y);
        const range = !m.address && !pos && document.caretRangeFromPoint?.(x, y);
        const caret = pos?.offsetNode || range?.startContainer;
        // Caret APIs return the nearest insertion point even from empty BODY
        // space. Never promote that neighbouring text to the drag target.
        if (caret?.nodeType === 3 && el.contains(caret) && caret.data.trim() && textAt(caret, x, y)) {
          el = caret.parentElement;
          run = caret;
          text = caret.data;
          origin = caret.nextSibling?.nodeType === 8 && caret.nextSibling.data.startsWith('cw-text:') ? caret.nextSibling.data.slice(8) : undefined;
        } else {
          const runs = Array.from(el.childNodes).filter(n => n.nodeType === 3 && n.data.trim());
          const matching = runs.length === 1 && el !== document.body ? runs : runs.filter(n => textAt(n, x, y));
          if (matching.length === 1) {
            run = matching[0];
            text = run.data;
            const marker = run.nextSibling;
            if (marker?.nodeType === 8 && marker.data.startsWith('cw-text:')) origin = marker.data.slice(8);
          }
        }
        if (run) {
          // Line exclusions split a DOM Text for display only. Rejoin that
          // exact run before reporting its source text, position and caret.
          const key = Symbol.for('flow-bilateral-layout');
          wrapping = el.closest('p')?.[key] ?? el.closest('.reading-anchor')?.[key];
          const joined = wrapping?.textRun?.(run);
          const line = joined?.range ?? document.createRange();
          const offset = (caret === run ? (pos?.offset ?? range?.startOffset ?? 0) : 0) + (joined?.offset ?? 0);
          if (joined) {
            text = joined.text;
            run = joined.fragments[0];
            const marker = joined.fragments.at(-1).nextSibling;
            if (marker?.nodeType === 8 && marker.data.startsWith('cw-text:')) origin = marker.data.slice(8);
          } else line.selectNodeContents(run);
          const rect = line.getBoundingClientRect(), css = getComputedStyle(el);
          let background = 'transparent';
          for (let node = el; node; node = node.parentElement) {
            const color = getComputedStyle(node).backgroundColor;
            if (color !== 'rgba(0, 0, 0, 0)' && color !== 'transparent') { background = color; break; }
          }
          inline = { x: rect.x, y: rect.y, width: rect.width, height: rect.height,
            offset,
            font: css.fontStyle + ' ' + css.fontWeight + ' ' + css.fontSize + ' ' + css.fontFamily,
            color: el instanceof SVGElement && CSS.supports('color', css.fill) ? css.fill : css.color,
            background, lineHeight: parseFloat(css.lineHeight) || parseFloat(css.fontSize) * 1.2,
            writingMode: css.writingMode, emphasis: css.textEmphasisStyle, emphasisPosition: css.textEmphasisPosition,
            letterSpacing: css.letterSpacing, underline: css.textDecorationLine.includes('underline') };
        }
      }
      if (m.verify !== undefined) {
        if (!run || previous?.request !== m.verify || run !== previous.run || text !== previous.text) return miss();
      } else if (!m.hover) previous = { request: m.request, run, text, candidate };
      const path = node => {
        const out = [];
        const copies = globalThis.__glxCopies;
        for (; node; node = node.parentElement) out.unshift({
          name: node.localName, index: !node.parentElement ? 0 : wrapping?.gap || copies
            ? Array.from(node.parentElement.children).filter(n => !wrapping?.gap?.(n) && (n === node || !copies?.has(n))).indexOf(node)
            : Array.prototype.indexOf.call(node.parentElement.children, node),
          ...(copies?.has(node) && {copy:true}),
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
      const art = !run && !m.region && artworkAt(el);
      const svg = !run && el instanceof SVGElement && !el.closest('text');
      const box = art?.frame || (svg && !el.closest('g[onclick],g[data-jump]') ? el : controlBox(el) || el);
      const artwork = art?.kind || (svg ? box.localName === 'g' ? '图组' : box.localName === 'svg' ? '整图' : 'SVG 图形' : undefined);
      const rect = box.getBoundingClientRect(), style = getComputedStyle(box);
      const textOnly = inline && inline.width && inline.height && (!rect.width || !rect.height);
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
      // A nested SVG viewport has a viewBox scale that CSS transforms alone
      // cannot recover. Drag the common hit group in its parent's coordinates.
      const parentCTM = box.ownerSVGElement && box.parentElement?.getScreenCTM?.();
      const inv = (parentCTM || matrix).inverse();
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
          if (sheet.disabled) continue;
          if (sheet.media?.length && !window.matchMedia?.(sheet.media.mediaText)?.matches) continue;
          if (sheet.media?.length) media.add(sheet.media.mediaText);
          // Linked project CSS is compiled to a data URL. Its CSSOM may be
          // opaque in the sandbox, so read its media queries in a detached
          // stylesheet. Never mount another style or fetch an external URL.
          if (!sheet.href) activeMedia(sheet.cssRules);
          else if (sheet.href.startsWith('data:text/css;charset=utf-8,')) {
            try {
              const copy = new CSSStyleSheet();
              copy.replaceSync(decodeURIComponent(sheet.href.slice(sheet.href.indexOf(',') + 1)));
              activeMedia(copy.cssRules);
            } catch {}
          }
        }
        motion = { animationName: actual.animationName, transitionProperty: actual.transitionProperty, media: Array.from(media) };
      }
      if (m.region && el.closest('input,textarea,select,[contenteditable]:not([contenteditable=false])')) return miss();
      const paint = m.region && getComputedStyle(el);
      const relation = el.closest('output[for], [aria-describedby], [aria-labelledby]');
      const readingIds = relation && ['for','aria-describedby','aria-labelledby']
        .flatMap(attr => (relation.getAttribute(attr) || '').split(/\s+/)).filter(Boolean);
      const route = path(el);
      send({ type: 'glx.edit.hit', request: m.request, path: route, box: el === box ? route : path(box), text, origin, list, imageIndex,
        live: !m.hover || m.enclosed ? liveTarget(el, run) : undefined,
        liveSrc: !m.hover && el.localName === 'img' && imageIndex === undefined && !el.srcset && !el.closest('picture') ? el.getAttribute('src') || undefined : undefined,
        liveBox: !m.hover || m.enclosed ? liveTarget(box) : undefined,
        artwork, canvasRow: box.localName === 'canvas' ? canvasRows?.lookup(box, x, y) : undefined,
        readingIds: readingIds || undefined, nonVisual: !textOnly && nonVisual(el),
        rendition: imageIndex !== undefined && !m.hover ? rendition(el) : undefined,
        style: paint ? { color: el instanceof SVGElement && paint.fill !== 'none' ? paint.fill : paint.color,
          fontWeight: paint.fontWeight } : undefined,
        programWrite: run ? globalThis.__glxTextWriter?.lookup?.(run) : undefined,
        observedText: run && (!m.hover || m.enclosed || m.region) ? globalThis.__guolingText?.lookup?.(run) : undefined,
        staticRun: run && (!m.hover || m.enclosed || m.region)
          ? route.some(s => s.copy) ? false : globalThis.__glxStaticText?.(run) : undefined,
        replacedRun: run && !m.hover ? globalThis.__glxStaticText?.replaced?.(run) : undefined,
        jsxSite: run && (() => {
          const row = el.closest('[data-guoling-jsx-site]');
          if (!row) return;
          const token = row.getAttribute('data-guoling-jsx-site'), attr = token.split(':').pop();
          const key = attr && row.getAttribute(attr);
          const unique = key && Array.from(row.parentElement.children).filter(n => n.getAttribute(attr) === key).length === 1;
          return {token, depth:path(row).length, key:unique ? key : undefined};
        })(),
        motion, passage: !m.hover && !origin && !list && !coverage ? observePassage(el, run, inline?.offset, layers[candidate], wrapping?.textRun) : undefined,
        inline, coverage, candidates, candidate, modal: !!el.closest('dialog[open],[role=dialog],[aria-modal=true]'),
        resize: observeResize(box, style, rect, matrix),
        basis: observeBasis(box, style),
        latex: math?.querySelector('annotation[encoding="application/x-tex"]')?.textContent,
        pageIndex: section ? siblings.indexOf(section) : undefined,
        display: style.display, translate: style.translate, inverse: [inv.a, inv.b, inv.c, inv.d],
        rect: textOnly ? { x: inline.x, y: inline.y, width: inline.width, height: inline.height }
          : { x: rect.left, y: rect.top, width: rect.width, height: rect.height }
      }, box, run);
    }
  })(${cursor});`
}
