import { useMemo, useState } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { deliveryScopeIssues, projectDelivery, type DeliveryScope } from '../../core/v2/glxDeliveryScope'
import type { ProjectData } from '../../core/v2/guolingProject'

const ranges = { all: '全作', pages: '指定页面', program: '独立程序' }

/** Keep the original path as the value. A folder distinguishes namesakes without
 * putting the generated asset directory in front of every filename. */
export function DeliveryFileOptions({ paths }: { paths: readonly string[] }) {
  const files = paths.map(path => ({ path, name: path.slice(path.lastIndexOf('/') + 1) }))
  const counts = new Map<string, number>()
  for (const { name } of files) counts.set(name, (counts.get(name) ?? 0) + 1)
  return files.map(({ path, name }) => <option key={path} value={path} title={path}>
    {name}{counts.get(name)! > 1 && path !== name ? ' · ' + path.slice(0, path.lastIndexOf('/')) : ''}
  </option>)
}

type Range = keyof typeof ranges
type Issue = ReturnType<typeof deliveryScopeIssues>[number]
type Resolution = { scope?: DeliveryScope; projected?: ProjectData; problem?: string; groups?: Map<string, Issue[]> }

// Keep choices by identity while the editor fixes the original. Derive the review
// from the current draft on reopen, never keep a second editable project.
export function useDeliveryRange(project: ProjectData | undefined, print: boolean) {
  const [kind, setKind] = useState<Range>('all')
  const [ids, setIds] = useState<string[]>([])
  const [entry, setEntry] = useState('')
  const [programPath, setProgram] = useState('')
  const [choices, setChoices] = useState<Record<string, Record<string, string>>>({})
  const key = kind === 'program' ? 'program:' + programPath : kind
  const actions = useMemo(() => choices[key] ?? {}, [choices, key])
  const setActions = (value: Record<string, string>) => setChoices({ ...choices, [key]: value })
  function select(next: string[]) {
    setIds(next)
    if (!next.includes(entry)) setEntry('')
  }
  const programs = useMemo(() => project
    ? Object.keys(project.files).filter(path => /\.html?$/i.test(path) && typeof project.files[path] === 'string') : [], [project])
  const resolution = useMemo((): Resolution => {
    if (!project || kind === 'all') return { projected: project }
    if (kind === 'pages') {
      if (!ids.length) return { problem: '请勾选要交付的页面。' }
      if (ids.some(id => !project.deck.pages.some(page => page.id === id))) return { problem: '有页面已从当前稿移除，请取消勾选。' }
    } else if (!programs.includes(programPath)) {
      return { problem: programPath ? '所选程序已移除，请重新选择。' : '请选择一个 HTML 程序。' }
    }
    const scope: DeliveryScope = kind === 'program' ? { programPath }
      : { pageIds: ids, entryPageId: print ? ids[0] : entry || ids[0] }
    const groups = new Map<string, Issue[]>()
    try {
      if (!print) {
        for (const issue of deliveryScopeIssues(project, scope)) {
          const lines = groups.get(issue.to) ?? []
          lines.push(issue)
          groups.set(issue.to, lines)
        }
        const redirects = new Map<string, string | null>()
        for (const [to, lines] of groups) {
          if (!Object.hasOwn(actions, to) || lines.some(line => line.readonly)) continue
          const action = actions[to]
          if (action === 'remove') redirects.set(to, null)
          else if (action.startsWith('page:') && scope.pageIds?.includes(action.slice(5))) redirects.set(to, action.slice(5))
        }
        if (redirects.size !== groups.size) return { groups, problem: '请处理范围外的跳转目标。' }
        if (redirects.size) scope.redirects = Object.fromEntries(redirects)
      }
      return { groups, scope, projected: projectDelivery(project, scope, { print }) }
    } catch (error) {
      return { groups, problem: error instanceof Error ? error.message : '请核对范围和跳转目标。' }
    }
  }, [project, kind, ids, entry, print, programPath, programs, actions])
  return { ...resolution, kind, setKind, ids, select, entry, setEntry, programPath, setProgram, programs, actions, setActions }
}

interface Props {
  range: ReturnType<typeof useDeliveryRange>
  project: ProjectData
  pageId?: string
  selectedPages?: readonly string[]
  activePath?: string
  print: boolean
  onLocate?(pageId: string, blockId?: string): void
}

export function GlxDeliveryRange({ range, project, pageId, selectedPages, activePath, print, onLocate }: Props) {
  const { ids, select, programs, programPath, kind, actions } = range
  const pages = project.deck.pages
  const names = new Map(pages.map((p, i) => [p.id, (i + 1) + ' · ' + p.title]))
  const selected = selectedPages?.filter(id => names.has(id)) ?? []
  const options = ids.map(id => <option key={id} value={id}>{names.get(id) ?? '已移除 · ' + id}</option>)
  const move = (i: number, delta: number) => {
    const next = [...ids]
    next.splice(i + delta, 0, ...next.splice(i, 1))
    select(next)
  }
  return <section className="glx-delivery__range" aria-label="交付范围">
    <div className="glx-delivery__options" role="radiogroup" aria-label="选择范围">
      <strong>交付范围</strong>
      {(Object.keys(ranges) as Range[]).map(value =>
        <label key={value}><input name="range" type="radio" checked={kind === value} onChange={() => {
          range.setKind(value)
          if (value === 'program' && !programPath) range.setProgram(activePath && programs.includes(activePath) ? activePath : programs[0] ?? '')
        }} />{ranges[value]}</label>)}
    </div>
    {kind === 'pages' && <>
      <div className="glx-delivery__range-tools">
        <strong>按勾选顺序 · {ids.length} 页</strong>
        {pageId && names.has(pageId) && <button type="button" onClick={() => select([pageId])}>仅当前页</button>}
        {!!selected.length && <button type="button" onClick={() => select(selected)}>使用已选页</button>}
        <button type="button" onClick={() => select([...names.keys()])}>全选</button>
        <button type="button" disabled={!ids.length} onClick={() => select([])}>清空</button>
      </div>
      <div className="glx-delivery__pages">
        {pages.map((page, i) => {
          const pos = ids.indexOf(page.id)
          const number = '第 ' + (i + 1) + ' 页'
          return <div key={page.id}>
            <label><input type="checkbox" aria-label={'选择' + number} checked={pos >= 0}
              onChange={e => select(e.target.checked ? [...ids, page.id] : ids.filter(id => id !== page.id))} />
              <span title={page.title}>{names.get(page.id)}</span></label>
            {pos >= 0 && <>
              <strong>顺序 {pos + 1}</strong>
              <button type="button" aria-label={number + '上移'} disabled={!pos} onClick={() => move(pos, -1)}><ArrowUp size={14} /></button>
              <button type="button" aria-label={number + '下移'} disabled={pos === ids.length - 1} onClick={() => move(pos, 1)}><ArrowDown size={14} /></button>
            </>}
          </div>
        })}
        {ids.filter(id => !names.has(id)).map(id => <label key={id}>
          <input type="checkbox" checked onChange={() => select(ids.filter(item => item !== id))} />已移除 · {id}
        </label>)}
      </div>
      {!!ids.length && <p className="glx-delivery__order">交付顺序　{ids.map(id => names.get(id) ?? id).join(' → ')}</p>}
      {!!ids.length && !print && <label className="glx-delivery__source">交付入口
        <select value={range.entry || ids[0]} onChange={e => range.setEntry(e.target.value)}>{options}</select>
      </label>}
    </>}
    {kind === 'program' && <>
      <label className="glx-delivery__source">选择程序
        <select value={programPath} title={programPath} disabled={!programs.length} onChange={e => range.setProgram(e.target.value)}>
          {!programs.includes(programPath) && <option value={programPath} disabled>{programPath || '无可用 HTML 程序'}</option>}
          <DeliveryFileOptions paths={programs} />
        </select>
      </label>
      <p>仅交付这份 HTML 及所需依赖，不带其他页面或画布放置。</p>
    </>}
    {!!range.groups?.size && <div className="glx-delivery__repairs">
      <strong>范围外目标 · 仅调整本次交付</strong>
      {Array.from(range.groups, ([to, issues]) => {
        const target = pages.find(p => p.id === to)
        const readonly = issues.some(issue => issue.readonly)
        const value = Object.hasOwn(actions, to) ? actions[to] : ''
        return <div key={to}>
          <div className="glx-delivery__range-tools">
            <strong>{names.get(to) ?? to}</strong>
            {target && kind === 'pages' && <button type="button" onClick={() => select([...ids, to])}>加入此页</button>}
          </div>
          {issues.map((issue, index) => <div className="glx-delivery__range-tools" key={index}>
            <span>{names.get(issue.from) ?? issue.path} · {issue.label}</span>
            {onLocate && names.has(issue.from) && <button type="button" title={issue.path}
              onClick={() => onLocate(issue.from, issue.blockId)}>定位原稿</button>}
            {onLocate && !names.has(issue.from) && project.canvas.blocks.filter(block => block.path === issue.path)
              .map(block => <button type="button" key={block.id} onClick={() => onLocate(block.pageId, block.id)}>
                定位原稿 · {names.get(block.pageId)} / {block.name || block.id}
              </button>)}
          </div>)}
          {readonly ? <p>程序内部的跳转需在原稿中修改。{kind === 'pages' && '也可以加入目标页。'}</p> :
            <select aria-label={'处理范围外目标 · ' + (target?.title ?? to)}
              value={value.startsWith('page:') && (kind !== 'pages' || !ids.includes(value.slice(5))) ? '' : value}
              onChange={e => range.setActions({ ...actions, [to]: e.target.value })}>
              <option value="">请选择处理方式</option>
              {kind === 'pages' && ids.map(id => <option key={id} value={'page:' + id}>改指 · {names.get(id)}</option>)}
              <option value="remove">移除到此页的跳转</option>
            </select>}
        </div>
      })}
    </div>}
  </section>
}
