import { useEffect, useMemo, useRef, useState } from 'react'
import { Play, Square } from 'lucide-react'
import { canPresentPages, pageDemo, playPageDemo } from '../../core/v2/pageDemo'
import type { ProjectData } from '../../core/v2/guolingProject'
import type { ProgramRoutes } from '../../shared/html/programRoutes'
import type { PageLocator } from './GlxRailActions'
import type { Page, RailEdit } from './glxPageOperations'

type Props = { project: ProjectData; page: Page; readOnly?: boolean; program: ProgramRoutes | undefined }

export function PageDemoSettings({ project, page, program, readOnly, onEdit, run }: Props & {
  onEdit: RailEdit; run(commit: () => Promise<void>): void
}) {
  const states = project.canvas.states.filter(s => s.pageId === page.id)
  const available = canPresentPages(program)
  const { demo } = page
  if (!demo && states.length < 2 && !available) return null
  const update = (value: Page['demo'] | null) =>
    run(() => onEdit([{ op: 'page.update', pageId: page.id, patch: { demo: value } }]))
  return <details className="glx-rail-program">
    <summary>本页自动演示{demo ? ' · 每步 ' + demo.seconds + ' 秒' : ''}</summary>
    <div className="glx-rail-line"><span>演示步骤</span><select aria-label="演示步骤来源" value={demo?.mode ?? ''} disabled={readOnly} onChange={event => {
      const mode = event.target.value
      update(mode === 'states' || mode === 'program' ? { mode, seconds: demo?.seconds ?? 3 } : null)
    }}>
      <option value="">未启用</option>
      {(states.length > 1 || demo?.mode === 'states') && <option value="states">命名状态</option>}
      {(available || demo?.mode === 'program') && <option value="program" disabled={!available}>程序内页</option>}
    </select></div>
    {demo && <>
      <div className="glx-rail-line"><span>每步停留</span><select aria-label="演示每步时长" disabled={readOnly} value={demo.seconds}
        onChange={event => update({ ...demo, seconds: Number(event.target.value) })}>
        {[...new Set([0.5, 1, 2, 3, 5, 8, 10, 15, 30, 60, demo.seconds])].sort((a,b) => a-b)
          .map(n => <option key={n} value={n}>{n} 秒</option>)}
      </select></div>
      {demo.mode === 'states' ? <div>
        {states.map(s => <label key={s.id}><input type="checkbox" disabled={readOnly} checked={!s.skipDemo}
          onChange={event => {
            const skipDemo = !event.target.checked
            run(() => onEdit([{ op: 'state.update', stateId: s.id, patch: { skipDemo } }]))
          }} />演示 · {s.name}</label>)}
        {states.filter(s => !s.skipDemo).length < 2 && <p>请至少选择两个步骤。</p>}
      </div> : <p>{available ? '按当前程序页序依次切换，共 ' + program!.pages.length + ' 页。' : '程序已变化，未找到可直接切换的内页。'}</p>}
      <p>点「开始演示」后播放一次。手动操作或离页即停。网页与导出作品均保留此按钮。</p>
    </>}
  </details>
}

export function PageDemoButton({ project, page, program, readOnly, onState, onInnerPage }: Props & PageLocator) {
  const [playing, setPlaying] = useState(false)
  const cancel = useRef<(() => void) | undefined>(undefined)
  const step = useRef({ onState, onInnerPage })
  step.current = { onState, onInnerPage }
  const plan = useMemo(() => pageDemo(project, page, program), [project, page, program])
  useEffect(() => () => cancel.current?.(), [plan, readOnly])
  if (!plan || !(plan.states ? onState : onInnerPage)) return null
  const title = playing ? '停止演示' : '开始演示'
  const Icon = playing ? Square : Play
  return <button type="button" title={title} aria-label={title} disabled={readOnly} onClick={event => {
    if (cancel.current) return cancel.current()
    setPlaying(true)
    cancel.current = playPageDemo(event.currentTarget, plan, index => {
      if (plan.states) {
        if (!step.current.onState) return false
        step.current.onState(plan.states[index])
        return true
      }
      const locate = step.current.onInnerPage
      return locate ? new Promise<boolean>(done => locate({ index }, done)) : false
    }, () => { setPlaying(false); cancel.current = undefined })
  }}><Icon size={15} /></button>
}
