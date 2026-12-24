import type { GuardField, ProgramRoutes } from '../../shared/html/programRoutes'
import { selectedProgramCell, type ProgramReading, type ProgramDataRows } from '../../shared/html/programDataRows'
import type { ClickArea } from '../../shared/html/programCanvasAreas'
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ChevronDown, ChevronRight, GripVertical } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ProgramStructureEdit } from '../../shared/html/programStructure'
import './programRoutePanel.css'

export type ProgramSection = {
  key: string
  html: string
  caption?: string
  focus?(busy: boolean): ReactNode
  locked?: boolean
  linked?: boolean
  activeStateId?: string | null
  listAddress?: string
  readings?: () => ProgramReading[]
  binding?(id: string, key: string): { origin?: string; open(): void } | undefined
  stage?(edit: ProgramStructureEdit, accepted: () => void): () => void
  target?: { row: string; field: string }
  change(edit: ProgramStructureEdit): Promise<boolean>
} & ({ routes: ProgramRoutes; list?: undefined } | { list: ProgramDataRows; routes?: undefined })

type Access = { blocked: boolean; onIssue(message: string): void }

const labels = new Map(Object.entries({
  title: '标题', name: '名称', label: '标签', heading: '标题', subtitle: '副标题',
  body: '正文', text: '文字', description: '说明', content: '内容', hint: '提示',
  feedback: '反馈', success: '成功反馈', error: '错误反馈', question: '问题', message: '消息', task: '任务说明',
  time: '时间', date: '日期', capacity: '容量', price: '价格', booked: '已预订', cost: '费用', count: '数量', total: '总计',
}))
const fieldLabel = (key: string) => labels.get(key.toLowerCase()) ?? key
function PageRow({ page, index, sortable, disabled, expanded, data, toggle }: {
  page: { id: string; title: string; fields: readonly unknown[] }; index: number; sortable: boolean; disabled: boolean; expanded: boolean; data: boolean; toggle(): void
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: page.id, disabled: !sortable || disabled })
  const Icon = expanded ? ChevronDown : ChevronRight
  const label = (data ? '数据' : '页面') + '「' + page.title + '」'
  return <div ref={setNodeRef} className="course-page-tree__row" data-route-id={data ? undefined : page.id} data-row-id={data ? page.id : undefined}
    style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? .55 : 1 }}>
    {sortable && <button type="button" className="drag-handle" aria-label={'拖动' + label}
      title={data ? '拖动调整列表顺序' : '拖动改变下一步'} disabled={disabled} {...attributes} {...listeners}><GripVertical size={15} /></button>}
    <button type="button" className={'course-page-tree__label' + (expanded ? ' is-active' : '')}
      disabled={disabled || !page.fields.length} aria-expanded={expanded} title={page.title}
      aria-label={'编辑' + label} onClick={toggle}>
      <span className="program-route__number">{index + 1}</span>
      <span className="course-page-tree__identity"><span>{page.title}</span></span>
      {!!page.fields.length && <Icon size={13} aria-hidden="true" />}
    </button>
  </div>
}

type Draft = { html: string; id: string; label: string; value: string; moveArea?: string; feedback?: Record<string, { label: string; value: string; prefilled?: boolean }> }
type Removal = { html: string; id: string; redirect: string }
function ProgramRouteEditor({ source, blocked, onIssue, draft, setDraft }: Access & {
  source: ProgramSection; draft?: Draft; setDraft(next?: Draft): void
}) {
  const [selected, select] = useState<string>()
  const targetField = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (source.target && !draft) select(source.target.row)
  }, [source.target])
  useLayoutEffect(() => {
    if (source.target && source.target.row === selected)
      targetField.current?.scrollIntoView?.({ block: 'nearest' })
  }, [source.target, selected])
  const [remove, setRemove] = useState<Removal>()
  const [busy, setBusy] = useState(false)
  const dragging = useRef<string | undefined>(undefined)
  const { routes, list } = source
  const html = source.html
  const pages = routes ? routes.pages : list.rows
  const sortable = routes ? routes.relative : !list.orderIssue
  const title = list ? '数据列表' : '程序页序与交互'
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  const current = pages.find(page => page.id === selected)
  const cells = useMemo(() => current && list && !list.drawing && !list.localWindow ? source.readings?.() ?? [] : [],
    [current, list, source.readings])
  const route = routes?.pages.find(page => page.id === selected)
  const incoming = routes?.fixed.filter(action => action.target === selected && action.pageId !== selected) ?? []
  const removing = remove && remove.id === selected && remove.html === html ? remove : undefined
  const ids = pages.map(page => page.id)
  const write = async (edit: ProgramStructureEdit) => {
    setBusy(true)
    try {
      if (await source.change(edit)) {
        setDraft(undefined)
        setRemove(undefined)
        if (edit.kind === 'duplicate') select(route?.copyId)
        else if (edit.kind !== 'cell' && (list || edit.kind === 'order' || edit.kind === 'delete')) select(undefined)
      }
    } finally { setBusy(false) }
  }
  const drop = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id || !sortable || draft) return
    if (dragging.current !== html) { onIssue('拖动时程序已变化，请重新选择要移动的内容。'); return }
    const from = ids.indexOf(String(active.id)), to = ids.indexOf(String(over.id))
    if (from >= 0 && to >= 0) void write({ kind: 'order', ids: arrayMove(ids, from, to), ...(list && { group: list.key }) })
  }
  // Let a containing document save the very same proposal as the field's
  // Apply button. Invalid or stale inputs never supply a proposal.
  let pendingEdit: ProgramStructureEdit | undefined
  useLayoutEffect(() => {
    if (pendingEdit) return source.stage?.(pendingEdit, () => {
      setDraft(undefined)
      if (list) select(undefined)
    })
  })
  // Only the changed control owns an unapplied suggestion. A source revision
  // never inherits its offsets or silently adopts a same-named target.
  function control(id: string, label: string, initial: string, edit: (value: string) => ProgramStructureEdit | undefined,
    input: (props: { 'aria-label': string; value: string; disabled: boolean; onChange(event: { target: { value: string } }): void }) => ReactNode,
    caption = label, sharedField?: string, feedback?: GuardField[], area?: ClickArea) {
    const pending = draft?.id === id && draft.html === html
    let proposal = pending ? edit(draft.value) : undefined
    const changes = pending ? draft.feedback : undefined
    if (proposal?.kind === 'condition' && changes) {
      const fields = feedback?.filter(field => changes[field.key]).map(({ key, value }) => ({
        key, value: typeof value === 'number' ? Number(changes[key].value || NaN) : changes[key].value,
      }))
      if (fields?.some(field => typeof field.value === 'number' && !Number.isFinite(field.value))) proposal = undefined
      else proposal.feedback = fields
    }
    if (proposal) pendingEdit = proposal
    const destination = area && proposal?.kind === 'field' && 'group' in proposal && typeof proposal.value === 'number'
      ? area.origin + (proposal.value - Number(initial)) : undefined
    const update = (value: string, next = changes) => {
      setDraft(value === initial && !Object.keys(next ?? {}).length ? undefined : { id, label, value, html, feedback: next, moveArea: pending ? draft.moveArea : undefined })
    }
    // Offer a draft only. Identical numbers can mean different things, and
    // a field the author already edited must keep its independent wording.
    const suggestions: NonNullable<Draft['feedback']> = {}
    if (proposal?.kind === 'condition') {
      const replacement = String(proposal.value)
      for (const field of feedback ?? []) {
        const current = changes?.[field.key]
        if (current && !current.prefilled) continue
        const original = String(field.value)
        const value = original.replace(/(?<![\w.])-?\d+(?:\.\d+)?(?!\w|\.\d)/g, n => n === initial ? replacement : n)
        if (value !== (current?.value ?? original)) suggestions[field.key] = { label: field.label, value, prefilled: true }
      }
    }
    const suggested = Object.keys(suggestions).length
    const refreshing = Object.keys(suggestions).some(key => changes?.[key]?.prefilled)
    const match = source.target?.row === selected && id === 'field:' + source.target?.field
    return <div key={id} ref={match ? targetField : undefined} className="program-route__control" data-located={match || undefined}>
      <label title={caption === label ? undefined : label}><span>{caption}</span>
        {sharedField && <small>来自 {sharedField}，改动会同步到所有引用处。</small>}
        {input({ 'aria-label': label, value: pending ? draft.value : initial, disabled: !!draft && !pending,
        onChange: event => update(event.target.value) })}</label>
      {pending && area && destination !== undefined && <label className="program-route__area">
        <input type="checkbox" checked={draft.moveArea === area.group}
          onChange={event => setDraft({ ...draft, moveArea: event.target.checked ? area.group : undefined })} />
        <span>同移点击范围 · {area.name} · {current?.id}<br />
          {area.key} {area.origin} → {destination}（{area.key === 'x' ? '宽' : '高'} {area.size} 不变）</span>
      </label>}
      {feedback?.length && <>
        <small>同一函数中的反馈独立生效。修改门槛时请逐项核对文字和算式，应用时只改已编辑的值。</small>
        {pending && suggested > 0 && <button type="button" className="secondary-button"
          onClick={() => {
            const next = { ...changes, ...suggestions }
            if (draft.value === initial) for (const key of Object.keys(suggestions)) delete next[key]
            update(draft.value, next)
          }}>
          {refreshing ? `将 ${suggested} 个预填反馈更新为 ${draft.value}` : `将 ${suggested} 个反馈字段中的 ${initial} 预填为 ${draft.value}`}
        </button>}
        {feedback.map(field => {
          const props = {
            'aria-label': field.label, value: changes?.[field.key]?.value ?? String(field.value), disabled: !!draft && !pending,
            onChange: (event: { target: { value: string } }) => {
              const next = { ...changes }, value = event.target.value
              if (value === String(field.value) && (!pending || draft.value === initial)) delete next[field.key]
              else next[field.key] = { label: field.label, value }
              update(pending ? draft.value : initial, next)
            },
          }
          return <label key={field.key}><span>{field.label}</span>
            {typeof field.value === 'number' ? <input {...props} type="number" step="any" /> : <textarea {...props} rows={2} />}
          </label>
        })}
      </>}
      {pending && <div className="program-route__actions">
        <button type="button" className="secondary-button" onClick={() => setDraft(undefined)}>取消</button>
        <button type="button" className="primary-button" disabled={!proposal} onClick={() => proposal && void write(proposal)}>应用</button>
      </div>}
    </div>
  }
  const fixed = routes?.fixed.map(({ key, label, target, title }) => control('fixed:' + key, '固定跳转 · ' + label, target,
    target => ({ kind: 'fixed', key, target }), props => <select {...props}>
      {routes.pages.map((page, index) => <option key={page.id} value={page.id}>{index + 1} · {page.title}</option>)}
    </select>, title ? '固定跳转 · ' + title : undefined))
  return <section className="program-route" aria-label={title} aria-busy={busy} data-list-address={source.listAddress}>
    <strong title={list?.name}>{title}{source.caption}{list && ' · ' + list.name + ' · ' + pages.length + ' 项'}</strong>
    {source.focus?.(busy)}
    {source.locked ? <small>程序已锁定，请先解锁。</small> : <>
      <small>{list ? list.orderIssue || '拖动改变列表顺序。此处只改程序中的数据，原表保持不变。'
        : routes.relative ? '拖动改变下一步，固定跳转保留原目标。' : routes.orderIssue || '此程序由源码控制跳转顺序。'}</small>
      <small>{source.activeStateId ? '仅修改当前展示状态。' : ''}{source.linked ? '改动留在工程内。' : ''}应用后程序重载，试填内容可能重置。</small>
    </>}
    <fieldset disabled={source.locked || blocked || busy}>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={() => { dragging.current = html }} onDragEnd={drop}>
        <SortableContext items={ids} strategy={verticalListSortingStrategy}>
          {pages.map((page, index) => <PageRow key={page.id} page={page} index={index} data={!!list} sortable={sortable}
            disabled={!!draft || !!source.locked || blocked || busy} expanded={current === page} toggle={() => {
              setRemove(undefined)
              select(current === page ? undefined : page.id)
            }} />)}
        </SortableContext>
      </DndContext>
      {current && <div className="program-route__fields">
        <strong>{current.title}</strong>
        {route && routes && (route.copyId ? <>
          {removing ? <div className="program-route__control">
            {incoming.length ? <label><span>「{incoming.map(link => link.title || link.label).join('」「')}」指向此页。删除后跳转改到</span>
              <select aria-label="跳转改到" value={removing.redirect} disabled={!!draft}
                onChange={event => setRemove({ ...removing, redirect: event.target.value })}>
                <option value="">选择保留的页面</option>
                {routes.pages.map((p, i) => p !== route && <option key={p.id} value={p.id}>{i + 1} · {p.title}</option>)}
              </select></label> : <small>删除后，前后两页将直接相接。</small>}
            <div className="program-route__actions">
              <button type="button" className="secondary-button" onClick={() => setRemove(undefined)}>取消</button>
              <button type="button" className="danger-button" disabled={!!draft || !!incoming.length && !removing.redirect}
                onClick={() => void write({ kind: 'delete', id: route.id, redirect: removing.redirect || undefined })}>确认删除</button>
            </div>
          </div> : <div className="program-route__actions">
            <button type="button" className="secondary-button" disabled={!!draft}
              onClick={() => void write({ kind: 'duplicate', id: route.id })}>复制此页</button>
            <button type="button" className="secondary-button" disabled={!!draft || !!route.deleteIssue}
              onClick={() => setRemove({ html, id: route.id, redirect: '' })}>删除此页</button>
          </div>}
          {route.deleteIssue && <small>{route.deleteIssue}</small>}
        </> : routes.structureIssue && <small>{routes.structureIssue}</small>)}
        {current.fields.map(field => {
          const { key, value } = field
          const reading = 'reading' in field ? field.reading : undefined
          const chosen = selectedProgramCell(cells, reading)
          const choices = list && (!('source' in field) || !field.source || reading)
            ? cells.filter(cell => (cell.assetId || cell === chosen) && typeof cell.value === typeof value) : []
          const literal = !reading && control('field:' + key, fieldLabel(key), String(value),
          input => {
            if (typeof value === 'number' && (!input || !Number.isFinite(Number(input)))) return
            const edit = { kind: 'field' as const, id: current.id, key,
              value: typeof value === 'number' ? Number(input) : typeof value === 'boolean' ? input === 'true' : input }
            return list ? { ...edit, group: list.key, moveArea: draft?.moveArea } : edit
          }, props => typeof value === 'boolean' ? <select {...props}><option value="true">是</option><option value="false">否</option></select>
            : typeof value === 'number' ? <input {...props} type="number" step="any" /> : <textarea {...props} rows={2} />,
          fieldLabel(key), 'source' in field && typeof field.source === 'string' ? field.source : undefined,
          undefined, 'area' in field ? field.area : undefined)
          const binding = source.binding?.(current.id, key)
          if (binding) return <div key={key} className="program-route__control">
            {binding.origin ? <span>{fieldLabel(key)} · {String(value)}</span> : literal}
            <button type="button" className="secondary-button" disabled={!!draft} onClick={binding.open}
              aria-label={fieldLabel(key) + ' · ' + (binding.origin ? '查看来源' : '数据联动')}>
              {binding.origin ? '来源 · ' + binding.origin : '数据联动'}</button>
          </div>
          if (!list || !choices.length && !reading) return literal
          return <div key={key} className="program-route__control">
            {literal}
            <label><span>{fieldLabel(key)}来源</span>
              <select aria-label={fieldLabel(key) + '来源'} disabled={!!draft}
                value={chosen ? choices.indexOf(chosen) : reading ? 'missing' : ''}
                onChange={event => {
                  const linked = event.target.value !== '' && choices[Number(event.target.value)]
                  const cell = linked || chosen
                  if (cell) void write({ kind: 'cell', group: list.key, id: current.id, key, value: cell.value,
                    reading: linked ? cell.reading : undefined })
                }}>
                <option value="" disabled={!!reading && !chosen}>{reading ? '解除关联，保留当前值' : '独立值'}</option>
                {reading && !chosen && <option value="missing" disabled>读数不可用 · {reading.sheet}!{reading.cell}</option>}
                {choices.map((cell, index) => <option key={index} value={index}>{cell.address} · {String(cell.value)}</option>)}
              </select>
            </label>
          </div>
        })}
      </div>}
      {fixed && !sortable && fixed.length > 1
        ? <details className="program-route__links"><summary>固定跳转 · {fixed.length} 个按钮</summary>{fixed}</details>
        : fixed}
      {routes?.conditions.map(({ key, label, value, description, feedback }) => control('condition:' + key, '判断条件 · ' + label, String(value),
        input => input && Number.isFinite(Number(input)) ? { kind: 'condition', key, value: Number(input) } : undefined,
        props => <input {...props} type="number" step="any" />, description && !feedback ? '判断条件 · ' + description : undefined, undefined, feedback))}
    </fieldset>
  </section>
}

export function ProgramStructureEditors({ sources, blocked, onIssue, onPending }: Access & {
  sources: ProgramSection[]; onPending?(pending: boolean): void
}) {
  // A source change can move the whole array or remove the only mappable
  // route. Keep unapplied input outside the controls that disappear with it.
  const [drafts, setDrafts] = useState(() => new Map<string, Draft>())
  useLayoutEffect(() => { onPending?.(drafts.size > 0) }, [onPending, drafts.size])
  const change = (key: string, next?: Draft) => setDrafts(previous => {
    const result = new Map(previous)
    if (next) result.set(key, next)
    else result.delete(key)
    return result
  })
  return <>
    {[...drafts].map(([key, draft]) => sources.some(source => source.key === key && source.html === draft.html)
      ? null : <div key={key} className="program-route program-route__control" role="alert">
        程序已变化，请复制「{draft.label}」的内容并重新选择。
        <textarea readOnly value={draft.value} aria-label="未应用的修改" />
        {Object.entries(draft.feedback ?? {}).map(([key, field]) =>
          <label key={key}>{field.label}<textarea readOnly value={field.value} /></label>)}
        <button type="button" className="secondary-button" onClick={() => change(key)}>放弃这次修改</button>
      </div>)}
    {sources.map(source => <ProgramRouteEditor key={source.key} source={source}
      blocked={blocked || !!onPending && drafts.size > 0 && !drafts.has(source.key)} onIssue={onIssue}
      draft={drafts.get(source.key)} setDraft={next => change(source.key, next)} />)}
  </>
}
