import { useLayoutEffect, useRef, useState, type Ref } from 'react'
import { createPortal } from 'react-dom'
import type { ProjectData } from '../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import { textTarget } from '../../core/v2/guolingLinkageTargets'
import { SvgSourceEditor, type SvgAction } from '../ui/SvgSourceEditor'
import type { GlxBindingSeed } from './GlxBindingsDialog'

type Block = ProjectData['canvas']['blocks'][number]
type Change = { path: string; before?: string; after: string }
export interface SvgEditing {
  onWrite?(changes: Change[], revision: number, operations?: ProjectEditInput['operations']): Promise<void>
  onBindings?(seed: GlxBindingSeed): void
  onBehavior?(): void
  onSave?(): Promise<unknown>
  svgRef?: Ref<{ flush(): Promise<boolean> }>
  onSvgDirty?(dirty: boolean): void
}

function localName(project: ProjectData, path: string) {
  const names = new Set(Object.keys(project.files).map(name => name.toLowerCase()))
  const base = path.slice(0, -4)
  let i = 1
  while (names.has(base.toLowerCase() + '-副本' + i + '.svg')) i++
  return base + '-副本' + i + '.svg'
}

/** Fork in the same directory so relative resources still work. The new SVG,
 * placement and copied live readings are published in a single history entry. */
export function svgEdit(project: ProjectData, block: Block, after: string, separate: boolean) {
  const before = project.files[block.path]
  if (typeof before !== 'string' || block.locked) throw new Error('无法写入当前图形，请检查原件和图层锁。')
  if (!separate && project.canvas.blocks.some(b => b.path === block.path && b.locked))
    throw new Error('共享原件中有锁定的图层，请单独修改此处。')
  const path = separate ? localName(project, block.path) : block.path
  const operations: ProjectEditInput['operations'] = []
  if (separate) operations.push({ op: 'block.update', blockId: block.id, patch: { path } })
  for (const link of project.bindings.links) {
    if (link.to.path !== block.path) continue
    const { field } = link.to
    if (textTarget(path, field, after).current !== textTarget(block.path, field, before).current)
      throw new Error('图层「' + field + '」正与原格联动。请先改原格，或在数据联动中保留当前值并解绑。')
    if (separate) operations.push({ op: 'binding.link', binding: {
      ...link, id: crypto.randomUUID(), to: { ...link.to, path },
    } })
  }
  const changes: Change[] = [{ path, after, ...(!separate && { before }) }]
  return { changes, operations, path }
}

function referencedElsewhere(project: ProjectData, path: string) {
  if (project.deck.background?.image === path || project.deck.pages.some(p => p.path === path || p.background?.image === path)) return true
  const file = path.split('/').pop()!
  return Object.entries(project.files).some(([name, source]) => name !== path && typeof source === 'string' &&
    (source.includes(file) || source.includes(encodeURIComponent(file))))
}

type Props = SvgEditing & {
  project: ProjectData; block: Block; source: string; revision: number
  onClose(): void; onImage(): void
}
export function GlxSvgEditor(props: Props) {
  const { onWrite, onBindings, onBehavior, onClose, onImage, svgRef, onSvgDirty } = props
  const [base] = useState(() => ({ project: props.project, block: props.block, source: props.source, revision: props.revision }))
  const { project, block, source, revision } = base
  const used = project.canvas.blocks.filter(b => b.path === block.path)
  const locked = used.some(b => b.locked)
  const [indirect] = useState(() => referencedElsewhere(project, block.path))
  const [separate, setSeparate] = useState(used.length > 1 || indirect)
  const dialog = useRef<HTMLDialogElement>(null)
  const pending = useRef(false)
  const readings = new Map(project.bindings.links.filter(link => link.to.path === block.path)
    .map(({ from, to }) => [to.field, [from.sheet ?? from.path, from.field].join('!')]))
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  function leave(next: () => void) {
    if (pending.current && !window.confirm('放弃本次尚未应用的图形修改？')) return
    next()
  }
  async function apply(next: string, action?: SvgAction) {
    if (!onWrite) return
    let path = block.path
    if (action?.type === 'bind') {
      if (!Object.keys(project.files).some(p => /\.xlsx$/i.test(p))) throw new Error('请先在工程中加入工作簿，再联动此图层。')
      textTarget(path, action.id, next)
    }
    // A missing id is staged for the binding dialog. Cancelling the link
    // must not leave an unused generated identifier in an imported original.
    const saved = action?.type === 'bind' ? action.beforeId ?? next : next
    if (saved !== source || separate && action?.type === 'bind') {
      const change = svgEdit(project, block, saved, separate)
      await onWrite(change.changes, revision, change.operations)
      path = change.path
    }
    pending.current = false
    onSvgDirty?.(false)
    onClose()
    if (action?.type === 'behavior') onBehavior?.()
    if (action?.type === 'bind') onBindings?.({ targetPath: path, targetField: action.id,
      ...(saved !== next && { staged: { before: saved, after: next } }), pageId: block.pageId, blockId: block.id })
  }
  return createPortal(<dialog ref={dialog} className="glx-svg-dialog" aria-label="编辑图形" data-component-professional-editor=""
    onCancel={e => { e.preventDefault(); leave(onClose) }}
    onPointerDown={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
    <SvgSourceEditor source={source} filename={block.path.split('/').at(-1)}
      onApply={apply} onClose={() => leave(onClose)} onImage={() => leave(onImage)}
      onDirty={value => { pending.current = value; onSvgDirty?.(value) }} flushRef={svgRef} onSave={props.onSave}
      bindings={onBindings ? readings : undefined} behavior={!!onBehavior} separate={separate}
      actionLabel={separate ? '应用到此处' : '更新原件'}
      scope={<label className="svg-scope" title={block.path}>
        <select aria-label="图形修改范围" value={separate ? 'local' : 'source'} onChange={e => setSeparate(e.target.value === 'local')}>
          <option value="local">{block.global ? '此全局放置' : '仅此处'} · 独立副本</option>
          <option value="source" disabled={locked}>修改原件 · {used.length} 处{locked ? '（有图层锁定）' : ''}</option>
        </select>
        {indirect && <small>其他内容也可能引用原件</small>}
      </label>} />
  </dialog>, document.body)
}
