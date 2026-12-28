// Injected in the author sandbox only. No clicks, changes to the source DOM,
// CSS classes or animationend events from the document's authored animation.
export function installGlxBehaviorPreview(editable: () => boolean) {
  let preview: Animation | undefined
  let session: number | undefined
  const sampled: Animation[] = []
  function clear() {
    preview?.cancel()
    preview = undefined
    for (const item of sampled) item.cancel()
    sampled.length = 0
    session = undefined
  }
  function element({ path, imageIndex }: { path: { name: string; index: number; id: string; className: string }[]; imageIndex?: number }) {
    if (!Array.isArray(path) || !path.length) return
    let root: Document | Element = document
    for (const step of path) {
      const node: Element | undefined = root.children[step.index]
      if (!node || node.localName !== step.name || node.id !== step.id ||
          (step.className || '').split(/\s+/).some((c: string) => c && !node.classList.contains(c))) return
      root = node
    }
    if (root instanceof Element && root !== document.body && document.body.contains(root) &&
        (imageIndex === undefined || root.getAttribute('data-guoling-source-image') === String(imageIndex))) return root
  }
  // A non-replaced inline can have a running animation and still ignore every
  // transform. Try the exact specificity of the effect class without touching
  // the author's attributes, adding wrappers or dispatching any click.
  function receiver(item: Parameters<typeof element>[0], properties: string[], visibleOnly: boolean) {
    const node = element(item)
    if (!node) return { issue: '画面中没有找到这个原件，请重新点选。' }
    const style = getComputedStyle(node)
    if (!node.getClientRects().length || style.display === 'contents') return { issue: '当前没有可显示的布局框，请切到可见状态。' }
    if (visibleOnly && node.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false)
      return { issue: '对象在当前画面不可见。' }
    for (const key of properties) {
      if (style.getPropertyValue(key) && style.getPropertyValue(key) !== 'none')
        return { issue: '已有 ' + key + '，请在时间轴调整原效果。' }
    }
    if (!properties.length || style.display !== 'inline' || !(node instanceof HTMLElement) ||
        node.matches('img, video, audio, iframe, canvas, input, object, embed')) return {}
    const issue = '转为可移动的行内块会改变排版，请改选外层。'
    if (node.getClientRects().length > 1) return { issue }
    const range = document.createRange()
    range.selectNodeContents(node)
    const outline = () => [range.getBoundingClientRect(), node.parentElement!.getBoundingClientRect(),
      node.nextElementSibling?.getBoundingClientRect()].flatMap(rect => rect ? [rect.x, rect.y, rect.width, rect.height] : [])
    const before = outline()
    const trial = new CSSStyleSheet()
    const address = item.path.map(step => ':nth-child(' + (step.index + 1) + ')').join(' > ')
    trial.replaceSync(':where(' + address + '):nth-child(n) { display: inline-block }')
    const sheets = [...document.adoptedStyleSheets]
    document.adoptedStyleSheets = [...sheets, trial]
    try {
      if (getComputedStyle(node).display !== 'inline-block' || outline().some((n, i) => Math.abs(n - before[i]) > .25)) return { issue }
      return { inlineBlock: true }
    } finally { document.adoptedStyleSheets = sheets }
  }
  addEventListener('message', event => {
    if (event.source !== parent) return
    const m = event.data
    if (m?.type === 'glx.edit.motionTargets') {
      const rows = editable() && Array.isArray(m.targets) && m.targets.map((item: Parameters<typeof element>[0]) =>
        receiver(item, m.properties, m.visibleOnly))
      parent.postMessage({ type: 'glx.edit.motionTargetsResult', request: m.request, rows }, '*')
      return
    }
    if (m?.type === 'glx.edit.readPosition') {
      const current = editable() && element(m)
      parent.postMessage({ type: 'glx.edit.mediaPosition', request: m.request,
        seconds: current instanceof HTMLMediaElement ? current.currentTime : undefined }, '*')
      return
    }
    if (m?.type === 'glx.edit.patch' || m?.type === 'glx.edit.control' && !m.editable ||
        m?.type === 'glx.edit.activate' && !m.hover) clear()
    if (m?.type === 'glx.edit.timeline') {
      // Preview animations never play the author's Animation or resolve its
      // finished promise. Moving the head samples only the visual effect.
      if (m.stop) { if (session === m.session) clear(); return }
      try {
        if (!editable() || !Number.isFinite(m.time)) throw Error()
        if (m.tracks) {
          clear()
          session = m.session
          for (const track of m.tracks) {
            const node = element(track)
            if (!node) throw Error()
            const frames: Keyframe[] = []
            for (const row of track.frames) {
              const frame: Keyframe = { offset: row.percent / 100 }
              if (track.kind !== 'waapi' && track.easing) frame.easing = track.easing
              for (const [name, value] of Object.entries(row.values)) {
                const key = name === 'animation-timing-function' ? 'easing' : name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())
                if (typeof value !== 'string' || /url\s*\(/i.test(value) || !/^(opacity|transform|transformOrigin|translate|rotate|scale|color|backgroundColor|borderColor|borderRadius|filter|boxShadow|clipPath|visibility|outlineColor|easing|letterSpacing|fontSize|top|right|bottom|left|width|height|offsetPath|offsetDistance|offsetAnchor|offsetRotate|fill|stroke|strokeDasharray|strokeDashoffset)$/.test(key)) throw Error()
                frame[key] = value
              }
              frames.push(frame)
            }
            if (!frames.length) throw Error()
            if (frames[0].offset !== 0) frames.unshift({ offset: 0, easing: track.kind === 'waapi' ? 'linear' : track.easing || 'linear' })
            if (frames.at(-1)?.offset !== 1) frames.push({ offset: 1 })
            // Timeline sampling bypasses the class normally added by the click.
            if (track.name && getComputedStyle(node).display === 'inline' &&
                Array.from(document.querySelectorAll('style')).some(tag => tag.sheet &&
                  Array.from(tag.sheet.cssRules).some(rule => rule instanceof CSSStyleRule &&
                    rule.selectorText === '.' + track.name && rule.style.display === 'inline-block')))
              for (const frame of frames) frame.display = 'inline-block'
            const effect = new KeyframeEffect(node, frames, { duration: track.duration * 1000, delay: track.delay * 1000,
              iterations: track.iterations, direction: track.direction, fill: track.fill,
              easing: track.kind === 'waapi' ? track.easing : 'linear' })
            // Electron can report the correct progress on a detached timeline
            // without ever applying that progress to computed style. Use the
            // document clock in paused mode and set the time synchronously.
            const item = new Animation(effect, document.timeline)
            item.pause()
            sampled.push(item)
          }
        }
        if (session !== m.session) return
        for (const item of sampled) item.currentTime = m.time * 1000
        if (m.measure) {
          // The browser resolves reverse/alternate, repeats and WAAPI easing.
          // Only read layout on a held frame, never for each playback tick.
          const poses = sampled.map(item => {
            const effect = item.effect as KeyframeEffect
            const progress = effect.getComputedTiming().progress
            const target = effect.target
            if (!target?.isConnected || progress == null || progress < 0 || progress > 1) return null
            const { x, y, width, height } = target.getBoundingClientRect()
            return { x, y, width, height, percent: progress * 100 }
          })
          parent.postMessage({ type: 'glx.edit.timelinePose', session, time: m.time, poses }, '*')
        }
      } catch {
        clear()
        parent.postMessage({ type: 'glx.edit.timelineError', session: m.session }, '*')
      }
      return
    }
    if (m?.type !== 'glx.edit.previewMotion') return
    const reply = (ok: boolean) => parent.postMessage({ type: 'glx.edit.motionResult', request: m.request, ok }, '*')
    if (!editable() || !Array.isArray(m.path) || !m.path.length ||
        !Number.isFinite(m.seconds) || m.seconds < 0 || !Array.isArray(m.frames)) return reply(false)
    const root = element(m)
    if (!root) return reply(false)
    try {
      const frames: Keyframe[] = m.frames.map(({ percent, values }: {
        percent: number; values: Record<string, string>
      }) => ({ offset: percent / 100, easing: 'ease-in-out', ...Object.fromEntries(
        Object.entries(values).filter(([key]) => ['scale', 'translate', 'rotate', 'opacity', 'visibility', 'pointerEvents'].includes(key))) }))
      clear()
      preview = root.animate([{ offset: 0, easing: 'ease-in-out' }, ...frames, { offset: 1 }], { duration: m.seconds * 1000 })
      reply(true)
    } catch { reply(false) }
  })
}
