export type PresentationKeys = {
  enabled: boolean; mode: 'step' | 'page' | 'command'
  previous?: string; next?: string
}

// This markup and the three functions below also run in an exported document.
export const keySettings = `<details class="glx-remote"><summary>翻页笔</summary><div>
<label><input type="checkbox">启用翻页笔</label>
<label>推进方式 <select aria-label="翻页笔推进方式">
<option value="step">逐步展开，结束后翻页</option>
<option value="page">直接翻页</option>
<option value="command">仅通知当前网页</option>
</select></label>
<small data-command hidden>网页可监听 glx.presenter，通过 event.detail.command 接收 previous 或 next。</small>
<small>默认 PageUp 和 PageDown。点下方按钮后按键可追加绑定，Esc 取消。</small>
<button type="button" data-key="previous">绑定后退键</button>
<button type="button" data-key="next">绑定前进键</button>
<button type="button" data-reset>恢复默认按键</button>
<small role="status"></small>
</div></details>`

export function setupPresentationKeys(root: HTMLElement, config: PresentationKeys, change: () => void) {
  const enabled = root.querySelector('input')!
  const mode = root.querySelector('select')!
  const status = root.querySelector<HTMLElement>('[role="status"]')!
  const keys = root.querySelectorAll<HTMLButtonElement>('[data-key]')
  const render = () => {
    enabled.checked = config.enabled
    mode.value = config.mode
    root.querySelector<HTMLElement>('[data-command]')!.hidden = config.mode !== 'command'
    for (const button of keys) {
      const back = button.dataset.key === 'previous'
      const extra = back ? config.previous : config.next
      button.textContent = (back ? '后退 · PageUp' : '前进 · PageDown') + (extra ? ' + ' + (extra === ' ' ? '空格' : extra) : '')
    }
    change()
  }
  enabled.onchange = () => { config.enabled = enabled.checked; render() }
  mode.onchange = () => { config.mode = mode.value as PresentationKeys['mode']; render() }
  for (const button of keys) {
    const cancel = () => { button.onkeydown = null; status.textContent = '' }
    button.onblur = cancel
    button.onclick = () => {
      button.focus()
      status.textContent = '按下翻页笔按键…'
      button.onkeydown = e => {
        if (e.key === 'Tab') return
        e.preventDefault()
        e.stopPropagation()
        if (e.key === 'Escape') return cancel()
        if (e.repeat || e.isComposing) return
        if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || ['Dead','Unidentified','Alt','Meta','Shift','Control'].includes(e.key)) {
          status.textContent = '请按一个独立按键'
          return
        }
        cancel()
        if (['PageUp','PageDown'].includes(e.key)) { status.textContent = e.key + ' 已内置'; return }
        const back = button.dataset.key === 'previous'
        if (config[back ? 'next' : 'previous'] === e.key) { status.textContent = '这个按键已用于另一个方向'; return }
        config[back ? 'previous' : 'next'] = e.key
        render()
      }
    }
  }
  root.querySelector<HTMLButtonElement>('[data-reset]')!.onclick = () => {
    delete config.previous
    delete config.next
    render()
  }
  render()
}

// Unclaimed keyboard events reach the window after authored handlers. Never
// turn a key held down, text input or a control interaction into a second step.
export function presentationKey(event: KeyboardEvent, config?: PresentationKeys) {
  if (!config?.enabled || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const target = event.composedPath()[0] as Element | undefined
  if (target?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox],[role=slider],.glx-remote div')) return
  if ([' ', 'Enter'].includes(event.key) && target?.closest?.('button,summary,a,[role=button]')) return
  const step = event.key === 'PageUp' || event.key === config.previous ? -1 :
    event.key === 'PageDown' || event.key === config.next ? 1 : 0
  if (!step) return
  event.preventDefault()
  if (event.repeat) return
  return step
}

type Step = { camera?: { pageId: string; blockId?: string }; items: string[] }
export function presentationProjection(steps: Step[], index: number, count: number) {
  const item = steps[index]
  const show = new Map<string, boolean>()
  for (const [i, step] of steps.entries()) {
    if (step.camera?.pageId !== item?.camera?.pageId || i === index) continue
    for (const id of step.items) if (!show.has(id)) show.set(id, i < index)
  }
  item?.items.forEach((id, n) => show.set(id, n < count))
  if (item?.camera?.blockId && !show.get(item.camera.blockId)) show.delete(item.camera.blockId)
  const shownBlockIds: string[] = [], hiddenBlockIds: string[] = []
  for (const [id, visible] of show) (visible ? shownBlockIds : hiddenBlockIds).push(id)
  return { shownBlockIds, hiddenBlockIds }
}
