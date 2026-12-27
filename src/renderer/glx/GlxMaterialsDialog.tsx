import { DismissibleError } from '../ui/DismissibleError'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { FilePlus2, FolderInput, LocateFixed, Search, Trash2, X } from 'lucide-react'
import { glxMaterialLocations } from '../../core/v2/glxMaterialIndex'
import { modelToProjectData } from '../../core/v2/glxDocumentModel'
import type { ProjectData } from '../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import type { DocumentSnapshot } from '../../shared/workbench/document'
import type { LessonWorkspace } from '../../shared/lessonWorkspace'
import type { LessonMaterialRecord } from '../../shared/materialExtraction'
import { LessonMaterialBrowser } from '../lessonMaterials/LessonMaterialBrowser'
import { extractLessonMaterialOffice, importLessonMaterialPdf } from '../lessonMaterials/lessonMaterialPdfImport'
import { GlxMaterialPreview } from './GlxMaterialPreview'
import { dispatchRevealInExplorer } from '../workbench/revealInExplorer'
import { MATERIALS } from './glxImageTransfer'
import { formatDimensions, lessonItems, materialMatches, materialPlacements, officeMaterialText, playable, prepareFragments, projectMaterials } from './glxMaterials'
import './glxMaterials.css'

type Props = {
  project:ProjectData; snapshot:DocumentSnapshot; pageId:string; stateId?:string
  point?:{x:number; y:number}; selected?:string[]; workspaceDirectory?:string
  onClose():void
  onLocate(pageId:string, blockId?:string):void
  onSelect(ids:string[]):void
  onEdit(operations:ProjectEditInput['operations'], changes?:{path:string; after:string}[]):Promise<void>
  track<T>(action:Promise<T>):Promise<T>
  receive(snapshot:DocumentSnapshot):void
  onCrossProject?():void
}
const message = (error:unknown) => error instanceof Error ? error.message : String(error)
const clock = (seconds?:number|null) => seconds == null ? '时长未知' :
  Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0')
type Tab = 'project' | 'lesson' | 'unused'

export function GlxMaterialsDialog({ project, snapshot, pageId, stateId, point, selected, workspaceDirectory,
  onClose, onLocate, onSelect, onEdit, track, receive, onCrossProject }:Props) {
  const modal = useRef<HTMLDialogElement>(null)
  const selectionId = useId()
  const [tab, setTab] = useState<Tab>('project')
  const [busy, wait] = useState(false), [issue, warn] = useState(''), [notice, notify] = useState('')
  const [query, search] = useState(''), [kind, filter] = useState(''), [duration, range] = useState('')
  const [origin, source] = useState('')
  const [current, inspect] = useState(project.canvas.blocks.find(b => b.id === selected?.[0])?.path ?? '')
  const [checked, check] = useState<string[]>([])
  const [confirm, review] = useState<string[]>()
  const [lengths, measure] = useState<Record<string,number|null>>({})
  const [imageSizes, noteSize] = useState<Record<string, string>>({})
  const [bodies, indexOffice] = useState<Record<string,string|null>>({})
  const [lessons, list] = useState<LessonWorkspace[]>([]), [lesson, choose] = useState('')
  const [records, load] = useState<LessonMaterialRecord[]>([])
  const [manage, manageMaterials] = useState(false)
  const api = window.desktopAPI
  const service = api?.lessonMaterials
  const scope = useMemo(() => ({ pageId, documentId:snapshot.documentId, epoch:snapshot.epoch, baseRevision:snapshot.revision }),
    [pageId, snapshot.documentId, snapshot.epoch, snapshot.revision])
  const { items, uses, unused } = useMemo(() => projectMaterials(project), [project])
  const target = useMemo(() => {
    const item = lessons.find(l => l.identity.lessonId === lesson)
    return item && { lessonId:lesson, rootPath:item.identity.normalizedDirectory }
  }, [lessons, lesson])
  const external = tab === 'lesson', cleaning = tab === 'unused'
  const rows = useMemo(() => {
    const list = external ? lessonItems(records) : cleaning ? items.filter(i => unused.has(i.path)) : items
    return list.map(row => Object.hasOwn(imageSizes, row.path) && imageSizes[row.path]
      ? { ...row, dimensions: imageSizes[row.path] } : row)
  }, [external, cleaning, records, items, unused, imageSizes])
  const sourceOf = (item: typeof rows[number]) => item.fragment?.record.title ?? (item.path.includes('/') ? item.path.split('/')[0] : '工程根目录')
  const matchingSource = rows.filter(item => !origin || sourceOf(item) === origin)
  const searchingOffice = !external && query.trim() && !duration && (!kind || kind === 'Office')
  const reading = searchingOffice && api?.glx && matchingSource.find(row => row.kind === 'Office' && !Object.hasOwn(bodies,row.path))?.path
  const missed = searchingOffice ? matchingSource.filter(row => bodies[row.path] === null).length : 0
  const visible = matchingSource.filter(item =>
    materialMatches(item, query, kind, duration, lengths[item.path] ?? undefined, bodies[item.path] ?? undefined))
  const active = visible.find(row => row.path === current) ?? visible[0]
  const locations = active && !external ? glxMaterialLocations(uses, active.path) : []
  // The preview follows the filter, while an explicit selection can span several searches.
  const marked = new Set(checked)
  const picked = marked.size ? rows.filter(row => marked.has(row.path)) : active ? [active] : []
  const outside = marked.size ? picked.length - visible.filter(row => marked.has(row.path)).length : 0
  const nameOf = (row: typeof rows[number]) => row.fragment && row.title !== row.origin ? row.title + ' · ' + row.origin : row.origin
  const single = picked.length === 1 ? nameOf(picked[0]) : ''
  const unavailable = picked.find(row => row.unavailable)?.unavailable
  const measuring = duration && rows.find(row => playable(row) && !Object.hasOwn(lengths, row.path))
  // The common image formats only need a header read. Ask the browser for
  // the rest (e.g. AVIF) one at a time, never fetching unseen lesson files.
  const probe = !external && rows.find(row => row.kind === '图片' && row !== active && !row.dimensions
    && !Object.hasOwn(imageSizes, row.path) && project.files[row.path])
  const measured = useCallback((path:string, seconds:number|null) => measure(previous =>
    previous[path] === seconds ? previous : { ...previous, [path]:seconds }), [])

  useLayoutEffect(() => {
    const el = modal.current!
    if (el.showModal) el.showModal()
    else el.open = true
    return () => el.close?.()
  }, [])
  useEffect(() => { measure({}); noteSize({}); indexOffice({}); review(undefined) }, [snapshot.revision])
  function imageSize(path: string, width: number, height: number) {
    const dimensions = width && height ? formatDimensions(width, height) : ''
    noteSize(previous => previous[path] === dimensions ? previous : { ...previous, [path]: dimensions })
  }
  // Inspect one original at a time, only while a text search can match Office.
  useEffect(() => {
    if (!reading || !api?.glx) return
    let live = true
    const { documentId, epoch, baseRevision } = scope
    const store = (text:string|null) => { if (live) indexOffice(cache => ({ ...cache, [reading]:text })) }
    void api.glx({ type:'office', documentId, epoch, baseRevision, action:'office.inspect', input:{ path:reading } })
      .then(result => store(result.inspection ? officeMaterialText(result.inspection) : null), () => store(null))
    return () => { live = false }
  }, [reading, api, scope])
  useEffect(() => {
    if (!external || !workspaceDirectory || !api?.lesson) return
    let alive = true
    void api.lesson({ operation:'list-lessons', directory:workspaceDirectory }).then(result => {
      if (!alive) return
      const options = result.lessons ?? []
      list(options)
      choose(id => options.some(o => o.identity.lessonId === id) ? id : options[0]?.identity.lessonId ?? '')
    }, error => { if (alive) warn(message(error)) })
    return () => { alive = false }
  }, [external, workspaceDirectory, api])
  useEffect(() => {
    if (!external || !target || !service || manage) return
    let alive = true
    load([])
    void service.list(target).then(result => {
      if (!alive) return
      load(result.records)
      warn(result.diagnostics.map(d => d.message).join('；'))
    }, error => { if (alive) warn(message(error)) })
    return () => { alive = false }
  }, [target, service, external, manage])

  function reset(next:Tab) {
    setTab(next); check([]); inspect(''); review(undefined); search(''); source(''); filter(''); range('')
    warn(''); notify(''); manageMaterials(false)
  }
  async function run(action:()=>Promise<void>) {
    if (busy) return
    wait(true); warn(''); notify('')
    try { await action() }
    catch (error) { warn(message(error)) }
    finally { wait(false) }
  }
  function select(ids:string[]) {
    onClose()
    if (ids.length) onSelect(ids)
  }
  function local(libraryOnly:boolean, remove?:string[]) {
    void run(async () => {
      const result = await track(api!.glx!({ type:'materials', ...scope, stateId, point, libraryOnly, remove }))
      if (!result) return
      receive(result)
      check([]); review(undefined)
      if (remove) {
        notify('已从本稿移除 ' + remove.length + ' 项，可撤销。')
        return
      }
      const next = modelToProjectData(result.model)
      if (!libraryOnly) {
        const before = new Set(project.canvas.blocks.map(b => b.id))
        const ids = next.canvas.blocks.filter(b => !before.has(b.id)).map(b => b.id)
        if (result.skipped?.length) onSelect(ids)
        else select(ids)
      } else {
        const added = [...Object.keys(next.files), ...next.manifest.media ?? []].filter(path => !uses.has(path))
        reset('project'); inspect(added[0] ?? ''); notify('已加入 ' + added.length + ' 份原件与依赖。')
      }
      if (result.skipped?.length) warn('已加入可用素材，未加入 ' + result.skipped.join('；'))
    })
  }
  function insert(libraryOnly = false) {
    if (!picked.length || unavailable) return
    void run(async () => {
      const changes = external ? await prepareFragments(project, picked, (record, fragmentIds) =>
        service!.read(target!, { id:record.id, extractionVersion:record.extractionVersion, fragmentIds })) : []
      const paths = external ? changes.map(change => change.path) : picked.map(item => item.path)
      const { operations, ids } = materialPlacements(project, pageId, paths, point, stateId)
      await onEdit(libraryOnly ? [] : operations, changes)
      if (libraryOnly) {
        reset('project'); inspect(paths[0]); notify('已保留出处，加入 ' + paths.length + ' 个片段。')
      } else select(ids)
    })
  }

  return <dialog ref={modal} className="glx-materials" aria-label="取材" onCancel={event => {
    event.preventDefault()
    if (!busy) { if (confirm) review(undefined); else onClose() }
  }} onKeyDown={e => e.stopPropagation()}>
    <header>
      <strong>取材</strong>
      <nav aria-label="素材来源">
        <button disabled={busy} aria-pressed={tab === 'project'} onClick={() => reset('project')}>本稿原件 · {items.length}</button>
        {workspaceDirectory && service && api?.lesson &&
          <button disabled={busy} aria-pressed={external} onClick={() => reset('lesson')}>课例材料</button>}
        <button disabled={busy} aria-pressed={cleaning} onClick={() => reset('unused')}>未用 · {unused.size}</button>
      </nav>
      {onCrossProject && <button className="glx-m-transfer" disabled={busy} onClick={onCrossProject}><FolderInput/>从其他工程取材</button>}
      <button aria-label="关闭取材" disabled={busy} onClick={onClose}><X/></button>
    </header>
    {external && service && <div className="glx-m-external">
      <select aria-label="选择课例" disabled={busy || manage} value={lesson} onChange={e => { reset('lesson'); choose(e.currentTarget.value) }}>
        {!lessons.length && <option>工作区暂无课例</option>}
        {lessons.map(l => <option key={l.identity.lessonId} value={l.identity.lessonId}>{l.manifest.title}</option>)}
      </select>
      {target && <button disabled={busy} onClick={() => { check([]); manageMaterials(!manage) }}>{manage ? '返回选取片段' : '添加或查看原材料'}</button>}
    </div>}
    {manage && target && service ? <div className="glx-m-browser">
      <LessonMaterialBrowser targetKey={JSON.stringify(target)} selectSource={() => service.selectSource()}
        importPdf={(input, options) => importLessonMaterialPdf(service,target,input,options)}
        extractOffice={(input, options) => extractLessonMaterialOffice(service,input,options)}
        list={() => service.list(target)} importMaterial={input => service.importMaterial(target,input)} read={input => service.read(target,input)}/>
    </div> : confirm ? <div className="glx-m-review">
      <h3>从本稿清理 {confirm.length} 项未用素材？</h3>
      <p>仅移除列出的工程内文件，保留外部来源和课例材料。可撤销。请核对脚本运行时动态拼出的路径。</p>
      <ul>{confirm.map(path => <li key={path}>{path}</li>)}</ul>
      <div><button disabled={busy} onClick={() => review(undefined)}>取消</button>
        <button disabled={busy} className="glx-m-danger" onClick={() => local(false,confirm)}>确认清理</button></div>
    </div> : <>
      <div className="glx-m-tools">
        <label><Search/><input aria-label="搜索素材" placeholder="搜索名称、来源、尺寸或正文" value={query} onChange={e => search(e.currentTarget.value)}/></label>
        <select aria-label="素材类型" value={kind} onChange={e => filter(e.currentTarget.value)}>
          <option value="">全部类型</option>
          {[...new Set(rows.map(i => i.kind))].map(k => <option key={k}>{k}</option>)}
        </select>
        <select aria-label="按来源筛选" value={origin} onChange={e => source(e.currentTarget.value)}>
          <option value="">全部来源</option>
          {[...new Set(rows.map(sourceOf))].map(name => <option key={name}>{name}</option>)}
        </select>
        {!external && <select aria-label="按时长筛选" value={duration} onChange={e => range(e.currentTarget.value)}>
          <option value="">全部时长</option><option value="short">30 秒以内</option>
          <option value="medium">30 秒到 3 分钟</option><option value="long">3 分钟以上</option>
        </select>}
      </div>
      <div className="glx-m-body">
        <div className="glx-m-rows">
          <div className="glx-m-count"><span>{visible.length} 项{measuring && ' · 读取时长中'}{reading && ' · 检索正文中'}
            {missed > 0 && ' · ' + missed + ' 份正文未能读取'}</span>
            <button disabled={busy || !visible.length} onClick={() => check(visible.map(i => i.path))}>全选结果</button>
            <button disabled={busy || !checked.length} onClick={() => check([])}>清空勾选</button>
          </div>
          {!visible.length && <p>{cleaning && unused.size === 0 ? '没有可清理的未用素材。' : measuring ? '正在读取媒体时长…' : reading ? '正在检索 Office 原件…' : '暂无匹配素材。'}</p>}
          {visible.map(row => <div key={row.path} className="glx-m-row" data-active={row === active}>
            <input type="checkbox" aria-label={'选择 ' + nameOf(row)} checked={marked.has(row.path)} disabled={busy} onChange={e => {
              check(e.currentTarget.checked ? [...checked, row.path] : checked.filter(p => p !== row.path)); inspect(row.path)
            }}/>
            <button type="button" aria-pressed={active === row} onClick={() => inspect(row.path)}
              draggable={!external && !busy && !row.unavailable}
              onDragStart={event => {
                const group = marked.has(row.path) ? picked : [row]
                const issue = group.find(item => item.unavailable)?.unavailable
                if (external || busy || issue) { event.preventDefault(); if (issue) warn(issue); return }
                event.dataTransfer.effectAllowed = 'copy'
                event.dataTransfer.setData(MATERIALS, JSON.stringify({ documentId: snapshot.documentId,
                  epoch: snapshot.epoch, revision: snapshot.revision, paths: group.map(item => item.path) }))
                // Wait for Chromium to capture the drag before releasing the
                // modal, otherwise it cancels or never reaches the canvas.
                setTimeout(onClose, 0)
              }}>
              <span>{row.kind}</span>
              <strong>{row.title}</strong>
              <small title={row.origin}>{row.dimensions && row.dimensions + ' · '}{row.origin}</small>
              <em>{playable(row) && Object.hasOwn(lengths, row.path) ? clock(lengths[row.path]) : external ? '' : unused.has(row.path) ? '未用' : (uses.get(row.path)?.length ?? 0) + ' 处'}</em>
            </button>
          </div>)}
        </div>
        <aside aria-label="素材预览">
          {active && <>
            <div className="glx-m-view">
              <GlxMaterialPreview key={active.path + snapshot.revision} scope={scope} measured={measured} imageSize={imageSize}
                target={target} item={active} asset={project.files[active.path]}/>
            </div>
            <strong>{active.title}</strong><small>{active.dimensions && active.dimensions + ' · '}{active.origin}{playable(active) && ' · ' + clock(lengths[active.path])}</small>
            {external ? <>
              {target && active.fragment && <button disabled={busy} onClick={() => {
                const path = target.rootPath.replace(/[\\/]$/, '') + '/' + active.fragment!.record.sourcePath
                onClose()
                dispatchRevealInExplorer({ kind: 'file', path, open: true })
              }}><LocateFixed/>打开课例原件</button>}
              <small>插入后将保留出处，片段可独立再编辑。</small>
            </> : <>
              {!active.unavailable && <small>将左侧条目拖到画布，可直接指定落点。</small>}
              <h4>使用位置</h4>
              {locations.map((place, i) => place.pageId
                ? <button disabled={busy} key={i} onClick={() => { onClose(); onLocate(place.pageId!, place.blockId) }}>
                  <LocateFixed/>{place.label}</button> : <small key={i}>{place.label}</small>)}
              {uses.get(active.path)?.map((use,i) => (use.owner || use.referencedBy) && <small key={i}>{use.label}</small>)}
              {!locations.length && !uses.get(active.path)?.length && <small>未找到工程内引用。</small>}
            </>}
          </>}
        </aside>
      </div>
      {measuring && <GlxMaterialPreview key={'probe-' + measuring.path} measure scope={scope} measured={measured} item={measuring}/>}
      {probe && <GlxMaterialPreview key={'image-' + probe.path + snapshot.revision} measure scope={scope} measured={measured}
        item={probe} asset={project.files[probe.path]} imageSize={imageSize}/>}
      <footer>
        {!external && !cleaning && <>
          <button disabled={busy} onClick={() => local(false)}><FilePlus2/>从本地放入</button>
          <button disabled={busy} onClick={() => local(true)}>本地文件仅入库</button>
        </>}
        <span id={selectionId} role="status">
          {!!picked.length && <>
            {cleaning ? '待清理' : external ? '已选' : '将放入'} {single ? <bdi title={single}>{single}</bdi> : picked.length + ' 项'}
            {!!outside && <strong>{single ? '不在当前结果中' : outside + ' 项不在当前结果中'}</strong>}
            {!cleaning && (point ? '指定落点' : '页面居中')}
          </>}
        </span>
        {cleaning ? <button aria-describedby={selectionId} disabled={busy || !picked.length} className="glx-m-danger" onClick={() => review(picked.map(row => row.path))}>
          <Trash2/>清理所选</button> : <>
          {external && <button aria-describedby={selectionId} disabled={busy || !picked.length} onClick={() => insert(true)}>仅入库</button>}
          <button className="glx-m-primary" aria-describedby={selectionId} disabled={busy || !picked.length || !!unavailable}
            onClick={() => insert()}>{external ? '带出处放入当前页' : '放入当前页'}</button>
        </>}
      </footer>
    </>}
    {issue ? <DismissibleError className="glx-m-status" message={issue} onDismiss={() => warn('')} />
      : (notice || busy || (!cleaning && unavailable)) && <div className="glx-m-status" role="status">
      {busy ? '正在应用…' : notice || unavailable}
    </div>}
  </dialog>
}
