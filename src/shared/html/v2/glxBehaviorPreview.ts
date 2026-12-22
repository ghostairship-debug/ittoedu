// Injected in the author sandbox only. No clicks, changes to the source DOM,
// CSS classes or animationend events from the document's authored animation.
export function installGlxBehaviorPreview(editable: () => boolean) {
  let preview: Animation | undefined
  addEventListener('message', event => {
    if (event.source !== parent) return
    const m = event.data
    if (m?.type === 'glx.edit.patch' || m?.type === 'glx.edit.control' && !m.editable ||
        m?.type === 'glx.edit.activate' && !m.hover) preview?.cancel()
    if (m?.type !== 'glx.edit.previewMotion') return
    const reply = (ok: boolean) => parent.postMessage({ type: 'glx.edit.motionResult', request: m.request, ok }, '*')
    if (!editable() || !Array.isArray(m.path) || !m.path.length ||
        !Number.isFinite(m.seconds) || m.seconds < 0 || !Array.isArray(m.frames)) return reply(false)
    let root: Document | Element = document
    for (const step of m.path) {
      const node: Element | undefined = root.children[step.index]
      if (!node || node.localName !== step.name || node.id !== step.id ||
          (step.className || '').split(/\s+/).some((c: string) => c && !node.classList.contains(c))) return reply(false)
      root = node
    }
    if (!(root instanceof Element) || !document.body.contains(root) || root === document.body ||
        m.imageIndex !== undefined && root.getAttribute('data-guoling-source-image') !== String(m.imageIndex)) return reply(false)
    try {
      const frames: Keyframe[] = m.frames.map(({ percent, values }: {
        percent: number; values: Record<string, string>
      }) => ({ offset: percent / 100, easing: 'ease-in-out', ...Object.fromEntries(
        Object.entries(values).filter(([key]) => ['scale', 'translate', 'rotate'].includes(key))) }))
      preview?.cancel()
      preview = root.animate([{ offset: 0, easing: 'ease-in-out' }, ...frames, { offset: 1 }], { duration: m.seconds * 1000 })
      reply(true)
    } catch { reply(false) }
  })
}
