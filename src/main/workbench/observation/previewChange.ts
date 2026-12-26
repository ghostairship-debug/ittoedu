/** Executed inside an already observed sandbox. Wait for a visible change,
 * without a polling loop, new handles, screenshots or a preload bridge. */
function nextPreviewChange(cancel: string): Promise<string | null> {
  return new Promise(resolve => {
    const pending = new Map<Element, number>()
    let timer: number | undefined
    const finish = (text: string | null) => {
      observer.disconnect()
      clearTimeout(timer)
      removeEventListener(cancel, close)
      removeEventListener('pagehide', close)
      removeEventListener('hashchange', close)
      removeEventListener('resize', close)
      removeEventListener('focusin', focus)
      resolve(text)
    }
    const close = () => finish(null)
    const visible = (node: Element) => {
      if (!node.isConnected || node.closest('script,style,noscript,input,textarea,select,[contenteditable],[hidden],[aria-hidden="true"]')) return false
      if (!node.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
      // checkVisibility ignores ancestor scroll clips and modal backdrops.
      // Test the exposed part, so a partially scrolled caption still counts.
      const rect = node.getBoundingClientRect()
      let left = Math.max(rect.left, 0), right = Math.min(rect.right, innerWidth)
      let top = Math.max(rect.top, 0), bottom = Math.min(rect.bottom, innerHeight)
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        if (right <= left || bottom <= top) return false
        const style = getComputedStyle(parent)
        const clipX = /^(auto|scroll|clip|hidden)$/.test(style.overflowX)
        const clipY = /^(auto|scroll|clip|hidden)$/.test(style.overflowY)
        if (!clipX && !clipY) continue
        const box = parent.getBoundingClientRect()
        if (clipX) { left = Math.max(left, box.left); right = Math.min(right, box.right) }
        if (clipY) { top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom) }
      }
      if (right <= left || bottom <= top) return false
      const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2)
      // Subtitles often allow clicks to pass through to the video controls.
      return !!hit && (node.contains(hit) || getComputedStyle(node).pointerEvents === 'none' && !hit.closest('dialog[open]'))
    }
    // Moving sprites should neither flood the feed with their unchanged labels
    // nor displace an unrelated dialog. Read text only after its own node settles.
    const visibility = (style: string | null) => style?.match(/(?:^|;)\s*(?:display|visibility|opacity|content-visibility)\s*:[^;]+/gi)?.join(';')
    const flush = () => {
      timer = undefined
      const parts = new Set<string>()
      const now = performance.now()
      for (const [node, changed] of pending) {
        if (now - changed < 100) continue
        pending.delete(node)
        if (!visible(node)) continue
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
        // Never inspect values of form fields or editable drafts.
        for (let i = 0; i < 32 && parts.size < 6; i++) {
          const text = walker.nextNode()
          if (!text) break
          if (!text.parentElement || text.parentElement !== node && !visible(text.parentElement)) continue
          const value = text.nodeValue?.trim().replace(/\s+/g, ' ')
          if (value) parts.add(value.slice(0, 200))
        }
        if (node === document.activeElement && node !== document.body) parts.add('焦点 ' + node.localName)
        if (node.matches(':disabled')) parts.add('控件已禁用')
        if (node.hasAttribute('aria-expanded')) parts.add('aria-expanded=' + node.getAttribute('aria-expanded')?.slice(0, 12))
        if (parts.size >= 6) break
      }
      if (parts.size) finish([...parts].join(' · ').slice(0, 240))
      else if (pending.size) timer = window.setTimeout(flush, 160)
    }
    const queue = (node: Element | null) => {
      if (!node || node === document.body || node === document.documentElement) return
      pending.set(node, performance.now())
      timer ??= window.setTimeout(flush, 160)
    }
    const focus = (event: FocusEvent) => { if (event.target instanceof Element) queue(event.target) }
    const observer = new MutationObserver(records => {
      for (const record of records) {
        if (record.attributeName === 'style' && record.target instanceof Element
          && visibility(record.oldValue) === visibility(record.target.getAttribute('style'))) continue
        // A frame loop may write the very same clock label at 60 Hz. Restart
        // the settling interval only when the text itself actually changes.
        if (record.type === 'characterData' && record.oldValue === record.target.nodeValue) continue
        if (record.type === 'childList') {
          if (record.addedNodes.length === 1 && record.removedNodes.length === 1
            && record.addedNodes[0] instanceof Text && record.removedNodes[0] instanceof Text
            && record.addedNodes[0].data === record.removedNodes[0].data) continue
          for (const node of record.addedNodes) queue(node instanceof Element ? node : node.parentElement)
        } else queue(record.target instanceof Element ? record.target : record.target.parentElement)
      }
    })
    observer.observe(document.body ?? document.documentElement, { childList: true, characterDataOldValue: true, subtree: true, attributeOldValue: true,
      attributeFilter: ['open', 'hidden', 'class', 'style', 'aria-hidden', 'aria-expanded', 'disabled'] })
    addEventListener(cancel, close)
    addEventListener('pagehide', close)
    addEventListener('hashchange', close)
    addEventListener('resize', close)
    addEventListener('focusin', focus)
  })
}

export const previewChangeScript = (cancel: string) => '(' + nextPreviewChange.toString() + ')(' + JSON.stringify(cancel) + ')'
