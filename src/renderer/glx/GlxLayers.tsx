import { useMemo, useState, type DragEvent, type ReactNode } from 'react'
import { ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpToLine, ChevronDown, ChevronRight, Copy, Eye, EyeOff,
  Folder, History, Link2, LockKeyhole, LockKeyholeOpen, Pencil, Search, Ungroup, X } from 'lucide-react'
import type { ProjectData } from '../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import { groupPath, moveGroups, placementTree, type PlacementNode } from '../../core/v2/placementGroups'
import { layerKey, moveLayers } from './glxSurfaceGeometry'
import type { InspectorForms } from './useGlxInspectorDrafts'

type Block = ProjectData['canvas']['blocks'][number]
type Operations = ProjectEditInput['operations']
interface Props {
  pageId: string
  blocks: Block[]
  all: Block[]
  chosen: Block[]
  forms: InspectorForms
  readings: Map<string, string | undefined>
  readOnly?: boolean
  visible(id: string): boolean
  numbers: ReadonlyMap<string, number>
  label(block: Block): string
  onPick(ids: string[]): void
  onOpen(path: string): void
}

const layer = (b: Block) => b.global?.layer ?? 'local'
const editable = (b: Block) => !b.hidden && !b.locked
const levels = [['front', '全局前景'], ['local', '本页对象'], ['back', '全局底层']] as const
const arrows = [['front', '置于最前', ArrowUpToLine], ['up', '上移一层', ArrowUp], ['down', '下移一层', ArrowDown], ['back', '置于最后', ArrowDownToLine]] as const

// The list is front to back. Keep the relative order of a dragged selection.
function reorder(blocks: Block[], moved: Block[], target: Block, below: boolean): Operations {
  const scope = blocks.filter(b => layerKey(b) === layerKey(target)).sort((a, b) => a.frame.z - b.frame.z).reverse()
  const moving = new Set(moved)
  const rest = scope.filter(b => !moving.has(b))
  const at = rest.indexOf(target)
  if (at < 0 || scope.length - rest.length !== moving.size) return []
  rest.splice(at + Number(below), 0, ...scope.filter(b => moving.has(b)))
  if (rest.every((item, i) => item === scope[i])) return []
  return rest.reverse().flatMap(({ id, frame }, z) => frame.z === z ? [] :
    [{ op: 'block.move' as const, blockId: id, x: frame.x, y: frame.y, z }])
}

export function GlxLayers({ pageId, blocks, all: canvasBlocks, chosen, forms, readings, readOnly, visible, numbers, label, onPick, onOpen }: Props) {
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('')
  const [folded, setFolded] = useState(new Set<string>())
  const [renaming, rename] = useState<string>()
  const [guide, setGuide] = useState<{ id: string; below: boolean }>()
  const { commit } = forms
  const selected = new Set(chosen.map(b => b.id))
  const movable = chosen.filter(editable)
  const query = search.trim().toLowerCase()
  const { found, matches } = useMemo(() => {
    const found = blocks.filter(b => (!query || [b.path, b.name, ...groupPath(b), label(b), readings.get(b.path)].some(text => text?.toLowerCase().includes(query)))
      && (!filter || (filter === 'hidden' ? b.hidden : filter === 'locked' ? b.locked : b.adjusted)))
    return { found, matches: new Set(found) }
  }, [blocks, query, filter, label, readings])
  const treeNodes = useMemo(() => placementTree(blocks), [blocks])

  function pick(items: Block[], multi = false) {
    const ids = items.filter(b => visible(b.id)).map(b => b.id)
    if (!ids.length) return
    if (!multi) return onPick(ids)
    const next = new Set(selected)
    if (ids.every(id => selected.has(id))) ids.forEach(id => next.delete(id))
    else ids.forEach(id => next.add(id))
    onPick([...next])
  }
  function dragItems(id: string) {
    return selected.has(id) ? movable : blocks.filter(b => b.id === id && editable(b) && visible(b.id))
  }
  function membership(b: Block, path: string[]): Operations {
    const current = groupPath(b)
    if (current.length === path.length && path.every((id, i) => current[i] === id)) return []
    return [{ op: 'block.update', blockId: b.id, patch: {
      groupId: path[0] ?? null, subgroups: path.length > 1 ? path.slice(1) : null,
    } }]
  }
  function moveInto(event: DragEvent, target: Block, path: string[]) {
    event.preventDefault()
    setGuide(undefined)
    const items = dragItems(event.dataTransfer.getData('application/x-glx-layer'))
    if (!items.length || items.some(b => b.pageId !== target.pageId || layer(b) !== layer(target))) return
    // A member can be pulled up to an ancestor. Only a complete folder
    // dropped into itself or its own descendant has no valid destination.
    const moving = new Set(items)
    if (path.length && !blocks.some(b => groupPath(b).includes(path.at(-1)!) && !moving.has(b))) return
    const operations = moveGroups(blocks, items, path).flatMap(({ block, path }) => membership(block, path))
    if (operations.length) void commit(operations)
  }
  function startRename(b: Block) {
    if (!readOnly && !b.locked && visible(b.id)) {
      if (!selected.has(b.id)) pick([b])
      rename(b.id)
    }
  }
  function nameField(b: Block) {
    const key = 'name:' + b.id
    const cancel = () => { forms.discard(key); rename(undefined) }
    return <form className="glx-layer-name" {...forms.bindForm(key, form => forms.put({
      key, label: '图层名', pageId, blockId: b.id, data: new FormData(form),
      prepare(fields, current) {
        const text = String(fields.get('name')).trim()
        const item = current.canvas.blocks.find(v => v.id === b.id)
        if (!text) throw new Error('请输入图层名')
        if (!item || item.locked || item.name !== b.name) throw new Error('原图层已更改，请核对')
        return text === b.name ? [] : [{ op: 'block.update', blockId: b.id, patch: { name: text } }]
      },
      onSaved: () => rename(active => active === b.id ? undefined : active),
    }))}
      onKeyDown={e => { if (e.key === 'Escape' && !e.nativeEvent.isComposing) cancel() }}>
      <input autoFocus aria-label="图层名称" name="name" onFocus={e => e.currentTarget.select()}
        defaultValue={String(forms.drafts.get(key)?.data.get('name') ?? b.name ?? b.path.split('/').pop())} />
      <button type="submit">确定</button><button type="button" onClick={cancel} title="取消改名"><X size={13} /></button>
    </form>
  }
  function row(b: Block) {
    const index = numbers.get(b.id)
    const disabled = !!readOnly || !visible(b.id)
    const name = label(b)
    const reading = readings.get(b.path)
    const below = (e: DragEvent) => e.clientY > e.currentTarget.getBoundingClientRect().top + e.currentTarget.clientHeight / 2
    if (renaming === b.id) return <div key={b.id}>{nameField(b)}</div>
    return <div className="glx-layer" key={b.id} data-layer-id={b.id} data-member={!!b.groupId} data-hidden={!!b.hidden}
      data-drop={guide?.id === b.id ? (guide.below ? 'below' : 'above') : undefined}
      draggable={!disabled && editable(b)}
      onDragStart={event => event.dataTransfer.setData('application/x-glx-layer', b.id)}
      onDragOver={event => {
        if (!disabled && event.dataTransfer.types.includes('application/x-glx-layer')) {
          event.preventDefault()
          const nextBelow = below(event)
          if (guide?.id !== b.id || guide.below !== nextBelow) setGuide({ id: b.id, below: nextBelow })
        }
      }}
      onDragEnd={() => setGuide(undefined)}
      onDrop={event => {
        if (disabled) return
        event.preventDefault()
        setGuide(undefined)
        const items = dragItems(event.dataTransfer.getData('application/x-glx-layer'))
        if (items.length) void commit(reorder(canvasBlocks, items, b, below(event)))
      }}>
      <button type="button" title={b.path} aria-pressed={selected.has(b.id)} disabled={!visible(b.id)}
        onClick={e => pick([b], e.shiftKey || e.ctrlKey || e.metaKey)}
        onKeyDown={e => { if (e.key === 'F2') startRename(b) }} onDoubleClick={() => onOpen(b.path)}>
        {b.shared ? <Link2 size={13} /> : <Copy size={13} />}
        <span onDoubleClick={e => { if (!disabled && !b.locked) { e.stopPropagation(); startRename(b) } }}>{name}
          {reading && <small className="glx-layer-reading" title={reading}>{reading}</small>}
        </span>
        {b.adjusted && <History size={12} aria-hidden />}
      </button>
      <button type="button" title={'重命名图层 ' + index} disabled={disabled || b.locked} onClick={() => startRename(b)}><Pencil size={12} /></button>
      <button type="button" title={(b.locked ? '解锁' : '锁定') + '图层 ' + index} aria-pressed={!!b.locked} disabled={readOnly}
        onClick={() => commit([{ op: 'block.update', blockId: b.id, patch: { locked: !b.locked } }])}>
        {b.locked ? <LockKeyhole size={13} /> : <LockKeyholeOpen size={13} />}</button>
      <button type="button" title={(b.hidden ? '编辑时显示' : '仅编辑时隐藏') + '图层 ' + index} aria-pressed={!!b.hidden} disabled={readOnly}
        onClick={() => commit([{ op: 'block.update', blockId: b.id, patch: { hidden: !b.hidden } }])}>
        {b.hidden ? <EyeOff size={14} /> : <Eye size={14} />}</button>
    </div>
  }
  function tree(node: PlacementNode): ReactNode {
    if ('id' in node) return matches.has(node) ? row(node) : null
    const { key, members: all, path } = node
    if (!all.some(b => matches.has(b))) return null
    const groupId = path.at(-1)!
    const name = /^[0-9a-f]{8}-/i.test(groupId) ? '编组 ' + node.index : groupId
    const closed = folded.has(key) && !search && !filter
    return <div key={key} style={path.length > 1 ? { marginLeft: 12 } : undefined}>
      <div className="glx-layer glx-layer-folder" draggable={!readOnly && all.every(b => editable(b) && visible(b.id))}
        onDragStart={event => {
          pick(all)
          event.dataTransfer.setData('application/x-glx-layer', all[0].id)
        }} onDragOver={e => e.preventDefault()} onDrop={event => !readOnly && moveInto(event, all[0], path)}>
        <button type="button" title={(closed ? '展开' : '收起') + name} aria-expanded={!closed}
          onClick={() => { const next = new Set(folded); if (closed) next.delete(key); else next.add(key); setFolded(next) }}>
          {closed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}</button>
        <button type="button" aria-pressed={all.every(z => selected.has(z.id))} onClick={e => pick(all, e.shiftKey || e.metaKey || e.ctrlKey)}>
          <Folder size={13} /><span>{name} · {all.length}</span></button>
        <button type="button" title={'解散' + name} disabled={readOnly || all.some(z => z.locked)}
          onClick={() => commit([{ op: 'block.ungroup', groupId, pageId }])}><Ungroup size={13} /></button>
      </div>
      {!closed && node.children.map(tree)}
    </div>
  }

  if (!blocks.length) return <p>{readOnly ? '本页暂无图层。' : '点“插入”添加文字，点“插图”选图。'}</p>
  return <>
    <div className="glx-layer-search"><Search size={13} />
      <input type="search" placeholder="图层或原件" aria-label="搜索图层" value={search} onChange={e => setSearch(e.currentTarget.value)} />
      <select aria-label="筛选图层" value={filter} onChange={e => setFilter(e.currentTarget.value)}>
        <option value="">全部</option><option value="hidden">已隐藏</option><option value="locked">已锁定</option><option value="adjusted">已调整</option>
      </select>
    </div>
    <div className="glx-layer-tree">
      {levels.map(([scope, title]) => {
        const items = found.filter(b => layer(b) === scope)
        if (!items.length) return null
        return <div key={scope} role="group" aria-label={title}>
          <small title="拖到这里移出编组，保留子组" onDragOver={event => event.preventDefault()}
            onDrop={event => !readOnly && moveInto(event,items[0],[])}>{title}　{items.length}</small>
          {treeNodes.filter(node => layer('id' in node ? node : node.members[0]) === scope).map(tree)}
        </div>
      })}
      {!found.length && <p>没有匹配项。</p>}
    </div>
    <div className="glx-layer-tools">
      {arrows.map(([dir, name, Icon]) => <button type="button" key={dir} disabled={readOnly || !movable.length}
        title={name} onClick={() => commit(moveLayers(canvasBlocks, movable, dir, blocks))}><Icon size={14} /></button>)}
      <span />
      <button type="button" disabled={readOnly || !chosen.length}
        onClick={() => commit(chosen.map(b => ({ op: 'block.update', blockId: b.id, patch: { locked: chosen.some(z => !z.locked) } })))}>
        {chosen.length && chosen.every(z => z.locked) ? '解锁' : '锁定'}</button>
      <button type="button" disabled={readOnly || !chosen.length} title="只影响编辑时的画布"
        onClick={() => commit(chosen.map(b => ({ op: 'block.update', blockId: b.id, patch: { hidden: chosen.some(z => !z.hidden) } })))}>
        {chosen.length && chosen.every(z => z.hidden) ? '显示' : '隐藏'}</button>
    </div>
    {movable.some(b => b.groupId) && <button type="button" disabled={readOnly}
      onClick={() => commit(movable.flatMap(b => membership(b, groupPath(b).slice(0, -1))))}>
      所选成员移出组</button>}
  </>
}
