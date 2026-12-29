export type FrameStep = {
  name: string; index: number; id: string; classes: string; sheet?: number; record?: [string, string]
}
export type FrameText = { text: string; style?: string }
export type FrameProse = string | { tag: string; attrs: [string, string][]; children: FrameProse[]; math?: string }
export type FramePatch = {
  kind: 'text' | 'sheet' | 'style' | 'data-jump'
  path: FrameStep[]; child?: number; before: string; after: string
} | { kind: 'format'; path: FrameStep[]; child: number; from: FrameText[]; to: FrameText[] }
  | { kind: 'local-sheet'; before: string; after: string }
  | { kind: 'caption'; selector: string; index: number; before: string; after: string; guard?: import('../liveTarget').LiveTarget['guard'] }
  | { kind: 'caption-format'; format: import('../generatedTextFormat').GeneratedFormat }
  | { kind: 'record'; writer: number; record: number; field: number; before: string; after: string }
  | { kind: 'prose'; path: FrameStep[]; child: number; size: number; from: FrameProse[]; to: FrameProse[] }
  | { kind: 'image' | 'hidden'; name?: 'src' | 'srcset'; path: FrameStep[]; previous: string | null; value: string | null }

/** Serialized into the author sandbox. This function must be self-contained. */
export function installGlxFrameControl(previewReveals: boolean, createProjection: typeof import('../htmlFrameAuthoring').createHtmlProjection,
  scopeStyles: (sheet: HTMLStyleElement) => void) {
  let editable = true, running = true
  // The first author view must allow selecting even the last paragraph.
  // Once trial begins, freezing must preserve the actual progression instead.
  let preparation: CSSStyleSheet | undefined
  if (previewReveals && document.adoptedStyleSheets) {
    preparation = new CSSStyleSheet()
    preparation.replaceSync(':root { --glx-before-reveal: visible; }')
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, preparation]
  }
  // Only the gesture generator opts in. Author timers, network callbacks,
  // media clocks and the bridge's own patch acknowledgement keep running.
  type Wait = { callback(): void; remaining: number; started: number; timer?: number }
  const waits = new Set<Wait>()
  function schedule(wait: Wait) {
    wait.started = performance.now()
    wait.timer = window.setTimeout(() => {
      if (running && waits.delete(wait)) wait.callback()
    }, wait.remaining)
  }
  const clock = {
    get paused() { return !running },
    setTimeout(callback: () => void, remaining: number) {
      const wait: Wait = { callback, remaining, started: 0 }
      waits.add(wait)
      if (running) schedule(wait)
      return wait
    },
    clearTimeout(wait?: Wait) {
      if (wait && waits.delete(wait)) window.clearTimeout(wait.timer)
    },
  }
  Object.defineProperty(window, Symbol.for('guoling.previewClock'), { value: clock })
  function leave() {
    for (const wait of waits) clock.clearTimeout(wait)
  }
  window.addEventListener('glx.pagehide', leave)
  window.addEventListener('pagehide', leave)
  const animations = new Set<Animation>(), media = new Set<HTMLMediaElement>()
  let trialStarted = false
  const entrances = new Map<KeyframeEffect, Pick<EffectTiming, 'easing' | 'fill'>>()
  // Show the destination of one-shot reveals in the initial author view.
  // A constant easing changes the sampled picture without seeking through
  // delays, resolving finished, or dispatching the work's end handlers.
  function exposeEntrance(item: Animation) {
    const effect = item.effect
    if (!(effect instanceof KeyframeEffect) || entrances.has(effect) || item.playbackRate <= 0 ||
        item instanceof CSSTransition || item.timeline !== document.timeline) return
    const timing = effect.getComputedTiming()
    if (timing.iterations !== 1 || timing.iterationStart || !Number.isFinite(timing.activeDuration) || !timing.activeDuration) return
    const frames = effect.getKeyframes()
    const reversed = timing.direction === 'reverse' || timing.direction === 'alternate-reverse'
    if (reversed) frames.reverse()
    const a = frames[0], b = frames.at(-1)
    if (!a || !b || Number(a.opacity) > Number(b.opacity) || b.visibility === 'hidden') return
    const reveal = Number(a.opacity) < Number(b.opacity) || a.visibility === 'hidden' && b.visibility === 'visible'
    const slide = (value: unknown) => typeof value === 'string' && /translate(?:3d|[XY])?\([^)]*[1-9]/i.test(value)
    const settle = slide(a.transform) && (b.transform === 'none' ||
      typeof b.transform === 'string' && /^translate[XY]?\(0(?:px|%)?(?:, 0(?:px|%)?)?\)$/.test(b.transform))
    if (!reveal && !settle) return
    entrances.set(effect, { easing: timing.easing, fill: timing.fill })
    effect.updateTiming({ fill: 'both', easing: reversed ? 'linear(0,0)' : 'linear(1,1)' })
  }
  function playback(play: boolean, beforeWrite?: Set<Animation>) {
    if (play && !trialStarted) {
      trialStarted = true
      for (const [effect, timing] of entrances) effect.updateTiming(timing)
      entrances.clear()
    }
    if (!play) {
      if (running) {
        const now = performance.now()
        for (const wait of waits) {
          window.clearTimeout(wait.timer)
          wait.remaining = Math.max(0, wait.remaining - (now - wait.started))
        }
      }
      for (const item of document.getAnimations?.() ?? []) {
        if ((item.playState !== 'running' && !animations.has(item)) || !item.playbackRate) continue
        // Freezing a transition started by the edit itself would show the old
        // position indefinitely. Expose its new CSS value without advancing
        // pre-existing transitions or firing the author's transitionend action.
        if (beforeWrite && item instanceof CSSTransition && !beforeWrite.has(item)) item.cancel()
        else {
          if (item.playState === 'running') { item.pause(); animations.add(item) }
          if (!trialStarted && editable) exposeEntrance(item)
        }
      }
      for (const item of document.querySelectorAll<HTMLMediaElement>('audio,video')) {
        if (!item.paused && !item.ended) { item.pause(); media.add(item) }
      }
    } else if (!running) {
      for (const wait of waits) schedule(wait)
      for (const item of animations) if (item.playState === 'paused') item.play()
      for (const item of media) if (item.isConnected && item.paused && !item.ended) {
        void item.play().catch(() => parent.postMessage({ type: 'glx.edit.mediaBlocked' }, '*'))
      }
      animations.clear()
      media.clear()
    }
    running = play
  }
  function paragraphLayout(node: Element) {
    const root = node.closest('p'), anchor = node.closest('.reading-anchor')
    const key = Symbol.for('flow-bilateral-layout')
    return ((root && Reflect.get(root, key)) ?? (anchor && Reflect.get(anchor, key))) as
      ReturnType<typeof import('../htmlInlineImageStyle').htmlImageLayout.mount>
  }
  function locate(path: FrameStep[]) {
    let root: Element | Document = document
    for (const step of path) {
      // The compiler inserts its own script in head, never a style element.
      let hit: Element | undefined = root.children[step.index]
      const layout: ReturnType<typeof paragraphLayout> = root instanceof Element ? paragraphLayout(root) : undefined
      if (layout) hit = Array.from(root.children).filter(n => !layout.gap(n))[step.index]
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

  // Keep the active tab, focus and playback position when editing a fixed
  // caption in a mounted program. Its script will run from the revised source
  // on the next load. Until then, only reconnect the same original text.
  const projection = createProjection(document)
  const redraw = new MutationObserver(projection.remount)
  function observeProjection() {
    if (projection.active()) redraw.observe(document.body, { childList: true, characterData: true, subtree: true,
      attributes: true, attributeFilter: projection.attributes() })
    else redraw.disconnect()
  }
  function sync(patches: FramePatch[]) {
    const writes: (() => void)[] = [], checks: (() => boolean)[] = []
    const responsive = new Set<HTMLImageElement>()
    function change(read: () => string | null, before: string | null, after: string | null, write: () => void) {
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
      if (patch.kind === 'local-sheet') {
        const id = 'gl-live-style'
        const previous = document.getElementById(id)
        if (previous && !(previous instanceof HTMLStyleElement)) throw Error()
        change(() => document.getElementById(id)?.textContent ?? '', patch.before, patch.after, () => {
          if (!patch.after) return previous?.remove()
          const sheet = previous ?? document.createElement('style')
          sheet.id = id
          sheet.textContent = patch.after
          if (!previous) document.head.prepend(sheet)
          scopeStyles(sheet)
        })
        continue
      }
      if (patch.kind === 'caption') {
        const node = projection.find(patch)
        const absent = !node && (!!patch.guard || !document.querySelector(patch.selector))
        if (projection.legacyReader() || !absent && (!node || node.nodeValue !== patch.before)) throw Error()
        writes.push(() => {
          projection.remember(patch, patch.before, patch.after)
          if (node) projection.replaceText(node as Text, patch.after)
          observeProjection()
        })
        checks.push(() => absent || projection.find(patch)?.nodeValue === patch.after)
        continue
      }
      if (patch.kind === 'caption-format') {
        writes.push(() => {
          if (projection.applyFormat(patch.format) === undefined) throw Error()
          observeProjection()
        })
        continue
      }
      if (patch.kind === 'record') {
        if (patches.length !== 1) throw Error()
        const observer = (window as Window & { __guolingText?: {
          patch(writer: number, record: number, field: number, before: string, after: string): (() => boolean) | undefined
        } }).__guolingText
        return observer?.patch(patch.writer, patch.record, patch.field, patch.before, patch.after)
      }
      const el = locate(patch.path)
      if (!el) throw Error()
      checks.push(() => el.isConnected && locate(patch.path) === el)
      // The source scanner indexes editable children without author notes or origin markers.
      const children = () => Array.from(el.childNodes).filter(n => n.nodeType !== Node.COMMENT_NODE)
      if (patch.kind === 'prose') {
        const build = (part: FrameProse): ChildNode => {
          if (typeof part === 'string') return document.createTextNode(part)
          const node = document.createElement(part.tag)
          for (const [name, value] of part.attrs) node.setAttribute(name, value)
          if (part.math) node.innerHTML = part.math
          else node.append(...part.children.map(build))
          return node
        }
        const from = patch.from.map(build), to = patch.to.map(build)
        const matches = (expected: ChildNode[]) => {
          const nodes = children()
          return nodes.length === patch.size - from.length + expected.length &&
            expected.every((node, i) => node.isEqualNode(nodes[patch.child + i]))
        }
        if (!matches(to)) {
          if (!matches(from)) throw Error()
          const nodes = children(), previous = nodes.slice(patch.child, patch.child + from.length)
          const anchor = nodes[patch.child + from.length] ?? null
          // Keep the authored paragraph nodes and their listeners when they
          // move between siblings or into and out of a column wrapper.
          const pool = previous.flatMap(n => n instanceof HTMLDivElement ? Array.from(n.childNodes) : [n])
          function reuse(node: ChildNode): ChildNode {
            if (node instanceof HTMLDivElement) node.replaceChildren(...Array.from(node.childNodes, reuse))
            const index = pool.findIndex(old => old.isEqualNode(node))
            return index < 0 ? node : pool.splice(index, 1)[0]
          }
          writes.push(() => {
            for (const node of previous) node.remove()
            for (const node of to) el.insertBefore(reuse(node.cloneNode(true) as ChildNode), anchor)
          })
        }
        checks.push(() => matches(to))
      } else if (patch.kind === 'format') {
        const createSpan = () => el instanceof SVGElement
          ? document.createElementNS('http://www.w3.org/2000/svg', 'tspan')
          : document.createElement('span')
        const matches = (parts: FrameText[]) => parts.every(({ text, style }, index) => {
          const node = children()[patch.child + index]
          if (style === undefined) return node instanceof Text && node.data === text
          const expected = createSpan()
          expected.style.cssText = style
          return (node instanceof HTMLSpanElement || node instanceof SVGElement) && node.namespaceURI === expected.namespaceURI &&
            node.localName === expected.localName && node.attributes.length === 1 && node.style.cssText === expected.style.cssText &&
            node.childNodes.length === 1 && node.firstChild instanceof Text && node.firstChild.data === text
        })
        if (!matches(patch.to)) {
          if (!matches(patch.from)) throw Error()
          const previous = children().slice(patch.child, patch.child + patch.from.length)
          const fragment = document.createDocumentFragment()
          for (const { text, style } of patch.to) {
            if (style === undefined) fragment.append(text)
            else {
              const span = createSpan()
              span.setAttribute('style', style)
              span.textContent = text
              fragment.append(span)
            }
          }
          writes.push(() => {
            el.insertBefore(fragment, previous[0])
            for (const node of previous) node.remove()
          })
        }
        checks.push(() => matches(patch.to))
      } else if (patch.kind === 'image' || patch.kind === 'hidden') {
        const name = patch.kind === 'hidden' ? 'hidden' : patch.name!
        change(() => el.getAttribute(name), patch.previous, patch.value, () => {
          if (name === 'srcset' && patch.value === null) {
            const photo = el instanceof HTMLImageElement ? el : el.parentElement?.querySelector('img')
            if (photo) responsive.add(photo)
          }
          if (patch.value === null) el.removeAttribute(name)
          else el.setAttribute(name, patch.value)
        })
      } else if (patch.kind === 'text') {
        // Match the parsed source child index, excluding both authored comments and origin markers.
        const layout = paragraphLayout(el)
        const runs = layout ? children().filter(n => !layout.gap(n) &&
          (!(n instanceof Text) || (layout.textRun(n)?.fragments[0] ?? n) === n)) : children()
        const node = runs[patch.child!]
        if (!(node instanceof Text)) throw Error()
        // The trial may have advanced to a program-generated copy of the
        // original words. A static patch must not overwrite that live value.
        const runtime = window as Window & {
          __glxStaticText?: { (node: Text): boolean | undefined; edit(node: Text, value: string): void }
          __guolingText?: { lookup(node: Text): unknown }
          __glxTextWriter?: { lookup(node: Text): unknown }
        }
        const capture = runtime.__glxStaticText
        if (capture?.(node) === false || runtime.__guolingText?.lookup(node) || runtime.__glxTextWriter?.lookup(node))
          return
        change(() => layout?.textRun(node)?.text ?? node.data, patch.before, patch.after, () => {
          const resume = layout?.pauseForInput()
          try {
            if (capture) capture.edit(node, patch.after)
            else projection.replaceText(node, patch.after)
          } finally { resume?.() }
        })
        checks.push(() => node.parentNode === el)
      } else if (patch.kind === 'data-jump') {
        change(() => el.getAttribute('data-jump') ?? '', patch.before, patch.after, () => {
          // Retargeting one action must not close the page or cancel unrelated
          // author work. Cancel only the pulse bound to this element.
          const effect = /const effect = '(pulseAction\d+)'/.exec(el.getAttribute('onclick') ?? '')?.[1]
          if (effect) for (const item of el.getAnimations()) {
            if (item instanceof CSSAnimation && item.animationName === effect) item.cancel()
          }
          if (patch.after) el.setAttribute('data-jump', patch.after)
          else el.removeAttribute('data-jump')
        })
      } else if (patch.kind === 'style' && (el instanceof HTMLElement || el instanceof SVGElement)) {
        const a = document.createElement('span').style, b = document.createElement('span').style
        a.cssText = patch.before
        b.cssText = patch.after
        // Entering or leaving a two-sided wrap adds or removes its measured
        // layout consumer. Let the normal structural refresh mount the new one.
        if (a.getPropertyValue('--flow-bilateral') !== b.getPropertyValue('--flow-bilateral')) throw Error()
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
    const beforeWrite = !running && writes.length ? new Set(document.getAnimations?.()) : undefined
    for (const write of writes) write()
    for (const image of responsive) {
      if (!image.hasAttribute('src') || image.hasAttribute('srcset') || image.closest('picture')?.querySelector('source[srcset]')) continue
      // Chromium retains the previous candidate's density after srcset removal.
      // Clear it in this task or a replacement after a 2x asset renders at half size.
      image.srcset = image.src + ' 1x'
      image.removeAttribute('srcset')
    }
    if (!running) playback(false, beforeWrite)
    return () => checks.every(check => check())
  }
  // A structural edit can require a new program. Carry across only dirty
  // native settings whose unique identity and defaults still match. Do not
  // replay DOM events, touch free-form input, or write anything to storage.
  function settings() {
    const fields = new Map<string, HTMLInputElement | HTMLSelectElement | null>()
    const controls = document.querySelectorAll<HTMLInputElement | HTMLSelectElement>(
      'input[type=number],input[type=range],input[type=checkbox],input[type=radio],select:not([multiple])')
    for (const field of controls) {
      const labels = Array.from(field.labels ?? [], label => label.textContent?.trim())
      if (!field.name && !field.id && !labels.some(Boolean)) continue
      const defaults = field instanceof HTMLSelectElement
        ? Array.from(field.options, o => [o.value, o.defaultSelected])
        : [field.defaultValue,field.defaultChecked,field.min,field.max,field.step]
      const key = JSON.stringify([field.type,field.id,field.name,labels,defaults])
      fields.set(key, fields.has(key) ? null : field)
    }
    return fields
  }
  addEventListener('message', async event => {
    if (event.source !== parent) return
    const m = event.data
    if (m?.type === 'glx.edit.settings') {
      const values = new Map<string,string | boolean>()
      for (const [key, field] of settings()) {
        if (!field || field.disabled) continue
        const checked = field instanceof HTMLInputElement && (field.type === 'radio' || field.type === 'checkbox')
        const before = field instanceof HTMLSelectElement
          ? (Array.from(field.options).find(o => o.defaultSelected) ?? field.options[0])?.value
          : checked ? field.defaultChecked : field.defaultValue
        const value = checked ? field.checked : field.value
        if (value !== before) values.set(key,value)
        else if (m.restore instanceof Map && m.restore.has(key)) {
          const next = m.restore.get(key)
          if (checked && typeof next === 'boolean') field.checked = next
          else if (!checked && typeof next === 'string') field.value = next
        }
      }
      event.ports[0]?.postMessage(values)
      return
    }
    if (m?.type === 'glx.edit.control') {
      editable = m.editable
      if (preparation && m.playing) {
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter(sheet => sheet !== preparation)
        preparation = undefined
      }
      playback(m.playing)
    }
    if (m?.type !== 'glx.edit.patch') return
    const done = (ok: boolean, unchanged = false) =>
      parent.postMessage({ type: 'glx.edit.result', request: m.request, revision: m.revision, ok, unchanged }, '*')
    try {
      // Only the picture being replaced carries a data URL in the patch.
      // Match it to its leased original locally, then let sync recheck the
      // actual DOM value alongside every other edit before writing anything.
      for (const patch of m.patches as FramePatch[]) {
        if (patch.kind !== 'image' || patch.name !== 'src' || !patch.previous?.startsWith('data:image/')) continue
        const src = locate(patch.path)?.getAttribute('src')
        const match = src && /^courseware-preview:\/\/[^/]+\/[a-f0-9]{64}\/file\/images\/([a-z]+)-([a-f0-9]{64})(#.*)?$/.exec(src)
        if (!match) continue
        const prefix = 'data:image/' + match[1] + ';base64,', fragment = match[3] ?? ''
        if (!patch.previous.startsWith(prefix) || !patch.previous.endsWith(fragment)) continue
        const encoded = patch.previous.slice(prefix.length, patch.previous.length - fragment.length)
        const bytes = (Uint8Array as Uint8ArrayConstructor & { fromBase64(text: string): Uint8Array<ArrayBuffer> }).fromBase64(encoded)
        const digest = await crypto.subtle.digest('SHA-256', bytes)
        if (Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('') === match[2]) patch.previous = src
      }
      const verify = sync(m.patches)
      if (!verify) return done(false, true)
      // Allow mutation observers and the page's own reconciliation to run.
      setTimeout(() => done(verify()), 0)
    } catch { done(false) }
  })
  return () => editable
}
