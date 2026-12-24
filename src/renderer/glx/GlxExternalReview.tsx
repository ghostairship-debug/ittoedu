import { DismissibleError } from '../ui/DismissibleError'
import { useState } from 'react'
import { ArrowLeft, Check, RotateCw } from 'lucide-react'
import type {
  GlxExternalDecision as Decision, GlxExternalItem as Item, GlxExternalReview as Review,
} from '../../shared/workbench/glxExternal'
import { SourceCodeDiff } from '../lessonWorkspace/view/WorkspaceSourceDiff'
import { isSourcePath } from '../../core/v2/projectPaths'
import { useGlxAiFocus } from './useGlxAiFocus'

type Choice = Decision['choice']
const labels = { local: '保留当前稿', returned: '采用外改', merged: '合并', copy: '另留副本', defer: '暂缓' }
const kinds = { added: '新增', deleted: '删除', renamed: '改名', changed: '修改', conflict: '冲突', missing: '目标失联' }
const conflict = (item: Item) => item.kind === 'conflict' || item.kind === 'missing'
const caption = (item: Item, choice: Choice, material?: boolean) => choice === 'returned' && item.kind === 'missing' ? '恢复到原位置'
  : choice === 'returned' && item.kind === 'deleted' ? '接受删除'
  : choice === 'returned' && material ? '采用来源更新'
  : choice === 'merged' && conflict(item) ? '只合并无冲突部分' : labels[choice]
function initial(item: Item): Decision {
  const choice = conflict(item) && item.choices.includes('defer') ? 'defer' : item.suggested
  return { id: item.id, choice }
}

function Compare({ item, material, pin }: { item: Item; material?: boolean; pin?: boolean }) {
  const { local, returned, base, merged } = item
  const incoming = pin ? '关联时版本' : material ? '来源当前稿' : '外改稿'
  const [showDiff, setShowDiff] = useState(() => Math.max(local?.length ?? 0, returned?.length ?? 0) > 400)
  return <>
    {!item.binary && local !== undefined && returned !== undefined && local !== returned && <details open={showDiff}
      onToggle={e => setShowDiff(e.currentTarget.open)}>
      <summary>逐行比较当前稿和{incoming}</summary>
      {showDiff && <SourceCodeDiff path={item.path} beforeName="当前稿" afterName={incoming} before={local} after={returned} />}
    </details>}
    <div className="glx-external-pair">
      <div><strong>当前稿</strong><pre>{local ?? (item.kind === 'added' || item.kind === 'missing' ? '当前无此项' : '无文本预览')}</pre></div>
      <div><strong>{incoming}</strong><pre>{returned ?? (item.kind === 'deleted' ? '来源已删除' : '无文本预览')}</pre></div>
    </div>
    {base !== undefined && <details><summary>查看基稿</summary><pre>{base}</pre></details>}
    {merged !== undefined && <details open={!conflict(item)}><summary>合并预览</summary><pre>{merged}</pre></details>}
  </>
}

interface Props {
  review: Review; busy: boolean; stale: boolean; error: string; message: string; material?: boolean
  onBack(): void; onRecover(): void; onApply(decisions: Decision[]): void
  onReference(action: () => Promise<void>): void
}

/** Only the main process owns the three source versions. All decisions in
 * this view refer to one immutable review, including hidden search results. */
export function GlxExternalReview({ review, busy, stale, error, message, material, onBack, onRecover, onApply, onReference }: Props) {
  const { items, dependencies } = review
  const [selected, select] = useState(() => (items.find(conflict) ?? items[0])?.id)
  const [changes, update] = useState(() => new Map(items.map(item => [item.id, initial(item)])))
  const [query, search] = useState('')
  const [attention, focus] = useState(false)
  const decisions = [...changes.values()]
  // A document can contain several Office fields. The service applies a file
  // atomically, so a deferred field also holds its siblings.
  const deferred = items.filter(entry => changes.get(entry.id)?.choice === 'defer')
  const held = new Set(deferred.map(entry => entry.path))
  const pending = items.filter(entry => held.has(entry.path)).length
  const invalid = decisions.find(d => d.choice === 'copy' && d.path && !isSourcePath(d.path))
  const needle = query.toLocaleLowerCase().trim()
  const visible = items.filter(item => (!attention || conflict(item) || changes.get(item.id)?.choice === 'defer') &&
    (!needle || [item.path, item.previousPath, item.field, item.base, item.local, item.returned, item.reason]
      .some(text => text?.toLocaleLowerCase().includes(needle))))
  const item = visible.find(entry => entry.id === selected) ?? visible[0]
  const decision = item && changes.get(item.id)
  const addReference = useGlxAiFocus(item && isSourcePath(item.path) ? {
    kind: 'external', path: item.path, label: kinds[item.kind], sessionId: review.sessionId, pending,
  } : undefined)
  function change(choice: Choice, path?: string) {
    update(current => new Map(current).set(item.id, { id: item.id, choice, ...(path && { path }) }))
  }
  return <>
    <div className="glx-external-body">
      <aside aria-label="外改差异">
        <button disabled={busy} onClick={onBack}><span><ArrowLeft size={14} /> 返回来源与外改</span></button>
        <input type="search" aria-label="搜差异与未合回手改" placeholder="搜文件、字段或手改内容" value={query}
          onChange={e => search(e.target.value)} />
        <button aria-pressed={attention} onClick={() => focus(!attention)}>只看冲突和暂缓项</button>
        {visible.map(entry => <button key={entry.id} aria-pressed={item === entry} onClick={() => select(entry.id)}>
          <span>{entry.path}{entry.field && ' · ' + entry.field}</span>
          <small className={conflict(entry) ? 'glx-external-warning' : undefined}>
            {kinds[entry.kind]} · {held.has(entry.path) && changes.get(entry.id)?.choice !== 'defer'
              ? '随文件暂缓' : caption(entry, changes.get(entry.id)!.choice, material)}
          </small>
        </button>)}
      </aside>
      <article key={item?.id} aria-label="对照版本">
        {message && <p role="status">{message}</p>}
        {!!dependencies.length && <details><summary>涉及的依赖 · {dependencies.length}</summary>
          <pre>{dependencies.join('\n')}</pre></details>}
        {item && decision ? <>
          <div className="glx-external-row">
            <h3 className="glx-external-grow">{item.previousPath && item.previousPath + ' → '}{item.path}</h3>
            {isSourcePath(item.path) && <button disabled={busy} onClick={() => onReference(addReference)}>引用到助手</button>}
          </div>
          {item.field && <strong>{item.field}</strong>}
          {item.reason && <p className={conflict(item) ? 'glx-external-warning' : undefined}>{item.reason}</p>}
          {held.has(item.path) && items.some(other => other !== item && other.path === item.path) &&
            <p>这个文件还有暂缓项，解决后才能一起合回。</p>}
          <div className="glx-external-row" role="group" aria-label="处理当前差异">
            {item.choices.map(choice => <button key={choice} disabled={busy || stale}
              aria-pressed={decision.choice === choice} onClick={() => change(choice)}>
              <Check size={14} aria-hidden style={{ visibility: decision.choice === choice ? 'visible' : 'hidden' }} />
              {review.pin && choice === 'returned' ? '采用关联时版本' : caption(item, choice, material)}
            </button>)}
          </div>
          {decision.choice === 'copy' && <label>新副本在工程内的位置
            <input disabled={busy || stale} value={decision.path ?? ''} placeholder="留空则自动命名，也可以填写新的相对路径"
              onChange={event => change('copy', event.target.value)} />
          </label>}
          <Compare item={item} material={material} pin={review.pin} />
        </> : <p>{items.length ? '没有匹配的差异。' : '没有需要合回的改动。'}</p>}
      </article>
    </div>
    <footer>
      <div className="glx-external-grow">
        <DismissibleError message={error} />
        {stale ? <span role="alert">当前稿已变化，请重新核对后再选用。</span>
          : invalid ? <button onClick={() => { search(''); focus(false); select(invalid.id) }}>修改无效的副本路径</button>
          : <span>共 {items.length} 项 · 暂缓 {pending} 项{visible.length !== items.length && ' · 含未显示项'}</span>}
      </div>
      <button disabled={busy} onClick={onBack}>{review.pin ? '取消固定' : '暂不合回'}</button>
      {stale ? <button className="primary-button" disabled={busy} onClick={onRecover}><RotateCw size={14}/>重新核对</button>
        : <button className="primary-button" disabled={busy || !!invalid || decisions.length === pending}
          onClick={() => onApply(decisions)}><Check size={14}/>{review.pin ? '确认固定并暂停跟随' : '确认处理 ' + (items.length - pending) + ' 项'}</button>}
    </footer>
  </>
}
