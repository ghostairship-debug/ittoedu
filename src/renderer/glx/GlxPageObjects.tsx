import { useEffect, useRef, useState, type RefObject } from 'react'
import { RefreshCw } from 'lucide-react'
import { currentPageFrame } from './glxInnerPages'
import { liveFrameSource } from './GlxLiveFrame'
import { inlinePlacement, requestInlineBox, requestInlineHit } from './glxInlineTarget'
import { sameBox, type InlineMember } from './glxInlineSelection'
import type { EditorHit } from './glxSourceEditing'

type Props = {
  root: RefObject<HTMLElement | null>
  pageId: string
  path: string
  revision: number
  view: number
  onPick(item: InlineMember): void
}

const types: Record<string, string> = {
  button: '按钮', a: '链接', img: '图片', canvas: '画布', svg: '图形', video: '视频',
  input: '输入', textarea: '输入', select: '选项', iframe: '子页',
}

function describe(hit: EditorHit) {
  const box = hit.box.at(-1)!
  const label = hit.text?.trim() || hit.candidates?.find(item => item.index === (hit.candidate ?? 0))?.label
  return { type: hit.artwork ?? types[box.name] ?? (hit.text ? '文字' : box.name),
    label: label || box.id || (hit.artwork && box.className) || box.name }
}

// A view of the same live hits used by marquee selection. No persisted DOM
// index or second editing path. Ask for them only when this list is open.
export function GlxPageObjects({ root, pageId, path, revision, view, onPick }: Props) {
  const [opened, open] = useState(false)
  const [refresh, reload] = useState(0)
  const [rows, show] = useState<InlineMember[]>([])
  const [query, search] = useState('')
  const [message, report] = useState('')
  const action = useRef<AbortController | null>(null)
  useEffect(() => {
    if (!opened) return
    const owner = new AbortController()
    const { signal } = owner
    show([])
    report('正在读取当前画面…')
    // A new revision may require a reload or an acknowledged patch. Rebuild
    // the list after that specific live document becomes editable.
    const viewport = root.current?.querySelector<HTMLElement>('.glx-page-session:not([hidden])')
    if (!viewport) return
    const observer = new MutationObserver(check)
    function check() {
      const frame = currentPageFrame(root.current)
      const applied = frame && liveFrameSource(frame)
      if (!frame || !viewport || !applied || applied.revision !== revision) {
        if (frame?.dataset.stale) report('重载当前画面后可查看新稿。')
        return
      }
      const rect = frame.getBoundingClientRect()
      const p = inlinePlacement(viewport, undefined, { clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2 },
        path, applied.source, revision)
      if (!p) return report('请在当前画面加载完成后刷新。')
      observer.disconnect()
      void requestInlineBox(p, { x: 0, y: 0, width: frame.clientWidth, height: frame.clientHeight }, signal).then(result => {
        if (signal.aborted) return
        show((result?.hits ?? []).map(({ hit, x, y }) => ({ placement: { ...p, pageId, x, y, candidate: hit.candidate }, hit })))
        report(result?.hits.length ? '' : '当前视口没有可点选的网页内容。')
      }).catch(error => { if (!signal.aborted) report(error.message) })
    }
    observer.observe(viewport, { subtree: true, childList: true, attributeFilter: ['data-edit-revision', 'data-stale'] })
    check()
    return () => { observer.disconnect(); owner.abort(); action.current?.abort() }
  }, [root, opened, pageId, path, revision, view, refresh])

  async function select({ placement, hit }: InlineMember) {
    action.current?.abort()
    const owner = action.current = new AbortController()
    try {
      const next = await requestInlineHit(placement, owner.signal)
      if (!next || !sameBox(next, hit) || next.text !== hit.text || next.list?.host !== hit.list?.host ||
          next.imageIndex !== hit.imageIndex || JSON.stringify(next.path) !== JSON.stringify(hit.path))
        return report('画面已变化，请刷新后重新选择。')
      onPick({ placement, hit: next })
    } catch (error) {
      if (!owner.signal.aborted) report(error instanceof Error ? error.message : '请刷新后重新选择。')
    }
  }
  const visible = rows.filter(({ hit }) => {
    const { label, type } = describe(hit)
    return (type + ' ' + label).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
  })
  return <details className="glx-page-objects" onToggle={e => open(e.currentTarget.open)}>
    <summary>网页内容{opened && rows.length ? ' · ' + rows.length : ''}</summary>
    {opened && <>
      <div className="glx-setting">
        <input type="search" aria-label="搜索网页内容" placeholder="查找当前画面" value={query} onChange={e => search(e.target.value)} />
        <button type="button" title="刷新当前画面" onClick={() => reload(i => i + 1)}><RefreshCw size={14} /></button>
      </div>
      {message && <p role="status">{message}</p>}
      <div className="glx-layer-tree">
        {visible.map((item, i) => {
          const { label, type } = describe(item.hit)
          return <button type="button" key={i} title={label} onClick={() => void select(item)}>
            <small>{type}</small><span>{label}</span>
          </button>
        })}
        {!message && !visible.length && <p>当前画面没有匹配项。</p>}
      </div>
    </>}
  </details>
}
