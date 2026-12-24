/** Only the current sandbox instance owns these observations. They are not
 * project content and disappear when its source or frame is replaced. */
const observations = new WeakMap<HTMLIFrameElement, { source: string; errors: Set<string> }>()

export function clearPreviewIssues(frame: HTMLIFrameElement) {
  observations.delete(frame)
}

export function notePreviewIssue(frame: HTMLIFrameElement, source: string, message: unknown) {
  if (typeof message !== 'string' || !message.trim()) return
  let item = observations.get(frame)
  if (item?.source !== source) {
    item = { source, errors: new Set() }
    observations.set(frame, item)
  }
  if (item.errors.size < 12) item.errors.add(message.slice(0, 280))
}

export function previewIssues(root: HTMLElement, files: Record<string, string | Uint8Array>) {
  const rows: { path: string; blockId?: string; label: string; value: string }[] = []
  for (const host of root.querySelectorAll<HTMLElement>('.glx-live-host[data-path],.glx-preview-error[data-path]')) {
    if (host.closest('[hidden]')) continue
    const path = host.dataset.path!, blockId = host.dataset.block
    const problem = host.querySelector('.glx-load-failure,.dismissible-error')
    const stale = host.querySelector<HTMLElement>('.glx-frame-refresh')
    if (problem) rows.push({ path, blockId, label: '预览装配失败',
      value: (problem.textContent ?? '').slice(0, 320) + '。检查原件及模块引用，然后重新载入预览。' })
    else if (stale) rows.push({ path, blockId, label: '预览仍在使用旧画面', value: stale.title + '。保存当前操作后重载该原件。' })
    const frame = host.querySelector<HTMLIFrameElement>('iframe.glx-frame')
    const current = frame && observations.get(frame)
    if (current && current.source === files[path] && !problem && !stale)
      for (const message of current.errors) rows.push({ path, blockId, label: '预览运行异常',
        value: message + '。打开该原件，核对脚本及资源是否正确加载。' })
  }
  return rows
}
