import { useEffect, useRef, useState } from 'react'
import { MousePointerClick, Play, Sparkles, X } from 'lucide-react'
import type { ProjectData } from '../../core/v2/guolingProject'
import { fileResourceMime } from '../../shared/document/fileResourceMime'
import { emphasizePlacement } from '../../shared/workbench/glxPlacementAction'

type Block = ProjectData['canvas']['blocks'][number]
export type BehaviorMode = 'action' | 'animation'

/** Only controls the placement. Never writes an extra handler into the referenced file. */
export function GlxPlacementBehavior({ block, project, mode, onClose, getElement, commit }: {
  block: Block; project: ProjectData; mode: BehaviorMode
  onClose(): void; getElement(): HTMLElement | undefined
  commit(action: Block['onClick'] | null): Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [issue, warn] = useState('')
  const preview = useRef<Animation | undefined>(undefined)
  const action = block.onClick
  const mime = fileResourceMime(block.path)
  const controls = mime.startsWith('audio/') ? 54 : mime.startsWith('video/') ? 60 : 0
  const seconds = action?.emphasis?.seconds
  const durations = [...new Set([.15, .25, .4, .6, .8, 1, 1.5, 2, 3, seconds ?? .4])].sort((a, b) => a - b)
  const cameras = project.canvas.cameras.filter(c => c.pageId === action?.pageId)
  useEffect(() => () => preview.current?.cancel(), [block.id, seconds])
  async function write(next: NonNullable<Block['onClick']>) {
    if (busy) return
    setBusy(true); warn('')
    try { await commit(next.pageId || next.emphasis ? next : null) }
    catch (error) { warn(error instanceof Error ? error.message : '未能修改当前放置。') }
    finally { setBusy(false) }
  }
  const movement = seconds !== undefined ? <>
    <label>强调时长<select value={seconds} disabled={busy} onChange={e => void write({ ...action, emphasis: { seconds: Number(e.currentTarget.value) } })}>
      {durations.map(d => <option key={d} value={d}>{d} 秒</option>)}
    </select></label>
    <div className="glx-behavior-motion">
      <button disabled={busy} onClick={() => {
        const node = getElement()
        if (!node) return warn('请先在画布找回此对象。')
        preview.current?.cancel()
        preview.current = emphasizePlacement(node, seconds)
        warn(preview.current ? '' : '当前设置下无过渡动画。')
      }}><Play />试一次</button>
      <button disabled={busy} onClick={() => void write({ ...action, emphasis: undefined })}>移除强调</button>
    </div>
  </> : <button disabled={busy} onClick={() => void write({ ...action, emphasis: { seconds: .4 } })}>
    <Sparkles />{action?.pageId ? '在跳转前加上强调' : '单击时强调'}</button>
  return <section className="glx-behavior" aria-label="放置互动与动画">
    <header><MousePointerClick /><strong>{block.name ?? block.path}</strong>
      <button aria-label="关闭放置互动" onClick={onClose}><X /></button></header>
    <small>{block.global ? '全局放置 · 所有适用页同步' : '仅当前放置'} · 保留原件</small>
    {mode === 'animation' && movement}
    <label>{seconds === undefined ? '单击跳转' : '强调后跳转'}
      <select aria-label="单击放置跳转到" value={action?.pageId ?? ''} disabled={busy}
        onChange={e => void write({ pageId: e.currentTarget.value || undefined, emphasis: action?.emphasis })}>
        <option value="">{action?.pageId ? '解除跳转' : '选择页面'}</option>
        {project.deck.pages.map((p, index) => <option key={p.id} value={p.id}>{index + 1} · {p.title}</option>)}
      </select>
    </label>
    {!!cameras.length && <label>到达镜头
      <select value={action?.cameraId ?? ''} disabled={busy} onChange={e => void write({ ...action, cameraId: e.currentTarget.value || undefined })}>
        <option value="">全页</option>
        {cameras.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
    </label>}
    {mode === 'action' && movement}
    {controls > 0 && <small>{block.frame.h <= controls
      ? `播放器占满可点击区。请将对象高度调至 ${controls} 像素以上，或改用其他触发对象。`
      : `底部 ${controls} 像素留给播放器。请单击上方区域触发。`}</small>}
    {issue && <small role="alert">{issue}</small>}
  </section>
}
