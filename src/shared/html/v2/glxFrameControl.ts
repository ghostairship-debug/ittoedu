export type FrameStep = {
  name: string; index: number; id: string; classes: string; sheet?: number; record?: [string, string]
}
export type FramePatch = {
  kind: 'text' | 'sheet' | 'style' | 'data-jump'
  path: FrameStep[]; child?: number; before: string; after: string
}

/** Serialized into the author sandbox. This function must be self-contained. */
export function installGlxFrameControl() {
  let editable = true, running = true
  const animations = new Set<Animation>(), media = new Set<HTMLMediaElement>()
  function playback(play: boolean) {
    if (!play) {
      for (const item of document.getAnimations?.() ?? []) {
        if (item.playState === 'running' && item.playbackRate) { item.pause(); animations.add(item) }
      }
      for (const item of document.querySelectorAll<HTMLMediaElement>('audio,video')) {
        if (!item.paused && !item.ended) { item.pause(); media.add(item) }
      }
    } else if (!running) {
      for (const item of animations) if (item.playState === 'paused') item.play()
      for (const item of media) if (item.isConnected && item.paused && !item.ended) {
        void item.play().catch(() => parent.postMessage({ type: 'glx.edit.mediaBlocked' }, '*'))
      }
      animations.clear()
      media.clear()
    }
    running = play
  }
  function locate(path: FrameStep[]) {
    let root: Element | Document = document
    for (const step of path) {
      // The compiler inserts its own script in head, never a style element.
      let hit: Element | undefined = root.children[step.index]
      if (step.sheet !== undefined) hit = Array.from(root.children).filter(el => el.localName === 'style')[step.sheet]
      if (step.record) {
        const [attribute, key] = step.record
        const rows: Element[] = Array.from(root.children).filter(el => el.getAttribute(attribute) === key)
        if (rows.length !== 1) return
        hit = rows[0]
      }
      if (!hit || hit.localName !== step.name || hit.id !== step.id ||
        step.classes.split(/\s+/).some(c => c && !hit.classList.contains(c))) return
      root = hit
    }
    return root instanceof Element ? root : undefined
  }

  function sync(patches: FramePatch[]) {
    const writes: (() => void)[] = [], checks: (() => boolean)[] = []
    function change(read: () => string, before: string, after: string, write: () => void) {
      const value = read()
      if (value !== after) {
        if (value !== before) throw Error()
        writes.push(write)
      }
      checks.push(() => read() === after)
    }
    function declarations(a: CSSStyleDeclaration, b: CSSStyleDeclaration, target: CSSStyleDeclaration) {
      for (const key of new Set([...Array.from(a), ...Array.from(b)])) {
        const value = (s: CSSStyleDeclaration) => s.getPropertyValue(key) + '!' + s.getPropertyPriority(key)
        if (value(a) === value(b)) continue
        if (/url\s*\(/i.test(value(a) + value(b))) throw Error()
        change(() => value(target), value(a), value(b), () => {
          if (b.getPropertyValue(key)) target.setProperty(key, b.getPropertyValue(key), b.getPropertyPriority(key))
          else target.removeProperty(key)
        })
      }
    }
    function rules(a: CSSRuleList, b: CSSRuleList, actual: CSSRuleList) {
      if (a.length !== b.length) throw Error()
      for (let i = 0; i < a.length; i++) {
        const left = a[i], right = b[i]
        if (left.cssText === right.cssText) continue
        if (left instanceof CSSStyleRule && right instanceof CSSStyleRule && left.selectorText === right.selectorText) {
          const matching = Array.from(actual).filter(rule => rule instanceof CSSStyleRule && rule.selectorText === left.selectorText)
          if (matching.length !== 1 || !(matching[0] instanceof CSSStyleRule)) throw Error()
          const rule = matching[0]
          declarations(left.style, right.style, rule.style)
          checks.push(() => Array.from(actual).includes(rule))
        } else {
          const target = actual[i]
          if (!(left instanceof CSSConditionRule && right instanceof CSSConditionRule && target instanceof CSSConditionRule) ||
              left.conditionText !== right.conditionText || left.conditionText !== target.conditionText) throw Error()
          rules(left.cssRules, right.cssRules, target.cssRules)
        }
      }
    }
    for (const patch of patches) {
      const el = locate(patch.path)
      if (!el) throw Error()
      checks.push(() => el.isConnected && locate(patch.path) === el)
      if (patch.kind === 'text') {
        // Match the parsed source child index, excluding both authored comments and origin markers.
        const node = Array.from(el.childNodes).filter(n => n.nodeType !== Node.COMMENT_NODE)[patch.child!]
        if (!(node instanceof Text)) throw Error()
        change(() => node.data, patch.before, patch.after, () => { node.data = patch.after })
        checks.push(() => node.parentNode === el)
      } else if (patch.kind === 'data-jump') {
        change(() => el.getAttribute('data-jump') ?? '', patch.before, patch.after, () => {
          window.dispatchEvent(new Event('glx.pagehide'))
          if (patch.after) el.setAttribute('data-jump', patch.after)
          else el.removeAttribute('data-jump')
        })
      } else if (patch.kind === 'style' && (el instanceof HTMLElement || el instanceof SVGElement)) {
        const a = document.createElement('span').style, b = document.createElement('span').style
        a.cssText = patch.before
        b.cssText = patch.after
        declarations(a, b, el.style)
      } else if (patch.kind === 'sheet' && el instanceof HTMLStyleElement && el.sheet) {
        const a = new CSSStyleSheet(), b = new CSSStyleSheet(), sheet = el.sheet
        a.replaceSync(patch.before)
        b.replaceSync(patch.after)
        rules(a.cssRules, b.cssRules, sheet.cssRules)
        checks.push(() => el.sheet === sheet)
      } else throw Error()
    }
    // Inspect the complete set before writing. Never replay a click or input.
    for (const write of writes) write()
    if (!running) playback(false)
    return () => checks.every(check => check())
  }
  addEventListener('message', event => {
    if (event.source !== parent) return
    const m = event.data
    if (m?.type === 'glx.edit.control') {
      editable = m.editable
      playback(m.playing)
    }
    if (m?.type !== 'glx.edit.patch') return
    const done = (ok: boolean) => parent.postMessage({ type: 'glx.edit.result', request: m.request, revision: m.revision, ok }, '*')
    try {
      const verify = sync(m.patches)
      // Allow mutation observers and the page's own reconciliation to run.
      setTimeout(() => done(verify()), 0)
    } catch { done(false) }
  })
  return () => editable
}
