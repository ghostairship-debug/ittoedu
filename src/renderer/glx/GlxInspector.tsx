import { forwardRef, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { pagePlacements } from '../../core/v2/glxSourceUsage'
import { Check, Copy, FilePenLine, Focus, Layers, Link2, Pencil, Plus, Trash2, X, type LucideIcon } from 'lucide-react'
import { blockOnPage, blocksForPage, type BackgroundScope, type ProjectData } from '../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import type { GlxDocumentScope } from '../../shared/workbench/glxDesktop'
import { copyPath } from './glxCopyPath'
import { originalLabels } from './glxOriginalLabels'
import { blockDraft, readNumber, readRect, useGlxInspectorDrafts, type GlxInspectorHandle } from './useGlxInspectorDrafts'
import { NumberInput, RectFields } from './GlxInspectorFields'
import type { InspectorRecoveryOwner } from './useGlxInspectorRecovery'
import { lensRect, newCameraTiming } from './GlxCameraFrames'
import { visualBounds } from './glxSurfaceGeometry'
import { GlxCameraList } from './GlxCameraList'
import { GlxRouteManager, type GlxRouteProps } from './GlxRouteManager'
import { glxBindingLabel } from './GlxBindingsObservation'
import { GlxLayers } from './GlxLayers'
import { GlxMediaEditor, isGlxMedia } from './GlxMediaEditor'
import { glxVideoTimeline } from './GlxMediaShelf'
import { GlxObjectProperties } from './GlxObjectProperties'
import { GlxPageAppearance } from './GlxPageAppearance'
import { inScene, pageScene } from './useGlxScene'
import { duplicateScene, isolateInScene, restoreSceneDifferences, sceneDifferences } from './glxSceneEdits'
import './GlxInspector.css'

export type { GlxInspectorHandle }

type Block = ProjectData['canvas']['blocks'][number]
type Camera = ProjectData['canvas']['cameras'][number]
type Scene = ProjectData['canvas']['states'][number]
type Operations = ProjectEditInput['operations']

function visibleLayerIds(blocks: Block[], state?: Scene, showAll = false) {
  const listed = state?.visibleBlockIds && new Set(state.visibleBlockIds)
  const ids = new Set<string>()
  for (const b of blocks) {
    if (showAll || (listed ? b.global || listed.has(b.id) : inScene(state, b))) ids.add(b.id)
  }
  return ids
}

export function pageLayers(project: ProjectData, pageId: string, stateId?: string, showAll?: boolean) {
  const blocks = blocksForPage(project, pageId).reverse()
  const state = pageScene(project, pageId, stateId)
  return { blocks, state, visibleIds: visibleLayerIds(blocks, state, showAll) }
}

const layerNumbers = (blocks: Block[]) => new Map(blocks.map((b, i) => [b.id, i + 1]))

export interface GlxInspectorProps extends GlxRouteProps {
  layers?: ReturnType<typeof pageLayers>
  recovery?: InspectorRecoveryOwner
  pageObjects?: ReactNode
  inlineSelectionCount?: number
  project: ProjectData
  scope?: GlxDocumentScope
  onMaterials?(): void
  onMediaPick?(blockId: string, kind: 'replace' | 'captions'): Promise<void>
  pageId: string
  readOnly?: boolean
  selected: string[]
  selectedPages?: string[]
  onFrameCamera?(cameraId?: string): void
  onImportBackground?(scope: BackgroundScope): Promise<void>
  onDemonstrate?(id: string): void
  onDirtyChange?(dirty: boolean): void
  onLocate?(pageId: string, blockId?: string, ids?: string[]): void
  onSelect(ids: string[]): void
  onEdit(operations: Operations): Promise<void>
  onOpen(path: string, point?: undefined, blockId?: string): void
  cameraId?: string
  stateId?: string
  showAllLayers?: boolean
  onAllLayers?(show: boolean): void
  onCamera(id?: string): void
  onState(id?: string): void
  onError(message: string): void
}

type Edit = { kind: 'camera'; item?: Camera } | { kind: 'state'; item?: Scene }

export const GlxInspector = forwardRef<GlxInspectorHandle, GlxInspectorProps>(function GlxInspector(props, ref) {
  const { project, pageId, readOnly, selected, onSelect, onOpen, cameraId, stateId, onCamera, onState, onLocate, onError } = props
  const { deck, canvas, manifest, files } = project
  const page = deck.pages.find(p => p.id === pageId)
  const { blocks, state, visibleIds } = props.layers ?? pageLayers(project, pageId, stateId, props.showAllLayers)
  const numbers = layerNumbers(blocks)
  const excluded = canvas.blocks.filter(b => b.global && !blockOnPage(b, pageId))
  const pages = props.selectedPages?.length ? props.selectedPages : [pageId]
  const cameras = canvas.cameras.filter(c => c.pageId === pageId)
  const states = canvas.states.filter(s => s.pageId === pageId)
  const differences = state && !props.showAllLayers ? sceneDifferences(project, state) : []
  const localBackground = !!state?.background && !props.showAllLayers
  const differenceCount = differences.length + Number(localBackground)
  const visible = (id: string) => visibleIds.has(id)
  const selectedIds = new Set(selected)
  const chosen = blocks.filter(b => selectedIds.has(b.id) && visible(b.id))
  const single = chosen.length === 1 ? chosen[0] : undefined
  const sequence = glxVideoTimeline(single)
  const sources = useMemo(() => [...Object.keys(files), ...manifest.media ?? []], [files, manifest.media])
  const sourceLabel = useMemo(() => originalLabels(sources, 'path', deck.pages), [sources, deck.pages])
  const inlineCount = props.inlineSelectionCount ?? 0
  const [picked, setPicked] = useState<string>()
  const [view, setView] = useState<{ edit: Edit; pageId: string; id: string }>()
  const editing = view?.pageId === pageId ? view.edit : undefined
  const [target, setTarget] = useState('')
  const forms = useGlxInspectorDrafts(props, ref, () => setView(undefined))
  const { drafts, put, discard, send, busy, commit, bindForm } = forms
  const [reset, setReset] = useState(0)
  const selectionKey = JSON.stringify(chosen.map(b => b.id).sort())
  const previous = useRef({ pageId, selectionKey })
  const [zone, setZone] = useState('图层')
  useEffect(() => setPicked(undefined), [pageId, single?.id])
  useLayoutEffect(() => {
    const before = previous.current
    if (before.pageId === pageId && before.selectionKey === selectionKey) return
    previous.current = { pageId, selectionKey }
    if (drafts.size) void send('leave')
  }, [pageId, selectionKey])
  if (!page) return null
  const { width, height } = page
  const source = picked && sources.includes(picked) ? picked : single?.path ?? page.path
  const owner = canvas.blocks.find(b => b.path === source)
  const placeable = owner?.shared !== false && (manifest.media?.includes(source) ||
    /\.(?:html?|docx|pptx|xlsx|md|markdown|txt|jpe?g|gif|png|webp|avif|svg)$/i.test(source))
  const label = (b: Block) => numbers.get(b.id) + ' · ' + (b.name || sourceLabel(b.path))
  const readings = new Map([...new Set(blocks.map(b => b.path))].map(path => [path, glxBindingLabel(project, path)]))
  const numbersByPage = new Map([[pageId, numbers]])
  const uses = [
    ...pagePlacements(project, source, pageId).map(p => ({ pageId: p.id, id: undefined, name: p.title + ' · 页底稿' })),
    ...canvas.blocks.filter(b => b.path === source).map(b => {
      const location = numbers.has(b.id) ? page : deck.pages.find(p => blockOnPage(b, p.id))
      if (location && !b.name && !numbersByPage.has(location.id))
        numbersByPage.set(location.id, layerNumbers(blocksForPage(project, location.id).reverse()))
      const n = (location && numbersByPage.get(location.id)?.get(b.id)) ?? 0
      return { pageId: location?.id, id: b.id, name: (location?.title ?? '未显示') + ' · ' + (b.name || '图层 ' + n) +
        (b.global ? ' · 全局' : '') }
    }),
  ]
  const currentCamera = cameras.find(c => c.id === cameraId)
  const copyRestriction = single && (!Object.hasOwn(files, single.path) ? '媒体文件支持共享引用'
    : single.global ? '先将全局图层恢复为本页对象' : single.groupId ? '请先取消组合' : '')
  const stepRestriction = single && !Object.hasOwn(files, single.path) && single.shared && !single.global && !single.groupId
    ? '' : copyRestriction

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
      ...(original && {
        name: original.name, image: original.image, officeView: original.officeView, captions: original.captions, clip: original.clip,
        media: original.media, anchorId: original.anchorId,
        rotation: original.rotation, opacity: original.opacity, fit: original.fit, sourceWidth: original.sourceWidth, webView: original.webView,
        sourceHeight: original.sourceHeight, initiallyHidden: original.initiallyHidden, outlets: original.outlets, onClick: original.onClick,
      }) } }]
    const shown = state
    if (shown?.visibleBlockIds) operations.push({ op: 'state.update', stateId: shown.id,
      patch: { visibleBlockIds: [...shown.visibleBlockIds, id] } })
    void commit(operations, () => { setPicked(undefined); onCamera(); onSelect([id]) })
  }

  function bindBlock(block: Block, kind: 'frame' | 'clip') {
    return bindForm(kind + ':' + block.id, form => put(blockDraft(block, kind, new FormData(form), pageId)))
  }

  function showState(next?: Scene, copies?: Map<string, string>) {
    onState(next?.id)
    const included = visibleLayerIds(blocks, next)
    if (currentCamera?.blockId && !included.has(currentCamera.blockId)) onCamera()
    onSelect(selected.flatMap(id => {
      const copy = copies?.get(id)
      return copy ? [copy] : included.has(id) ? [id] : []
    }))
  }

  function duplicateState(source: Scene) {
    if (drafts.has('view')) return onError('请先保存或取消正在编辑的镜头或状态。')
    const { next, operations, copies } = duplicateScene(project, source)
    void commit(operations, () => {
      setView(undefined)
      showState(next, copies)
    })
  }

  function clearDifferences(rows = differences, background = localBackground) {
    if (!state || !rows.length && !background) return
    if (drafts.size) return onError('请先应用或放弃已有输入，再恢复本步差异。')
    const { operations, visibleBlockIds } = restoreSceneDifferences(project, state, rows, background)
    void commit(operations, () => {
      setView(undefined)
      showState({ ...state, visibleBlockIds })
    })
  }

  function isolate(block: Block, scene: Scene) {
    if (drafts.size) return onError('请先应用或放弃已有输入，再为本步创建独立副本。')
    const { id, operations } = isolateInScene(project, scene, block)
    void commit(operations, () => {
      setView(undefined)
      setPicked(undefined)
      if (currentCamera?.blockId === block.id) onCamera()
      onSelect([id])
    })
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

  function cameraRect(item?: Camera) {
    return lensRect(item, blocks) ?? (chosen.length ? visualBounds(chosen) : { x: 0, y: 0, w: width, h: height })
  }

  function captureView(form: HTMLFormElement) {
    if (!editing || !view) return
    const { id } = view
    const data = new FormData(form)
    if (editing.kind === 'camera' && !data.get('target') && !data.has('w')) {
      // Changing the target fires before React mounts the custom viewport fields.
      const rect = cameraRect(editing.item)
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
          const initial = fields.has('initial')
          const seconds = readNumber(fields, 'seconds')
          const rotation = readNumber(fields, 'rotation')
          if (seconds < 0) throw new Error('过渡时长不能为负')
          const easing = String(fields.get('easing') ?? newCameraTiming.easing)
          const keepFocus = editing.item?.follow && (blockId ? blockId === editing.item.blockId
            : JSON.stringify(readRect(fields)) === JSON.stringify(editing.item.viewport))
          const patch = {
            name, ...(blockId ? { blockId } : { viewport: readRect(fields) }),
            ...(keepFocus && {follow:editing.item?.follow}),
            ...(initial !== !!editing.item?.initial && { initial }),
            ...(rotation !== (editing.item?.rotation ?? 0) && { rotation }),
            ...((!editing.item || seconds !== (editing.item.seconds ?? 0)) && { seconds }),
            ...((!editing.item || easing !== (editing.item.easing ?? newCameraTiming.easing)) && { easing }),
          }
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
    const easings = [['ease', '平滑'], ['linear', '匀速'], ['ease-in', '渐入'], ['ease-out', '渐出'], ['ease-in-out', '渐入渐出']]
    const list = edit.kind === 'camera' ? cameras : states
    let number = list.length + 1
    while (list.some(item => item.name === title + ' ' + number)) number++
    const saved = drafts.get('view')?.data
    const checked = saved ? saved.getAll('visible').map(String) : edit.kind === 'state' && edit.item ? edit.item.visibleBlockIds
      : !states.length ? blocks.filter(b => !b.initiallyHidden).map(b => b.id)
        : chosen.length ? chosen.map(b => b.id) : state?.visibleBlockIds
    const checkedIds = checked && new Set(checked)
    const id = view!.id
    return <form key={edit.kind + ':' + id} inert={readOnly} className="glx-inspector__editor"
      {...bindForm('view', captureView, data => {
        if (previous.current.pageId !== pageId) return
        if (edit.kind === 'camera') onCamera(target && !visible(target) ? undefined : id)
        else showState({ id, pageId, name: String(data.get('name')), visibleBlockIds: data.getAll('visible').map(String) })
      })}
      onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) resetDraft('view') }}>
      <input name="name" aria-label={title + '名称'} autoFocus required defaultValue={String(saved?.get('name') ?? edit.item?.name ?? title + ' ' + number)}
        onFocus={event => event.target.select()} />
      {edit.kind === 'camera' ? <>
        {edit.item?.follow && <small>跟随网页近景。进入取景可更改留幅或重新对准。</small>}
        <select name="target" aria-label="镜头目标" value={target} onChange={event => setTarget(event.target.value)}>
          <option value="">固定取景</option>
          {blocks.map(b => <option key={b.id} value={b.id}>跟随 {label(b)}</option>)}
        </select>
        {!target && <RectFields label="镜头" draft={saved} rect={cameraRect(edit.item)} />}
        <label className="glx-setting">旋转（°）<NumberInput name="rotation" aria-label="镜头旋转角度"
          defaultValue={String(saved?.get('rotation') ?? edit.item?.rotation ?? 0)} /></label>
        <label><input type="checkbox" name="initial" defaultChecked={saved?.has('initial') ?? !!edit.item?.initial} />进入本页时使用此镜头</label>
        <div className="glx-inspector__actions">
          <label>过渡（秒）<NumberInput name="seconds" aria-label="镜头过渡时长" min={0}
            defaultValue={String(saved?.get('seconds') ?? (edit.item ? edit.item.seconds ?? 0 : newCameraTiming.seconds))} /></label>
          <label>缓动<select name="easing" aria-label="镜头缓动" defaultValue={String(saved?.get('easing') ?? edit.item?.easing ?? newCameraTiming.easing)}>
            {edit.item?.easing && !easings.some(([v]) => v === edit.item!.easing) &&
              <option value={edit.item.easing}>{edit.item.easing}</option>}
            {easings.map(([value, title]) => <option key={value} value={value}>{title}</option>)}
          </select></label>
        </div>
      </> : <>
        <label><input type="checkbox" name="initial" defaultChecked={saved?.has('initial') ?? (!states.length || !!edit.item?.initial)} />设为初始状态</label>
        {!!blocks.length && <div className="glx-inspector__list" role="group" aria-label="显示对象">
          {blocks.map(b => <label key={b.id} title={b.path}>
            <input type="checkbox" name="visible" value={b.id} defaultChecked={checkedIds ? checkedIds.has(b.id) : inScene(edit.item ?? state, b)} />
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
    <nav className="glx-inspector-nav" aria-label="检查器分区">
      {['图层', '属性', '页面', '原件', '镜头'].map(name => <button key={name} type="button" aria-pressed={zone === name}
        onClick={event => {
          const panel = event.currentTarget.closest('fieldset')!
          const target = panel.querySelector<HTMLDetailsElement>('[data-zone="' + name + '"]')!
          target.open = true
          panel.scrollTop += target.getBoundingClientRect().top - panel.getBoundingClientRect().top - event.currentTarget.parentElement!.offsetHeight
          setZone(name)
        }}>{name}</button>)}
    </nav>
    <details open data-zone="图层">
      <summary>图层 <small>{props.pageObjects ? blocks.length ? '网页 + ' + blocks.length : '网页' : blocks.length}</small></summary>
      <section>
        {props.pageObjects}
        {(!props.pageObjects || !!blocks.length) && <GlxLayers pageId={pageId} blocks={blocks} all={canvas.blocks} chosen={chosen} forms={forms} visible={visible} readings={readings}
          numbers={numbers} label={label} readOnly={readOnly} onPick={ids => { setPicked(undefined); onSelect(ids) }} onOpen={onOpen} />}
        {excluded.length > 0 && <details className="glx-uses">
          <summary>本页未启用的全局项 · {excluded.length}</summary>
          {excluded.map(b => <button type="button" key={b.id} disabled={readOnly} title={b.path}
            onClick={() => {
              const scope = b.global!
              const pageIds = scope.mode === 'only' ? [...scope.pageIds ?? [], pageId] : scope.pageIds?.filter(id => id !== pageId)
              void commit([{ op: 'block.update', blockId: b.id, patch: { global: { ...scope, pageIds } } }], () => onSelect([b.id]))
            }}><span>{b.name || b.path}</span>本页启用</button>)}
        </details>}
      </section>
    </details>
    <details open data-zone="属性">
      <summary>属性 {single ? <small title={single.path}>{single.name || sourceLabel(single.path)}</small>
        : chosen.length ? <small>多选</small>
        : inlineCount > 0 && <small>网页内容 · 已选 {inlineCount} 项</small>}</summary>
      <section>
      {single && !single.locked && !single.hidden && <>
        <form key={reset + single.id + JSON.stringify(single.frame) + !!drafts.get('frame:' + single.id)?.input?.restored} inert={readOnly} {...bindBlock(single, 'frame')}>
          <div className="glx-inspector__row"><small>{single.shared ? '共享原件' : '独立副本'}</small>
            {drafts.has('frame:' + single.id) && <button type="button" onClick={() => resetDraft('frame:' + single.id)}
              aria-label="放弃位置与尺寸输入">放弃输入</button>}
            <button type="submit" title="应用位置和尺寸" aria-label="应用位置和尺寸"><Check size={14} /></button>
          </div>
          <RectFields label="对象" draft={drafts.get('frame:' + single.id)?.data} rect={single.frame} />
        </form>
        {/\.svg$/i.test(single.path) && <button type="button" disabled={readOnly} onClick={() => onOpen(single.path, undefined, single.id)}>
          <FilePenLine size={14} />编辑图形</button>}
        {isGlxMedia(project, single.path) && <>
        <button type="button" disabled={readOnly} onClick={() => onOpen(single.path, undefined, single.id)}>
          <FilePenLine size={14} />编辑片段与字幕</button>
        {sequence ? <p>共 {sequence.segments.length} 段。请在片段编辑器中分别调整裁剪、倍速、音量和静音。</p> :
        <form key={reset + single.id + JSON.stringify(single.clip) + !!drafts.get('clip:' + single.id)?.input?.restored} inert={readOnly}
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
        <GlxMediaEditor key={single.id} project={project} block={single} scope={props.scope} pageId={pageId}
          onPick={props.onMediaPick} onSelect={onSelect} onEdit={commit} onError={onError} readOnly={readOnly} />
        </>}
        <div className="glx-inspector__actions glx-inspector__copies">
          <button type="button" disabled={readOnly || !single.shared} title="引用同一份原件，位置可独立调整"
            onClick={() => place(single.path, single)}><Link2 size={13} />共享引用</button>
          <button type="button" disabled={readOnly || !!copyRestriction}
            title={copyRestriction || '复制原件，后续编辑互不影响'}
            onClick={() => place(single.path, single, true)}><Copy size={13} />新增独立副本</button>
        </div>
        {state && !props.showAllLayers && ((!single.shared || single.stepSourceId) && single.initiallyHidden && !states.some(s => s !== state && inScene(s, single))
          ? <p>仅“{state.name}”使用此独立副本，可直接编辑。外链脚本和资源仍共享。</p>
          : <>
            <button type="button" disabled={readOnly || !!stepRestriction} title={stepRestriction || undefined}
              onClick={() => isolate(single, state)}><Copy size={13} />仅本步使用独立副本</button>
            <p>{stepRestriction || <>在“{state.name}”原位替换所选对象，其他步骤保留原件。外链脚本和资源仍共享。</>}</p>
          </>)}
      </>}
      {chosen.length > 0 ? <GlxObjectProperties forms={forms} chosen={chosen} project={project} pageId={pageId}
        selectedPages={pages} readOnly={readOnly} onDemonstrate={props.onDemonstrate} />
        : inlineCount > 0 ? <p>在画面上编辑，或使用选区工具。</p>
        : !blocks.length && props.pageObjects ? <p>双击文字可直接修改，也可展开“网页内容”选择对象。</p>
        : <p>选中对象后，可在这里调整位置和大小。</p>}
    </section>
    </details>
    <details data-zone="页面">
      <summary>页面设置 <small>{page.width} × {page.height}</small></summary>
      <section><GlxPageAppearance onImportBackground={props.onImportBackground} state={props.showAllLayers ? undefined : state}
        key={pageId} page={page} project={project} forms={forms} selectedPages={pages} readOnly={readOnly} /></section>
    </details>
    <details open data-zone="原件">
      <summary>工程原件 <small>{sources.length}</small></summary>
    <section>
      {uses.length > 1 && <details className="glx-uses">
        <summary>共享内容 · 修改原件影响 {uses.length} 处</summary>
        {uses.map(item => <button type="button" key={JSON.stringify([item.pageId, item.id])} disabled={!onLocate || !item.pageId}
          onClick={() => item.pageId && onLocate?.(item.pageId, item.id)}><span>{item.name}</span></button>)}
      </details>}
      <select aria-label="工程原件" value={source} title={source} onChange={event => setPicked(event.target.value)}>
        {sources.map(path => <option key={path} value={path} title={path}>{sourceLabel(path)}</option>)}
      </select>
      {props.onMaterials && <button type="button" disabled={readOnly} onClick={() => props.onMaterials?.()}>打开素材库</button>}
      <div className="glx-inspector__actions">
        <button type="button" disabled={readOnly} onClick={() => onOpen(source)}><FilePenLine size={13} />打开原件</button>
        <button type="button" disabled={readOnly || !placeable} onClick={() => place(source)}><Plus size={13} />放到本页</button>
      </div>
      {owner?.shared === false && <p>独立副本不能作为共享原件重复放置。</p>}
    </section>
    </details>
    <details open data-zone="镜头">
      <summary>镜头与状态</summary>
    <section>
      <h3><Focus size={14} />空间镜头
        <button type="button" aria-pressed={!currentCamera} onClick={() => onCamera()}>全景</button>
        {icon(Plus, '新增镜头', () => editView({ kind: 'camera' }))}
      </h3>
      <GlxCameraList key={pageId} project={project} cameras={cameras} cameraId={cameraId}
        forms={forms} readOnly={readOnly} visible={visible} onCamera={onCamera}
        onEdit={item => editView({ kind: 'camera', item })} onFrame={props.onFrameCamera && (async id => {
          if (!drafts.size || await send('flush')) props.onFrameCamera?.(id)
        })} />
      {editing?.kind === 'camera' && viewForm(editing)}
    </section>
    <section><GlxRouteManager {...props} forms={forms} /></section>
    <section>
      <h3><Layers size={14} />命名状态
        <button type="button" aria-pressed={!!props.showAllLayers}
          onClick={() => props.showAllLayers ? showState(state) : props.onAllLayers?.(true)}>
          {props.showAllLayers ? '返回当前场景' : '显示全部'}
        </button>
        {icon(Plus, '新增状态', () => editView({ kind: 'state' }))}
      </h3>
      <p>{states.length ? '复制时保留共用对象，本步独立副本会单独复制。选中对象后可在属性中设为本步独立。'
        : '新增状态可指定每一步显示的对象。默认将第一步设为进入页面时的状态。'}</p>
      {states.map(s => <div key={s.id} className="glx-inspector__row">
        <button type="button" className="glx-inspector__name" aria-pressed={!props.showAllLayers && s.id === state?.id} title={s.name}
          onClick={() => showState(s)}><span>{s.name}</span>{s.initial && <small>初始</small>}</button>
        {icon(Pencil, '编辑状态 ' + s.name, () => editView({ kind: 'state', item: s }))}
        {icon(Copy, '复制状态 ' + s.name, () => duplicateState(s))}
        {icon(Trash2, '删除状态 ' + s.name, () => commit([{ op: 'state.remove', stateId: s.id }],
          () => { if (stateId === s.id) onState() }))}
      </div>)}
      {editing?.kind === 'state' && viewForm(editing)}
      {!!differenceCount && <div className="glx-step-differences">
        <div className="glx-inspector__actions"><strong>本步差异 · {differenceCount}</strong>
          <button type="button" disabled={readOnly} onClick={() => clearDifferences()}>恢复全部差异</button>
        </div>
        {localBackground && <div className="glx-inspector__row">
          <span>本步背景</span><button type="button" disabled={readOnly} aria-label="恢复差异 · 本步背景"
            onClick={() => clearDifferences([], true)}>恢复</button>
        </div>}
        {differences.map(row => <div key={row.block.id} className="glx-inspector__row">
          <span>{label(row.base ?? row.block)} · {row.label}</span>
          <button type="button" disabled={readOnly} aria-label={'恢复差异 · ' + label(row.base ?? row.block)}
            onClick={() => clearDifferences([row], false)}>恢复</button>
        </div>)}
        <p>恢复后沿用原对象与默认显隐。独立原件仍可从文件中取用。</p>
      </div>}
    </section>
    </details>
    <div className="glx-inspector__drafts">{[...drafts.values()].map(d => {
      const here = d.selection ? JSON.stringify(d.selection) === selectionKey : !d.blockId || d.blockId === single?.id
      if (d.pageId === pageId && here && (!d.blockId || chosen.some(item => !item.locked && !item.hidden)))
        return d.recovered ? <div key={d.key} role="status">已恢复上次{d.label}输入，请核对后应用或放弃。</div> : null
      const original = deck.pages.find(p => p.id === d.pageId)
      const block = canvas.blocks.find(b => b.id === d.blockId)
      return <div key={d.key} className="glx-inspector__draft">
        <span>{original?.title ?? '已移除的页面'} · {block && block.path + ' · '}{d.label}{d.recovered ? '已恢复，待核对' : '待提交'}</span>
        {original && (!d.blockId || block) && onLocate && <button type="button" onClick={() => d.selection ? onLocate(d.pageId, d.blockId, d.selection) : onLocate(d.pageId, d.blockId)}>返回原位置</button>}
        <button type="button" onClick={() => resetDraft(d.key)} aria-label={'放弃' + d.label + '输入'}>放弃</button>
      </div>
    })}</div>
  </fieldset>
})
