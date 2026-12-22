import { forwardRef, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type InputHTMLAttributes, type KeyboardEvent } from 'react'
import { ArrowDown, ArrowUp, Check, Copy, FilePenLine, Focus, Layers, Link2, Pencil, Plus, Trash2, X, type LucideIcon } from 'lucide-react'
import type { ProjectData } from '../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import { copyPath } from './glxCopyPath'
import { blockDraft, decimal, readRect, useGlxInspectorDrafts, type GlxInspectorHandle } from './useGlxInspectorDrafts'
import './GlxInspector.css'

export type { GlxInspectorHandle }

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
  onDirtyChange?(dirty: boolean): void
  onLocate?(pageId: string, blockId?: string): void
  onSelect(ids: string[]): void
  onEdit(operations: Operations): Promise<void>
  onOpen(path: string): void
  cameraId?: string
  stateId?: string
  onCamera(id?: string): void
  onState(id?: string): void
  onError(message: string): void
}

// Native number inputs hide partial values like "-". A stable text input also
// keeps the selection intact when replacing an entire value on first focus.
function NumberInput({ defaultValue, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  const numeric = decimal.test(String(defaultValue)) ? Number(defaultValue) : undefined
  return <input {...props} defaultValue={defaultValue} inputMode="decimal" role="spinbutton" type="text"
    aria-valuenow={numeric} aria-valuemin={props.min === undefined ? undefined : Number(props.min)} />
}

function RectFields({ rect, label, draft }: { rect: Rect; label: string; draft?: FormData }) {
  return <div className="glx-inspector__rect">
    {([['x', 'X'], ['y', 'Y'], ['w', '宽'], ['h', '高']] as const).map(([key, name]) =>
      <label key={key}>{name}<NumberInput name={key} required aria-label={label + name}
        defaultValue={String(draft?.get(key) ?? rect[key])} /></label>)}
  </div>
}

function selectionBounds(items: Block[], page: { width: number; height: number }): Rect {
  if (!items.length) return { x: 0, y: 0, w: page.width, h: page.height }
  const x = Math.min(...items.map(b => b.frame.x)), y = Math.min(...items.map(b => b.frame.y))
  return { x, y, w: Math.max(...items.map(b => b.frame.x + b.frame.w)) - x,
    h: Math.max(...items.map(b => b.frame.y + b.frame.h)) - y }
}

type Edit = { kind: 'camera'; item?: Camera } | { kind: 'state'; item?: Scene }

export const GlxInspector = forwardRef<GlxInspectorHandle, GlxInspectorProps>(function GlxInspector(props, ref) {
  const { project, pageId, readOnly, selected, onSelect, onOpen, cameraId, stateId, onCamera, onState, onLocate, onError } = props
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
  const [view, setView] = useState<{ edit: Edit; pageId: string; id: string }>()
  const editing = view?.pageId === pageId ? view.edit : undefined
  const [target, setTarget] = useState('')
  const { drafts, put, discard, send, busy, commit, composing } = useGlxInspectorDrafts(props, ref, () => setView(undefined))
  const [reset, setReset] = useState(0)
  const previous = useRef({ pageId, id: single?.id })
  useEffect(() => setPicked(undefined), [pageId, single?.id])
  useLayoutEffect(() => {
    const before = previous.current
    if (before.pageId === pageId && before.id === single?.id) return
    previous.current = { pageId, id: single?.id }
    if (drafts.size) void send('leave')
  }, [pageId, single?.id])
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

  function bindForm(key: string, capture: (form: HTMLFormElement) => void, after?: (data: FormData) => void) {
    return {
      noValidate: true,
      onKeyDownCapture: (event: KeyboardEvent<HTMLFormElement>) => {
        const input = event.target
        if (event.nativeEvent.isComposing || !(input instanceof HTMLInputElement) ||
          input.type !== 'text' || input.getAttribute('role') !== 'spinbutton' ||
          (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') || !decimal.test(input.value)) return
        event.preventDefault()
        const value = Number(input.value) + (event.key === 'ArrowUp' ? 1 : -1)
        input.value = String(input.min ? Math.max(Number(input.min), value) : value)
        capture(event.currentTarget)
      },
      onChange: (event: FormEvent<HTMLFormElement>) => capture(event.currentTarget),
      onCompositionStart: (event: FormEvent<HTMLFormElement>) => {
        composing.current = key
        capture(event.currentTarget)
      },
      onCompositionEnd: (event: FormEvent<HTMLFormElement>) => {
        composing.current = null
        capture(event.currentTarget)
      },
      onSubmit: (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        capture(event.currentTarget)
        const data = drafts.get(key)?.data
        void send('apply', key, data && after ? () => after(data) : undefined)
      },
    }
  }

  function bindBlock(block: Block, kind: 'frame' | 'clip') {
    return bindForm(kind + ':' + block.id, form => put(blockDraft(block, kind, new FormData(form))))
  }

  function showState(next?: Scene) {
    onState(next?.id)
    if (next?.visibleBlockIds) {
      if (currentCamera?.blockId && !next.visibleBlockIds.includes(currentCamera.blockId)) onCamera()
      onSelect(selected.filter(id => next.visibleBlockIds!.includes(id)))
    }
  }

  function editView(edit: Edit) {
    if (drafts.has('view')) return onError('请先保存或取消正在编辑的镜头或状态。')
    if (edit.kind === 'camera') setTarget(edit.item ? edit.item.blockId ?? '' : single?.id ?? '')
    setView({ edit, pageId, id: edit.item?.id ?? crypto.randomUUID() })
  }

  function resetDraft(key: string) {
    discard(key)
    if (key === 'view') setView(undefined)
    else setReset(n => n + 1)
  }

  function captureView(form: HTMLFormElement) {
    if (!editing || !view) return
    const { id } = view
    const data = new FormData(form)
    if (editing.kind === 'camera' && !data.get('target') && !data.has('w')) {
      // Changing the target fires before React mounts the custom viewport fields.
      const rect = editing.item?.viewport ?? selectionBounds(chosen, { width, height })
      for (const field of ['x', 'y', 'w', 'h'] as const) data.set(field, String(rect[field]))
    }
    put({ key: 'view', label: editing.kind === 'camera' ? '镜头' : '状态', pageId, data,
      prepare(fields, current) {
        const name = String(fields.get('name')).trim()
        if (!name) throw new Error('请输入名称')
        const list = editing.kind === 'camera' ? current.canvas.cameras : current.canvas.states
        const original = list.find(v => v.id === id)
        if (JSON.stringify(original) !== JSON.stringify(editing.item))
          throw new Error('原项已变更，请核对后再处理')
        if (editing.kind === 'camera') {
          const blockId = String(fields.get('target') ?? '')
          const patch = blockId ? { name, blockId } : { name, viewport: readRect(fields) }
          return [editing.item ? { op: 'camera.update', cameraId: id, patch }
            : { op: 'camera.add', camera: { id, pageId, ...patch } }]
        }
        const initial = fields.has('initial')
        const patch = { name, initial, visibleBlockIds: fields.getAll('visible').map(String) }
        const operations: Operations = []
        const previous = current.canvas.states.find(s => s.pageId === pageId && s.initial && s.id !== id)
        if (initial && previous) operations.push({ op: 'state.update', stateId: previous.id, patch: { initial: false } })
        operations.push(editing.item ? { op: 'state.update', stateId: id, patch }
          : { op: 'state.add', state: { id, pageId, ...patch } })
        return operations
      },
    })
  }

  function viewForm(edit: Edit) {
    const title = edit.kind === 'camera' ? '镜头' : '状态'
    const count = edit.kind === 'camera' ? cameras.length : states.length
    const saved = drafts.get('view')?.data
    const checked = saved ? saved.getAll('visible').map(String) : edit.kind === 'state' && edit.item ? edit.item.visibleBlockIds
      : chosen.length ? chosen.map(b => b.id) : state?.visibleBlockIds
    const id = view!.id
    return <form key={edit.kind + ':' + id} inert={readOnly} className="glx-inspector__editor"
      {...bindForm('view', captureView, data => {
        if (previous.current.pageId !== pageId) return
        if (edit.kind === 'camera') onCamera(target && !visible(target) ? undefined : id)
        else showState({ id, pageId, name: String(data.get('name')), visibleBlockIds: data.getAll('visible').map(String) })
      })}
      onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) resetDraft('view') }}>
      <input name="name" aria-label={title + '名称'} autoFocus required defaultValue={String(saved?.get('name') ?? edit.item?.name ?? title + ' ' + (count + 1))}
        onFocus={event => event.target.select()} />
      {edit.kind === 'camera' ? <>
        <select name="target" aria-label="镜头目标" value={target} onChange={event => setTarget(event.target.value)}>
          <option value="">自定义区域</option>
          {blocks.map(b => <option key={b.id} value={b.id}>{label(b)}</option>)}
        </select>
        {!target && <RectFields label="镜头" draft={saved} rect={edit.item?.viewport ?? selectionBounds(chosen, { width, height })} />}
      </> : <>
        <label><input type="checkbox" name="initial" defaultChecked={saved?.has('initial') ?? !!edit.item?.initial} />设为初始状态</label>
        {!!blocks.length && <div className="glx-inspector__list" role="group" aria-label="显示对象">
          {blocks.map(b => <label key={b.id} title={b.path}>
            <input type="checkbox" name="visible" value={b.id} defaultChecked={!checked || checked.includes(b.id)} />
            <span>{label(b)}</span>
          </label>)}
        </div>}
      </>}
      <div className="glx-inspector__actions">
        <button type="button" onClick={() => resetDraft('view')}><X size={13} />取消</button>
        <button type="submit"><Check size={13} />保存{title}</button>
      </div>
    </form>
  }

  return <fieldset className="glx-inspector" aria-label="画布检查器" disabled={busy}
    onBlur={event => {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
      if (drafts.size) void send('leave')
    }}
    onKeyDown={event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') return
      if ((event.target as HTMLElement).matches('input, select')) event.stopPropagation()
    }}>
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
        <form key={reset + single.id + JSON.stringify(single.frame)} inert={readOnly} {...bindBlock(single, 'frame')}>
          <div className="glx-inspector__row"><small>{single.shared ? '共享原件' : '独立副本'}</small>
            {drafts.has('frame:' + single.id) && <button type="button" onClick={() => resetDraft('frame:' + single.id)}
              aria-label="放弃位置与尺寸输入">放弃输入</button>}
            <button type="submit" title="应用位置和尺寸" aria-label="应用位置和尺寸"><Check size={14} /></button>
          </div>
          <RectFields label="对象" draft={drafts.get('frame:' + single.id)?.data} rect={single.frame} />
        </form>
        {manifest.media?.includes(single.path) && <form key={reset + single.id + JSON.stringify(single.clip)} inert={readOnly}
          {...bindBlock(single, 'clip')} aria-label="播放片段">
          <div className="glx-inspector__actions">
            <label>入点（秒）<NumberInput name="start" min="0" defaultValue={String(drafts.get('clip:' + single.id)?.data.get('start') ?? single.clip?.start ?? 0)} /></label>
            <label>出点（秒）<NumberInput name="end" min="0" defaultValue={String(drafts.get('clip:' + single.id)?.data.get('end') ?? single.clip?.end ?? '')} placeholder="原片结尾" /></label>
            <button type="submit">应用裁剪</button>
            <button type="button" disabled={!single.clip}
              onClick={() => void commit([{ op: 'block.trim', blockId: single.id, clip: null }])}>清除裁剪</button>
          </div>
          {drafts.has('clip:' + single.id) ? <button type="button" onClick={() => resetDraft('clip:' + single.id)}>放弃片段输入</button>
            : <p>仅影响此对象，字幕按原片时间播放。</p>}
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
        {icon(Plus, '新增镜头', () => editView({ kind: 'camera' }))}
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
        {icon(Pencil, '编辑镜头 ' + c.name, () => editView({ kind: 'camera', item: c }))}
        {icon(Trash2, '删除镜头 ' + c.name, () => commit([{ op: 'camera.remove', cameraId: c.id }],
          () => { if (cameraId === c.id) onCamera() }))}
      </div>)}
      {editing?.kind === 'camera' && viewForm(editing)}
    </section>
    {(states.length > 0 || deck.showControls === undefined) && <section>
      <h3><Layers size={14} />命名状态
        <button type="button" aria-pressed={!state} onClick={() => onState()}>显示全部</button>
        {icon(Plus, '新增状态', () => editView({ kind: 'state' }))}
      </h3>
      {states.map(s => <div key={s.id} className="glx-inspector__row">
        <button type="button" className="glx-inspector__name" aria-pressed={s.id === state?.id} title={s.name}
          onClick={() => showState(s)}><span>{s.name}</span>{s.initial && <small>初始</small>}</button>
        {icon(Pencil, '编辑状态 ' + s.name, () => editView({ kind: 'state', item: s }))}
        {icon(Trash2, '删除状态 ' + s.name, () => commit([{ op: 'state.remove', stateId: s.id }],
          () => { if (stateId === s.id) onState() }))}
      </div>)}
      {editing?.kind === 'state' && viewForm(editing)}
    </section>}
    <div className="glx-inspector__drafts">{[...drafts.values()].map(d => {
      if (d.pageId === pageId && (!d.blockId || d.blockId === single?.id)) return null
      const original = deck.pages.find(p => p.id === d.pageId)
      const block = canvas.blocks.find(b => b.id === d.blockId)
      return <div key={d.key} className="glx-inspector__draft">
        <span>{original?.title ?? '已移除的页面'} · {block && block.path + ' · '}{d.label}待提交</span>
        {original && (!d.blockId || block) && onLocate && <button type="button" onClick={() => onLocate(d.pageId, d.blockId)}>返回原位置</button>}
        <button type="button" onClick={() => resetDraft(d.key)} aria-label={'放弃' + d.label + '输入'}>放弃</button>
      </div>
    })}</div>
  </fieldset>
})
