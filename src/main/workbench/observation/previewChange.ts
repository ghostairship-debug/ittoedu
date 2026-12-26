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
      const rect = node.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth
        && node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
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
          if (!text.parentElement || !visible(text.parentElement)) continue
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
        if (record.type === 'childList') {
          for (const node of record.addedNodes) queue(node instanceof Element ? node : node.parentElement)
        } else queue(record.target instanceof Element ? record.target : record.target.parentElement)
      }
    })
    observer.observe(document.body ?? document.documentElement, { childList: true, characterData: true, subtree: true, attributeOldValue: true,
      attributeFilter: ['open', 'hidden', 'class', 'style', 'aria-hidden', 'aria-expanded', 'disabled'] })
    addEventListener(cancel, close)
    addEventListener('pagehide', close)
    addEventListener('hashchange', close)
    addEventListener('resize', close)
    addEventListener('focusin', focus)
  })
}

export const previewChangeScript = (cancel: string) => '(' + nextPreviewChange.toString() + ')(' + JSON.stringify(cancel) + ')'
