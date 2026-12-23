import { DismissibleError } from '../../ui/DismissibleError'
import { useMemo, useState } from 'react'
import { officeSourceLabel, type OfficeField } from '../../../shared/workbench/officeFields'
import type { WorkspaceOfficeLinksRequest } from '../../../shared/workbench/workspaceOfficeLinks'

type BatchAction = Extract<WorkspaceOfficeLinksRequest['request'], { action: 'refresh' | 'unlinkMany' }>

export function OfficeFieldBatchPanel({ fields, labels, waiting, review, restored, busy, disabled, error, run, back }: {
  fields: OfficeField[]; labels: ReadonlyMap<string, string>; waiting: ReadonlySet<string>; review: string[]
  restored: boolean; busy: boolean; disabled: boolean; error: string
  run(request: BatchAction): void; back(): void
}) {
  const [selected, setSelected] = useState(() => new Set<string>())
  const groups = useMemo(() => {
    const sources = new Map<string, OfficeField[]>()
    for (const field of fields) {
      const path = field.source.path
      const group = sources.get(path)
      if (group) group.push(field)
      else sources.set(path, [field])
    }
    return [...sources]
  }, [fields])
  const pending = new Set(review)
  const chosen = fields.filter(field => selected.has(field.id))
  const refreshable = chosen.filter(field => field.source.mode !== 'pinned' && !waiting.has(field.id) && !field.conflict)
  const locked = busy || disabled
  function toggle(items: OfficeField[], checked: boolean) {
    setSelected(previous => {
      const next = new Set(previous)
      for (const { id } of items) {
        if (checked) next.add(id)
        else next.delete(id)
      }
      return next
    })
  }
  return <>
    <p>{restored ? '历史副本只能断开关联。' : '按来源文件全选，也可以逐处勾选。'}断开后保留当前文字，整次操作可以一次撤销。</p>
    <section className="office-field-dialog__body office-field-batch" aria-label="批量管理">
      {groups.map(([path, group]) => {
        const count = group.filter(field => selected.has(field.id)).length
        return <div role="group" aria-label={path} key={path}>
          <label className="office-field-batch__source">
            <input type="checkbox" disabled={locked} aria-label={'全选 ' + path + ' 的 ' + group.length + ' 处关联'}
              ref={input => { if (input) input.indeterminate = count > 0 && count < group.length }}
              checked={count === group.length} onChange={event => toggle(group, event.currentTarget.checked)} />
            <strong>{path}</strong>
            <span>全选 {group.length} 处</span>
          </label>
          {group.map(field => {
            const { id, source, value } = field
            const mode = source.mode === 'pinned' ? '固定版本 · ' + source.commit?.slice(0, 8)
              : source.mode === 'live' ? '实时跟随' : '手动刷新'
            return <label key={id}>
              <input type="checkbox" checked={selected.has(id)} disabled={locked}
                onChange={event => toggle([field], event.currentTarget.checked)} />
              <span>
                <strong>{officeSourceLabel(source)}</strong> · {value || '空值'}
                <small>{labels.get(field.paragraphId)}{field.conflict && ' · 已手改'}
                  {waiting.has(id) ? ' · 来源已移动' : pending.has(id) && ' · 待核对'}</small>
              </span>
              <small>{mode}</small>
            </label>
          })}
        </div>
      })}
    </section>
    <p role="status">已选 {chosen.length} 处，共 {fields.length} 处。
      {!restored && chosen.length > refreshable.length &&
        <>固定版本、来源已移动或已手改的 {chosen.length - refreshable.length} 处不参与刷新。</>}
    </p>
    <DismissibleError message={error} />
    <footer>
      <button type="button" disabled={busy} onClick={back}>返回</button>
      {!restored && <button type="button" disabled={locked || !refreshable.length}
        onClick={() => run({ action: 'refresh', fieldIds: refreshable.map(field => field.id) })}>
        {refreshable.length ? '刷新 ' + refreshable.length + ' 处' : '刷新所选'}
      </button>}
      <button type="button" disabled={locked || !chosen.length}
        onClick={() => run({ action: 'unlinkMany', fieldIds: chosen.map(field => field.id) })}>
        {chosen.length ? '断开 ' + chosen.length + ' 处并保留文字' : '断开所选并保留文字'}
      </button>
    </footer>
  </>
}
