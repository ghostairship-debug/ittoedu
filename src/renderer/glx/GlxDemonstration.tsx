import { DismissibleError } from '../ui/DismissibleError'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ProjectData } from '../../core/v2/guolingProject'
import { inspectHtmlSource, type HtmlSourceNode } from '../../shared/html/htmlSourceStructure'
import { documentSourceReplacement } from '../../shared/document/sourceMerge'
import type { DocumentSnapshot } from '../../shared/workbench/document'
import { captureSelection, workbenchSelection } from '../workbench/SelectionContextController'

export interface StyleExample { path: string; before: string; after: string; pageId: string; blockId?: string }
const labels = { x: '横坐标', y: '纵坐标', w: '宽度', h: '高度' }
const properties = ['font-family', 'font-size', 'font-weight', 'font-style', 'color', 'background-color',
  'text-align', 'line-height', 'letter-spacing', 'padding', 'margin', 'gap', 'translate', 'rotate', 'scale', 'transform', 'opacity']

function movement(axis: keyof typeof labels, from: number, to: number) {
  const delta = to - from
  const direction = { x: delta > 0 ? '右移' : '左移', y: delta > 0 ? '下移' : '上移',
    w: delta > 0 ? '加宽' : '缩窄', h: delta > 0 ? '增高' : '降低' }
  const px = (n: number) => Number(n.toFixed(2))
  return direction[axis] + ' ' + px(Math.abs(delta)) + ' px（' + labels[axis] + ' ' + px(from) + ' → ' + px(to) + '）'
}

// Compare only authored declarations. A computed value could have come from another rule or media query.
function styles(source: string, from: number, to: number) {
  const tree = inspectHtmlSource(source)
  const rows: [string, string][] = []
  const rules = new Map<string, number>()
  for (const rule of tree.rules) {
    const key = [...rule.context, rule.selector].join(' ')
    const n = (rules.get(key) ?? 0) + 1
    rules.set(key, n)
    if (rule.address.from < to && rule.address.to > from) rows.push([key + (n === 1 ? '' : ' · ' + n), rule.declarations])
  }
  // Offsets shift when a range becomes a span. Identify siblings within
  // their parent so a longer declaration does not enlist the rest of the page.
  function collect(nodes: HtmlSourceNode[], parent = '') {
    const counts = new Map<string, number>()
    for (const node of nodes) {
      if (node.kind !== 'element') continue
      const n = (counts.get(node.name) ?? 0) + 1
      counts.set(node.name, n)
      const target = node.attributes.id ? node.name + '#' + node.attributes.id :
        parent + node.name + ':nth-of-type(' + n + ')'
      if (node.attributes.style && node.address && node.address.from < to && (node.contentSpan?.from ?? node.address.to) > from)
        rows.push([target, node.attributes.style])
      collect(node.children, target + ' > ')
    }
  }
  collect(tree.roots)
  const result = new Map<string, string>()
  const probe = document.createElement('span')
  for (const [selector, text] of rows) {
    probe.style.cssText = text!
    for (const field of properties) {
      const value = probe.style.getPropertyValue(field)
      if (value) result.set(selector + ' / ' + field, value)
    }
  }
  return result
}

export function styleDifferences({ before, after }: StyleExample) {
  const change = documentSourceReplacement(before, after)
  if (!change) return []
  const prior = styles(before, change.from, change.to)
  return [...styles(after, change.from, change.from + change.text.length)].filter(([key, value]) => value !== prior.get(key))
    .map(([key, value]) => key + '　' + (prior.get(key) ?? '未指定') + ' → ' + value)
}

export function GlxDemonstration({ snapshot, project, pageId, id, example, onClose }: {
  snapshot: DocumentSnapshot; project: ProjectData; pageId: string; id?: string; example?: StyleExample; onClose(): void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const origin = project.canvas.blocks.find(item => item.id === id)
  const initial = useRef(snapshot.revision)
  const [issue, warn] = useState('')
  const [error, setError] = useState('')
  const [busy, submitting] = useState(false)
  useEffect(() => { ref.current?.showModal() }, [])
  const changes = useMemo(() => {
    if (example) return styleDifferences(example)
    if (!origin?.adjusted) return []
    const prior = origin.adjusted
    return (Object.keys(prior) as (keyof typeof labels)[]).map(key => movement(key, prior[key]!, origin.frame[key]))
  }, [origin, example])
  const source = origin?.name ?? origin?.path ?? example?.path
  async function add(data: FormData) {
    setError('')
    const destination = data.getAll('page').map(String)
    const fields = data.getAll('change').map(String)
    if (!fields.length || !destination.length) return warn('请选取示范的属性和应用页面。')
    if (initial.current !== snapshot.revision) return warn('示范后原稿已更改，请重新选择。')
    warn('')
    submitting(true)
    const label = '手改示范 · ' + source
    try {
      const targets = destination.map(surfaceId => ({ kind: 'course-surface' as const, surfaceId }))
      const where = project.deck.pages.filter(p => destination.includes(p.id)).map(p => p.title + '（' + p.id + '）')
      const description = String(data.get('description') ?? '').trim() || '同类对象'
      const selection = captureSelection(snapshot, targets, label)
      await workbenchSelection.addToDraft(selection,
        `请参照我在 ${pageId} 的 ${source}${id ? '（' + id + '）' : ''} 所做的调整，将${fields.join('、')}应用到${where.join('、')}的${description}。保留示范、其他属性和已有手改。跳过锁定项，列出修改处和无法确定的地方。`)
      ref.current?.close()
    } catch (e) { setError(e instanceof Error ? e.message : '暂时无法加入草稿。'); submitting(false) }
  }
  return <dialog ref={ref} aria-label="手改示范" className="glx-example" onClose={onClose}>
    <form onSubmit={event => { event.preventDefault(); void add(new FormData(event.currentTarget)) }}>
      <h3>用这次调整作示范</h3>
      <p>{source}</p>
      {changes.length ? <fieldset><legend>沿用哪些调整</legend>
        {changes.map(value => <label key={value}><input type="checkbox" name="change" defaultChecked value={value} />{value}</label>)}
      </fieldset> : <p>这次改动没有可单独复用的样式，可在助手中直接描述。</p>}
      <fieldset><legend>应用到</legend>
        {project.deck.pages.map(p => <label key={p.id}><input type="checkbox" name="page" value={p.id}
          defaultChecked={p.id !== pageId || project.deck.pages.length === 1} />{p.title}</label>)}
      </fieldset>
      <input name="description" aria-label="同类对象" placeholder="同类对象，如每页第一行的标题" />
      {issue && <p role="alert">{issue}</p>}
      <DismissibleError message={error} onDismiss={() => setError('')} />
      <footer><button type="button" onClick={() => ref.current?.close()}>取消</button>
        <button disabled={!changes.length || busy}>加入 AI 草稿</button></footer>
    </form>
  </dialog>
}
