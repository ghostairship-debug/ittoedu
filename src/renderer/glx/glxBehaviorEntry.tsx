import { useMemo, useState } from 'react'
import { Play, Plus, Square } from 'lucide-react'
import { flattenHtmlSourceNodes, type HtmlSourceNode } from '../../shared/html/htmlSourceStructure'
import { motionFrames, motionRule, type Accent } from './glxBehaviorMotion'
import { gestureView, writeGestureDraft, type GestureView } from './glxGestureDraft'
import { useTimelinePreview, type TimelineSample } from './glxTimelinePreview'
import type { EditorHit } from './glxSourceEditing'

type Range = 'object' | 'stagger' | 'together'
type Row = { key: string; path: EditorHit['path']; imageIndex?: number }
const paragraph = (node: HtmlSourceNode) => node.name === 'p' || node.name === 'li'
const delayAt = (range: Range, index: number) => range === 'stagger' ? +(index * .45).toFixed(3) : 0

// Resolve real paragraphs and list items in the selected container. A selection
// in a single paragraph also offers its siblings, without splitting user text.
function targets(view: GestureView) {
  const current = view.available.get(view.key ?? '')?.node
  if (!current) return
  const keys = new Map(view.entries.map(e => [e.node, e.key]))
  const paths = new Map<HtmlSourceNode, EditorHit['path']>()
  const parents = new Map<HtmlSourceNode, HtmlSourceNode>()
  function walk(nodes: HtmlSourceNode[], parent?: HtmlSourceNode) {
    nodes.filter(node => node.kind !== 'text').forEach((node, index) => {
      if (parent) parents.set(node, parent)
      paths.set(node, [...(parent ? paths.get(parent)! : []), { name: node.name, index,
        id: node.attributes.id ?? '', className: node.attributes.class ?? '' }])
      walk(node.children, node)
    })
  }
  walk(view.tree.roots)
  const row = (node: HtmlSourceNode): Row => ({ key: keys.get(node)!, path: paths.get(node)!,
    imageIndex: node.name === 'img' ? view.hit?.imageIndex : undefined })
  const children = (node: HtmlSourceNode): HtmlSourceNode[] => paragraph(node) ? [node] : node.children.flatMap(children)
  const items = (paragraph(current) ? parents.get(current)?.children.filter(paragraph) : children(current)) ?? []
  const paragraphs = items.length > 1 && items.every(node => keys.has(node)) ? items.map(row) : []
  return { object: row(current), paragraphs }
}

// Use the ordinary "enter page" gesture so a hidden, preloaded offline frame
// starts on actual arrival. Each effect is independent editable CSS.
function compose(view: GestureView, rows: Row[], range: Range, accent: Accent) {
  const css: string[] = []
  let counter = 1
  const actions = rows.map(({ key }, index) => {
    while (view.source.includes('enterAction' + counter)) counter++
    const target = 'enterAction' + counter++
    css.push(`.${target} { animation: ${target} 0.45s ease-in-out ${delayAt(range, index)}s backwards; }`,
      motionRule(target, [[accent]]))
    return { kind: 'animate' as const, target, element: key === view.key ? undefined : key, parallel: index > 0 }
  })
  const next = writeGestureDraft(view, { selector: view.key!, trigger: { kind: 'enter' }, branches: [{ actions }] })
  const all = flattenHtmlSourceNodes(view.tree.roots)
  const at = all.find(n => n.name === 'head')?.contentSpan?.to ?? all.find(n => n.name === 'body')?.address?.from ?? next.source.length
  const source = next.source.slice(0, at) + '<style>\n' + css.join('\n') + '\n</style>' + next.source.slice(at)
  return { source, hit: next.hit }
}

type Props = {
  source: string; hit: EditorHit; disabled: boolean
  getFrame?(): HTMLIFrameElement | null | undefined
  onApply(create: () => { source: string; hit?: EditorHit }): void
  onError(message: string): void
}
function EntryControls({ source, hit, getFrame, disabled, onApply, onError }: Props) {
  const [accent, choose] = useState<Accent>('淡入')
  const [range, group] = useState<Range>('object')
  const view = useMemo(() => gestureView(source, hit), [source, hit])
  const available = useMemo(() => targets(view), [view])
  const scope = available?.paragraphs.length ? range : 'object'
  const rows = useMemo(() => !available ? [] : scope === 'object' ? [available.object] : available.paragraphs, [available, scope])
  const samples = useMemo<TimelineSample[]>(() => rows.map(({ path, imageIndex }, index) => ({
    path, imageIndex, frames: motionFrames([[accent]]), kind: 'animation', duration: .45, delay: delayAt(scope, index),
    fill: 'backwards', easing: 'ease-in-out', direction: 'normal', iterations: 1,
  })), [rows, scope, accent])
  const preview = useTimelinePreview(samples, getFrame, .45 + (samples.at(-1)?.delay ?? 0), onError)
  if (!available) return <small>请在源码中确认对象位置。</small>
  if (view.all.some(g => g.selector === view.key && g.trigger.kind === 'enter'))
    return <small>已设置进入页面动作。打开时间轴调整动画，或在手势与条件中修改触发。</small>
  return <>
    {!!available.paragraphs.length && <select aria-label="入场范围" value={scope} disabled={disabled}
      onChange={e => group(e.currentTarget.value as Range)}>
      <option value="object">整个对象</option>
      <option value="stagger">逐段进入 · {available.paragraphs.length} 段</option>
      <option value="together">各段同时 · {available.paragraphs.length} 段</option>
    </select>}
    <div className="glx-motion-row">
      <select aria-label="入场效果" value={accent} onChange={e => choose(e.currentTarget.value as Accent)} disabled={disabled}>
        {['淡入', '浮起', '轻摆', '强调'].map(name => <option key={name}>{name}</option>)}
      </select>
      {preview.available && <button type="button" disabled={disabled} aria-label={preview.running ? '停止入场预演' : '预演入场'}
        title="预演入场，不执行互动" onClick={() => preview.running ? preview.stop() : preview.play()}>
        {preview.running ? <Square/> : <Play/>}</button>}
      <button type="button" disabled={disabled} onClick={() => {
        preview.stop()
        onApply(() => compose(view, rows, scope, accent))
      }}><Plus/>添加入场</button>
    </div>
  </>
}

export function GlxBehaviorEntry(props: Props) {
  const [open, expand] = useState(false)
  return <details className="glx-behavior-entry" open={open} onToggle={e => expand(e.currentTarget.open)}>
    <summary>进入页面 · 对象与段落</summary>
    {open && <EntryControls {...props}/>}
  </details>
}
