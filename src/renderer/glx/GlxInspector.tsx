import { useEffect, useState, type FormEvent } from 'react'
import { ArrowDown, ArrowUp, Check, Copy, FilePenLine, Focus, Layers, Link2, Pencil, Plus, Trash2, X, type LucideIcon } from 'lucide-react'
import type { ProjectData } from '../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import { copyPath } from './glxCopyPath'
import './GlxInspector.css'

type Block = ProjectData['canvas']['blocks'][number]
type Camera = ProjectData['canvas']['cameras'][number]
type Scene = ProjectData['canvas']['states'][number]
type Rect = Omit<Block['frame'], 'z'>
type Operations = ProjectEditInput['operations']

export interface GlxInspectorProps {
  project: ProjectData
  pageId: string
  readOnly?: boolean
  selected: string[]
  onSelect(ids: string[]): void
  onEdit(operations: Operations): Promise<void>
  onOpen(path: string): void
  cameraId?: string
  stateId?: string
  onCamera(id?: string): void
  onState(id?: string): void
  onError(message: string): void
}

function RectFields({ rect, label }: { rect: Rect; label: string }) {
  return <div className="glx-inspector__rect">
    {([['x', 'X'], ['y', 'Y'], ['w', '宽'], ['h', '高']] as const).map(([key, name]) =>
      <label key={key}>{name}<input name={key} type="number" step="any" required aria-label={label + name}
        defaultValue={rect[key]} /></label>)}
  </div>
}

function readRect(data: FormData): Rect {
  return { x: Number(data.get('x')), y: Number(data.get('y')), w: Number(data.get('w')), h: Number(data.get('h')) }
}

function selectionBounds(items: Block[], page: { width: number; height: number }): Rect {
  if (!items.length) return { x: 0, y: 0, w: page.width, h: page.height }
  const x = Math.min(...items.map(b => b.frame.x)), y = Math.min(...items.map(b => b.frame.y))
  return { x, y, w: Math.max(...items.map(b => b.frame.x + b.frame.w)) - x,
    h: Math.max(...items.map(b => b.frame.y + b.frame.h)) - y }
}

type Edit = { kind: 'camera'; item?: Camera } | { kind: 'state'; item?: Scene }

export function GlxInspector(props: GlxInspectorProps) {
  return <InspectorPage key={props.pageId} {...props} />
}

function InspectorPage({ project, pageId, readOnly, selected, onSelect, onEdit, onOpen, cameraId, stateId,
  onCamera, onState, onError }: GlxInspectorProps) {
  const { deck, canvas, manifest, files } = project
  const page = deck.pages.find(p => p.id === pageId)
  const blocks = canvas.blocks.filter(b => b.pageId === pageId).sort((a, b) => b.frame.z - a.frame.z)
  const cameras = canvas.cameras.filter(c => c.pageId === pageId)
  const states = canvas.states.filter(s => s.pageId === pageId)
  const state = states.find(s => s.id === stateId)
  const visible = (id: string) => !state?.visibleBlockIds || state.visibleBlockIds.includes(id)
  const chosen = blocks.filter(b => selected.includes(b.id) && visible(b.id))
  const single = chosen.length === 1 ? chosen[0] : undefined
  const sources = [...Object.keys(files), ...manifest.media ?? []]
  const [picked, setPicked] = useState<string>()
  const [editing, setEditing] = useState<Edit>()
  const [target, setTarget] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => setPicked(undefined), [single?.id])
  if (!page) return null
  const { width, height } = page
  const source = picked && sources.includes(picked) ? picked : single?.path ?? page.path
  const owner = canvas.blocks.find(b => b.path === source)
  const placeable = owner?.shared !== false && (manifest.media?.includes(source) ||
    /\.(?:html?|docx|pptx|xlsx|md|markdown|txt|jpe?g|gif|png|webp|avif|svg)$/i.test(source))
  const label = (b: Block) => (blocks.indexOf(b) + 1) + ' · ' + b.path.split('/').pop()
  const currentCamera = cameras.find(c => c.id === cameraId)

  function icon(Icon: LucideIcon, label: string, click: () => void) {
    return <button type="button" title={label} aria-label={label} disabled={readOnly} onClick={click}><Icon size={14} /></button>
  }

  async function commit(operations: Operations, after?: () => void) {
    if (busy || !operations.length) return
    setBusy(true)
    try {
      await onEdit(operations)
      setEditing(undefined)
      after?.()
    } catch (error) { onError(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }

  function place(path: string, original?: Block, independent = false) {
    const id = crypto.randomUUID()
    const w = original?.frame.w ?? Math.min(width * .7, 640)
    const h = original?.frame.h ?? Math.min(height * .7, /\.(?:mp3|m4a|wav|ogg)$/i.test(path) ? 54 : 360)
    const offset = (x: number, limit: number) => Math.max(0, Math.min(limit, x + 24 > limit ? x - 24 : x + 24))
    const x = original ? offset(original.frame.x, width - w) : (width - w) / 2
    const y = original ? offset(original.frame.y, height - h) : (height - h) / 2
    const z = Math.max(0, blocks[0]?.frame.z ?? 0) + 1
    const operations: Operations = independent && original ? [
      { op: 'block.duplicate', blockId: original.id, newBlockId: id, copyPath: copyPath(project, path) },
      { op: 'block.move', blockId: id, x, y, z },
    ] : [{ op: 'block.place', block: { id, pageId, path, frame: { x, y, w, h, z }, shared: true,
      ...(original?.captions && { captions: original.captions }), ...(original?.clip && { clip: original.clip }) } }]
    const shown = state ?? states.find(s => s.initial)
    if (shown?.visibleBlockIds) operations.push({ op: 'state.update', stateId: shown.id,
      patch: { visibleBlockIds: [...shown.visibleBlockIds, id] } })
    void commit(operations, () => { setPicked(undefined); onCamera(); onSelect([id]) })
  }

  function updateRect(event: FormEvent<HTMLFormElement>, block: Block) {
    event.preventDefault()
    const { x, y, w, h } = readRect(new FormData(event.currentTarget))
    if (w <= 0 || h <= 0) return onError('对象宽高必须大于零')
    const operations: Operations = []
    if (block.frame.x !== x || block.frame.y !== y) operations.push({ op: 'block.move', blockId: block.id, x, y })
    if (block.frame.w !== w || block.frame.h !== h) operations.push({ op: 'block.resize', blockId: block.id, w, h })
    void commit(operations)
  }

  function trim(event: FormEvent<HTMLFormElement>, block: Block) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const start = Number(fields.get('start'))
    const end = fields.get('end') ? Number(fields.get('end')) : undefined
    if (end !== undefined && end <= start) return onError('出点须晚于入点')
    void commit([{ op: 'block.trim', blockId: block.id, clip: { start, end } }])
  }

  function showState(next?: Scene) {
    onState(next?.id)
    if (next?.visibleBlockIds) {
      if (currentCamera?.blockId && !next.visibleBlockIds.includes(currentCamera.blockId)) onCamera()
      onSelect(selected.filter(id => next.visibleBlockIds!.includes(id)))
    }
  }

  function editCamera(item?: Camera) {
    setTarget(item ? item.blockId ?? '' : single?.id ?? '')
    setEditing({ kind: 'camera', item })
  }

  function saveView(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editing) return
    const data = new FormData(event.currentTarget)
    const name = String(data.get('name')).trim()
    if (!name) return onError('请输入名称')
    const id = editing.item?.id ?? crypto.randomUUID()
    if (editing.kind === 'camera') {
      const patch = target ? { name, blockId: target } : { name, viewport: readRect(data) }
      if (patch.viewport && (patch.viewport.w <= 0 || patch.viewport.h <= 0)) return onError('镜头宽高必须大于零')
      void commit([editing.item ? { op: 'camera.update', cameraId: id, patch }
        : { op: 'camera.add', camera: { id, pageId, ...patch } }], () => onCamera(target && !visible(target) ? undefined : id))
    } else {
      const initial = data.has('initial')
      const patch = { name, initial, visibleBlockIds: data.getAll('visible').map(String) }
      const operations: Operations = []
      const previous = states.find(s => s.initial && s.id !== id)
      if (initial && previous) operations.push({ op: 'state.update', stateId: previous.id, patch: { initial: false } })
      operations.push(editing.item ? { op: 'state.update', stateId: id, patch }
        : { op: 'state.add', state: { id, pageId, ...patch } })
      void commit(operations, () => showState({ id, pageId, ...patch }))
    }
  }

  function viewForm(edit: Edit) {
    const title = edit.kind === 'camera' ? '镜头' : '状态'
    const count = edit.kind === 'camera' ? cameras.length : states.length
    const checked = edit.kind === 'state' && edit.item ? edit.item.visibleBlockIds
      : chosen.length ? chosen.map(b => b.id) : state?.visibleBlockIds
    return <form key={edit.kind + ':' + (edit.item?.id ?? '')} inert={readOnly} className="glx-inspector__editor" onSubmit={saveView}
      onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) setEditing(undefined) }}>
      <input name="name" aria-label={title + '名称'} autoFocus required defaultValue={edit.item?.name ?? title + ' ' + (count + 1)}
        onFocus={event => event.target.select()} />
      {edit.kind === 'camera' ? <>
        <select aria-label="镜头目标" value={target} onChange={event => setTarget(event.target.value)}>
          <option value="">自定义区域</option>
          {blocks.map(b => <option key={b.id} value={b.id}>{label(b)}</option>)}
        </select>
        {!target && <RectFields label="镜头" rect={edit.item?.viewport ?? selectionBounds(chosen, { width, height })} />}
      </> : <>
        <label><input type="checkbox" name="initial" defaultChecked={!!edit.item?.initial} />设为初始状态</label>
        {!!blocks.length && <div className="glx-inspector__list" role="group" aria-label="显示对象">
          {blocks.map(b => <label key={b.id} title={b.path}>
            <input type="checkbox" name="visible" value={b.id} defaultChecked={!checked || checked.includes(b.id)} />
            <span>{label(b)}</span>
          </label>)}
        </div>}
      </>}
      <div className="glx-inspector__actions">
        <button type="button" onClick={() => setEditing(undefined)}><X size={13} />取消</button>
        <button type="submit"><Check size={13} />保存{title}</button>
      </div>
    </form>
  }

  return <fieldset className="glx-inspector" aria-label="画布检查器" disabled={busy}
    onKeyDown={event => { if ((event.target as HTMLElement).matches('input, select')) event.stopPropagation() }}>
    <section>
      <h3>工程原件<small>{sources.length}</small></h3>
      <select aria-label="工程原件" value={source} title={source} onChange={event => setPicked(event.target.value)}>
        {sources.map(path => <option key={path}>{path}</option>)}
      </select>
      <div className="glx-inspector__actions">
        <button type="button" disabled={readOnly} onClick={() => onOpen(source)}><FilePenLine size={13} />打开原件</button>
        <button type="button" disabled={readOnly || !placeable} onClick={() => place(source)}><Plus size={13} />放到本页</button>
      </div>
      {owner?.shared === false && <p>独立副本不能作为共享原件重复放置。</p>}
    </section>
    <section>
      <h3>本页对象<small>{blocks.length}</small></h3>
      {blocks.length ? <div className="glx-inspector__list">{blocks.map(b =>
        <button type="button" key={b.id} title={b.path} aria-pressed={chosen.includes(b)} disabled={!visible(b.id)}
          onClick={() => { setPicked(b.path); onSelect(b.groupId ? blocks.filter(v => v.groupId === b.groupId && visible(v.id)).map(v => v.id) : [b.id]) }}
          onDoubleClick={() => onOpen(b.path)}>
          {b.shared ? <Link2 size={13} /> : <Copy size={13} />}<span>{label(b)}</span>
        </button>)}</div> : <p>从上方选择原件放到画布。</p>}
      {single && <>
        <form key={single.id + JSON.stringify(single.frame)} inert={readOnly} onSubmit={event => updateRect(event, single)}>
          <div className="glx-inspector__row"><small>{single.shared ? '共享原件' : '独立副本'}</small>
            <button type="submit" title="应用位置和尺寸" aria-label="应用位置和尺寸"><Check size={14} /></button>
          </div>
          <RectFields label="对象" rect={single.frame} />
        </form>
        {manifest.media?.includes(single.path) && <form key={single.id + JSON.stringify(single.clip)} inert={readOnly}
          onSubmit={event => trim(event, single)} aria-label="播放片段">
          <div className="glx-inspector__actions">
            <label>入点（秒）<input name="start" type="number" min="0" step="any" defaultValue={single.clip?.start ?? 0} /></label>
            <label>出点（秒）<input name="end" type="number" min="0" step="any" defaultValue={single.clip?.end} placeholder="原片结尾" /></label>
            <button type="submit">应用裁剪</button>
            <button type="button" disabled={!single.clip}
              onClick={() => void commit([{ op: 'block.trim', blockId: single.id, clip: null }])}>清除裁剪</button>
          </div>
          <p>仅影响此对象，字幕按原片时间播放。</p>
        </form>}
        <div className="glx-inspector__actions">
          <button type="button" disabled={readOnly || !single.shared} title="引用同一份原件，位置可独立调整"
            onClick={() => place(single.path, single)}><Link2 size={13} />共享引用</button>
          <button type="button" disabled={readOnly || !!single.groupId || !Object.hasOwn(files, single.path)}
            title={!Object.hasOwn(files, single.path) ? '媒体文件支持共享引用' : single.groupId ? '请先取消组合' : '复制原件，后续编辑互不影响'}
            onClick={() => place(single.path, single, true)}><Copy size={13} />独立副本</button>
        </div>
      </>}
    </section>
    <section>
      <h3><Focus size={14} />空间镜头
        <button type="button" aria-pressed={!currentCamera} onClick={() => onCamera()}>全景</button>
        {icon(Plus, '新增镜头', () => editCamera())}
      </h3>
      {cameras.map((c, i) => <div key={c.id} className="glx-inspector__row">
        <button type="button" className="glx-inspector__name" aria-pressed={cameraId === c.id} disabled={!!c.blockId && !visible(c.blockId)}
          onClick={() => onCamera(c.id)} title={c.name}><span>{c.name}</span></button>
        {cameras.length > 1 && ([-1, 1] as const).map(offset => {
          const next = cameras[i + offset]
          return <button type="button" key={offset} disabled={readOnly || !next} aria-label={(offset < 0 ? '上移' : '下移') + c.name}
            onClick={() => commit([{ op: 'camera.update', cameraId: c.id, patch: {}, index: canvas.cameras.indexOf(next) }])}>
            {offset < 0 ? <ArrowUp size={13} /> : <ArrowDown size={13} />}
          </button>
        })}
        {icon(Pencil, '编辑镜头 ' + c.name, () => editCamera(c))}
        {icon(Trash2, '删除镜头 ' + c.name, () => commit([{ op: 'camera.remove', cameraId: c.id }],
          () => { if (cameraId === c.id) onCamera() }))}
      </div>)}
      {editing?.kind === 'camera' && viewForm(editing)}
    </section>
    <section>
      <h3><Layers size={14} />命名状态
        <button type="button" aria-pressed={!state} onClick={() => onState()}>显示全部</button>
        {icon(Plus, '新增状态', () => setEditing({ kind: 'state' }))}
      </h3>
      {states.map(s => <div key={s.id} className="glx-inspector__row">
        <button type="button" className="glx-inspector__name" aria-pressed={s.id === state?.id} title={s.name}
          onClick={() => showState(s)}><span>{s.name}</span>{s.initial && <small>初始</small>}</button>
        {icon(Pencil, '编辑状态 ' + s.name, () => setEditing({ kind: 'state', item: s }))}
        {icon(Trash2, '删除状态 ' + s.name, () => commit([{ op: 'state.remove', stateId: s.id }],
          () => { if (stateId === s.id) onState() }))}
      </div>)}
      {editing?.kind === 'state' && viewForm(editing)}
    </section>
  </fieldset>
}
