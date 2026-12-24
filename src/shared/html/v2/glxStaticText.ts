import { scanHtmlSource } from '../htmlSourceScanner'

// Capture the parser's actual nodes before the first author script can run.
// An initializer and a later reset may use exactly the same words. Replacing
// a Text object or changing its data loses this proof, even for equal values.
const capture = `<script>(() => {
  document.currentScript.remove();
  if (!document.body) return;
  const positions = new WeakMap(), counts = new WeakMap(), textParents = new WeakSet();
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  while (walk.nextNode()) {
    const node = walk.currentNode;
    const parent = node.parentNode;
    const index = counts.get(parent) || 0;
    if (node instanceof Element) counts.set(parent, index + 1);
    if (node instanceof Text) textParents.add(parent);
    positions.set(node, [parent, index]);
  }
  const invalidate = changes => {
    for (const {target} of changes) {
      const owner = positions.get(target);
      if (owner) owner[0] = null;
    }
  };
  const observer = new MutationObserver(invalidate);
  observer.observe(document.body, {subtree:true, characterData:true});
  globalThis.__glxStaticText = node => {
    invalidate(observer.takeRecords());
    if (!positions.has(node)) return;
    for (; node !== document.body; node = node.parentNode) {
      const old = positions.get(node);
      if (!old || old[0] !== node.parentNode) return false;
      if (node instanceof Element && old[0].children[old[1]] !== node) {
        const key = Symbol.for('flow-bilateral-layout');
        const layout = node.closest('p')?.[key] ?? node.closest('.reading-anchor')?.[key];
        if (!layout || Array.from(old[0].children).filter(n => !layout.gap(n))[old[1]] !== node) return false;
      }
    }
    return true;
  };
  // A script can replace the initializer with an equal value (e.g. zero
  // votes). Retain program mapping but don't offer the dead initializer.
  globalThis.__glxStaticText.replaced = node => {
    if (positions.has(node)) return false;
    if (textParents.has(node.parentNode)) return true;
    // innerHTML may replace the entire subtree, including the text's parent.
    // Only a child occupying an original element slot can alias old markup.
    for (let el = node.parentElement; el && !positions.has(el); el = el.parentElement) {
      const parent = el.parentElement, count = counts.get(parent);
      if (count) return Array.prototype.indexOf.call(parent.children, el) < count;
    }
    return false;
  };
  globalThis.__glxStaticText.edit = (node, value) => {
    invalidate(observer.takeRecords());
    node.data = value;
    observer.takeRecords();
  };
  // A layout split retains the parser's first Text. Every continuation shares
  // its proof, so an author script mutating either half revokes the entire run.
  globalThis[Symbol.for('flow-bilateral-split')] = (root, apply) => {
    invalidate(observer.takeRecords());
    apply();
    observer.takeRecords();
    for (const gap of root.querySelectorAll('[data-flow-bilateral-gap]')) {
      const left = gap.previousSibling, right = gap.nextSibling;
      if (left instanceof Text && right instanceof Text && positions.has(left)) positions.set(right, positions.get(left));
    }
  };
})();</script>`

// A connected source element can be copied into the place that a later,
// identically named source sibling will occupy. Keep the copy out of source
// paths even if the parser has not encountered that sibling yet.
const copies = `<script>(() => {
  document.currentScript.remove();
  const clone = Node.prototype.cloneNode;
  const roots = new WeakSet();
  Node.prototype.cloneNode = function(deep) {
    const result = clone.apply(this, arguments);
    if (this.isConnected && this.nodeType === 1) {
      roots.add(result);
      globalThis.__glxCopies = roots;
    }
    return result;
  };
})();</script>`

export function markGlxStaticText(html: string) {
  if (!/<script\b/i.test(html)) return html
  const first = scanHtmlSource(html).tokens.find(token => {
    if (token.kind !== 'start-tag' || token.name !== 'script') return false
    const type = token.attributes?.find(a => a.name === 'type')?.decodedValue?.trim().split(';')[0]
    return !type || /^(?:module|(?:text|application)\/(?:java|ecma)script)$/i.test(type)
  })
  if (!first) return html
  const track = html.includes('cloneNode') || /<script\b[^>]*\bsrc\s*=/i.test(html)
  return html.slice(0, first.span.start) + (track ? copies : '') + capture + html.slice(first.span.start)
}
