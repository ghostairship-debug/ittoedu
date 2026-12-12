import { useEffect, useRef, useState } from 'react'

/** The dialog outlives a closing menu. A cancelled/unmounted chooser cannot create a new course. */
export function usePptxPicker(onPick: (file: File) => void) {
  const input = useRef<HTMLInputElement>(null)
  const latest = useRef(onPick)
  latest.current = onPick
  const pending = useRef<symbol | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => () => {
    if (pending.current) {
      pending.current = undefined
      void window.desktopAPI?.legacyPpt?.({ operation: 'cancel' }).catch(() => {})
    }
  }, [])
  const pick = async () => {
    if (pending.current) return
    setError('')
    if (!window.desktopAPI?.legacyPpt) { input.current?.click(); return }
    const token = pending.current = Symbol()
    setBusy(true)
    try {
      const selection = await window.desktopAPI.legacyPpt({ operation: 'select-presentation' })
      if (pending.current === token && selection)
        latest.current(new File([selection.bytes.slice().buffer], selection.name, { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }))
    } catch (reason) {
      if (pending.current === token) setError(reason instanceof Error ? reason.message : '无法导入演示文稿')
    } finally {
      if (pending.current === token) { pending.current = undefined; setBusy(false) }
    }
  }
  const element = <>
    <input ref={input} type="file" accept=".pptx" hidden aria-label="选择要导入的 PPT"
      onChange={event => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (file) latest.current(file)
      }} />
    {busy && <div className="office-file-view__message" role="status">正在读取演示文稿…
      <button type="button" onClick={() => void window.desktopAPI?.legacyPpt({ operation: 'cancel' })
        .catch(() => setError('未能取消，请等待转换结束。'))}>取消</button></div>}
    {error && <div role="alert" className="office-file-view__message">{error}<button type="button" onClick={() => setError('')}>关闭</button></div>}
  </>
  return { pick, element }
}
