import { DismissibleError } from '../../ui/DismissibleError'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUpRight, History, Link2, RotateCw, TriangleAlert, X } from 'lucide-react'
import type { LessonDirectoryEntry } from '../../../shared/lessonDesktopContract'
import type { EmbeddedWorkbookOrigin } from '../../../shared/workbench/workbookStructureSchema'
import type { RegisteredWorkspaceRoot, WorkspaceFilesAPI } from '../../../shared/workbench/workspaceFiles'
import type { WorkspaceEmbeddedSource, WorkspaceLinkInspection, WorkspaceLinkTarget, WorkspaceReference } from '../../../shared/workbench/workspaceLinks'
import { parsedMergedRanges, position, rangeContains } from '../../../shared/workbench/xlsxCoordinates'
import { splitWorkbookAddress } from '../../../shared/workbench/workbookAddress'
import './WorkspaceLinksDialog.css'

const modeLabel = { live: '实时跟随', manual: '手动刷新', pinned: '固定版本' }
const stateLabel = { current: '与采用版本一致', changed: '来源版本已变化', unavailable: '来源不可用', local: '有本地修改', pinned: '', linked: '' }
const formats = { xlsx: 'Excel', pptx: 'PPT', docx: 'Word', 'design.json': '设计', html: '网页', image: '图片' }

function matchesArea({ areas }: Pick<WorkspaceReference, 'areas'>, keyword: string) {
  if (!areas || !keyword) return false
  const query = splitWorkbookAddress(keyword, '')
  const point = position(query.cell)
  return !!point && areas.ranges.some(ref => {
    const area = splitWorkbookAddress(ref, areas.sheet)
    return (!query.sheet || area.sheet.toLowerCase() === query.sheet.toLowerCase())
      && parsedMergedRanges([area.cell]).some(range => rangeContains(range, point))
  })
}

export function matchesSource(item: WorkspaceEmbeddedSource, keyword: string, dependencies?: readonly string[]) {
  return !keyword || [item.name, item.format, formats[item.format], item.origin?.path, ...dependencies ?? [],
    ...item.views.flatMap(view => [view.location, view.detail]),
    ...item.readers.flatMap(reader => [reader.name, reader.location, ...reader.fields])]
    .some(value => value?.toLowerCase().includes(keyword)) ||
    item.views.some(view => matchesArea(view, keyword)) || item.readers.some(reader => matchesArea(reader, keyword))
}

function sourceUsage(source: WorkspaceEmbeddedSource) {
  const views = source.views.length
  if (source.format === 'xlsx') {
    const readers = new Set(source.readers.map(reader => reader.format))
    if (readers.size) {
      const web = readers.delete('html')
      return [readers.size && [...readers].map(format => formats[format]).join('、') + '正在读取',
        web && '已向网页提供读数', views && views + ' 个视图'].filter(Boolean).join(' · ')
    }
    if (!views) return '本工程内暂无引用'
  }
  return views > 1 ? views + ' 个视图共享' : views ? '1 个视图' : '未单独展示'
}

export function EmbeddedSources({ sources, locate, actions, filtered = sources, status, selected = [] }: {
  sources: WorkspaceEmbeddedSource[]
  selected?: readonly string[]
  locate?(id: string): void
  actions?(source: WorkspaceEmbeddedSource): ReactNode
  filtered?: WorkspaceEmbeddedSource[]
  status?(source: WorkspaceEmbeddedSource): string
}) {
  const byId = new Map(sources.map(source => [source.id, source]))
  // Number against the complete inventory so filtering never renames a copy.
  const names = new Map<string, number>(), numbers = new Map<string, number>()
  for (const item of sources) {
    const number = (names.get(item.name) ?? 0) + 1
    names.set(item.name, number)
    numbers.set(item.id, number)
  }
  function label(item: { name: string; id: string }) {
    const number = numbers.get(item.id)
    return number && (names.get(item.name) ?? 0) > 1 ? item.name + '（' + number + '）' : item.name
  }
  const selection = new Set(selected)
  return <section className="workspace-links__internal" aria-label="工程内部">
    <h3>工程内部 · {filtered.length === sources.length ? '' : filtered.length + ' / '}{sources.length} 份原件</h3>
    {!filtered.length && <p>没有匹配的原件。可以更换关键词或筛选条件。</p>}
    {filtered.map(source => <details key={source.id} open={!!source.readers.length || !!actions && !source.views.length}>
      <summary><span>{formats[source.format]}</span> {label(source)}
        {source.views.some(view => selection.has(view.instanceId)) && <span>画布已选</span>}
        <small>{sourceUsage(source)}
          {' · '}{source.origin ? modeLabel[source.origin.mode] : '独立内嵌'}
          {source.views.length === 1 && (source.format === 'html' || names.get(source.name)! > 1) &&
            ' · ' + source.views[0].location + ' · ' + source.views[0].detail}
          {status?.(source) && <b className="workspace-links__notice">{status(source)}</b>}</small>
      </summary>
      {actions?.(source)}
      {source.views.map(view => <div key={view.instanceId} className="workspace-links__position">
        <span>{view.location} · {view.detail}{selection.has(view.instanceId) && ' · 画布已选'}</span>
        {locate && <button type="button" aria-label={'定位 ' + label(source) + ' ' + view.location + ' ' + view.detail}
          onClick={() => locate(view.instanceId)}>定位</button>}
      </div>)}
      {source.readers.map(reader => <div key={reader.id} className="workspace-links__reader">
        <div className="workspace-links__target"><b>{label(reader)}</b>
          {locate && byId.get(reader.id)?.views.length === 1 && <button type="button"
            aria-label={'定位使用处 ' + label(reader)} onClick={() => locate(byId.get(reader.id)!.views[0].instanceId)}>定位</button>}
        </div>
        <small>{formats[reader.format]} · {reader.location}</small>
        {reader.fields.map((text, index) => <div key={index}>{text}</div>)}
      </div>)}
    </details>)}
  </section>
}

function LinkedVersionChoice({ data, windows, onNext, onBack }: {
  data: WorkspaceLinkInspection
  windows: boolean
  onNext(paths: string[]): Promise<void>
  onBack(): void
}) {
  const [selected, setSelected] = useState([data.path])
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const key = (path: string) => windows ? path.toLowerCase() : path
  const options = new Map<string, { path: string; label: string; follows: boolean }>()
  function add(path: string, label: string, follows: boolean) {
    const old = options.get(key(path))
    if (!old || follows && !old.follows) options.set(key(path), { path, label, follows })
  }
  add(data.path, '当前文件', true)
  for (const item of data.references) {
    if (key(item.destination) === key(data.path)) {
      if (item.mode !== 'pinned' && item.state !== 'unavailable') add(item.source, '引用来源', false)
    } else add(item.destination, item.mode === 'pinned' ? '使用固定版本' : '直接使用', item.mode !== 'pinned')
  }
  for (const item of data.via ?? []) {
    add(item.document, '直接使用', true)
    for (const path of item.intermediate ?? []) add(path, '间接使用', true)
    add(item.project, '间接使用', true)
  }
  const choices = [...options.values()]
  const next = async () => {
    setError(''); setPending(true)
    try { await onNext(choices.filter(item => selected.includes(item.path)).map(item => item.path)) }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); setPending(false) }
  }
  return <section className="workspace-links__pick" aria-label="选择文件留版">
    <p>选出要一起保留的磁盘稿。下一步可以命名，并决定是否补齐它们引用的来源。未保存的修改不会收录。</p>
    {choices.some(item => item.follows && item.path !== data.path) &&
      <button type="button" disabled={pending} onClick={() => setSelected(previous =>
        [...new Set([...previous, ...choices.filter(item => item.follows).map(item => item.path)])])}>选中跟随的文件</button>}
    {choices.map(({ path, label }) => <label key={path}>
      <input type="checkbox" aria-label={path} checked={selected.includes(path)} disabled={pending}
        onChange={event => setSelected(event.target.checked ? [...selected, path] : selected.filter(name => name !== path))} />
      <span>{path}</span><small>{label}</small>
    </label>)}
    <DismissibleError message={error} onDismiss={() => setError('')} />
    <footer><button type="button" disabled={pending} onClick={onBack}>返回关联</button>
      <span>已选 {selected.length} 个文件</span>
      <button type="button" disabled={pending || !selected.length} onClick={() => void next()}>{pending ? '读取中…' : '下一步'}</button>
    </footer>
  </section>
}

export function WorkspaceLinksDialog({ root, workspaceId, files, entry, onOpen, onClose, onVersions, onPlaceBook }: {
  root: RegisteredWorkspaceRoot
  workspaceId: string
  files: WorkspaceFilesAPI
  entry: { entryId: string; name: string }
  onOpen?(entry: LessonDirectoryEntry, target?: WorkspaceLinkTarget): void
  onClose(): void
  onVersions?(paths: string[]): Promise<void>
  onPlaceBook?(embedded: EmbeddedWorkbookOrigin): void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [data, setData] = useState<WorkspaceLinkInspection>()
  const [reload, setReload] = useState(0)
  const [error, setError] = useState('')
  const [choosing, setChoosing] = useState(false)
  const [query, setQuery] = useState('')
  const [onlyUnavailable, setOnlyUnavailable] = useState(false)
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  useEffect(() => {
    let active = true
    setData(undefined); setError('')
    void files({ type: 'workspace-links', workspaceId, request: { action: 'inspect', entryId: entry.entryId } })
      .then(result => {
        if (!active) return
        setData(result)
        if (!result.references.some(item => item.state === 'unavailable')) setOnlyUnavailable(false)
      })
      .catch(reason => { if (active) setError(reason instanceof Error ? reason.message : String(reason)) })
    return () => { active = false }
  }, [files, workspaceId, entry.entryId, reload])

  const open = (relative: string, placement?: WorkspaceLinkTarget) => {
    const sep = root.resolvedPath.includes('\\') ? '\\' : '/'
    const path = root.resolvedPath.replace(/[\\/]$/, '') + sep + relative.replaceAll('/', sep)
    const file = { kind: 'file' as const, name: relative.split('/').at(-1)!, path }
    if (placement) onOpen?.(file, placement)
    else onOpen?.(file)
    onClose()
  }
  const groups = new Map<string, WorkspaceLinkInspection['references']>()
  const keyword = query.trim().toLowerCase()
  const includes = (...parts: string[]) => !keyword || parts.some(text => text.toLowerCase().includes(keyword))
  const via = onlyUnavailable ? [] : data?.via?.filter(item => includes(item.document, ...(item.intermediate ?? []), item.project))
  const internal = onlyUnavailable ? [] : data?.internal?.filter(item => matchesSource(item, keyword))
  let matches = 0, unavailable = 0
  for (const item of data?.references ?? []) {
    if (item.state === 'unavailable') unavailable++
    else if (onlyUnavailable) continue
    const name = item.destination === data?.path ? item.source : item.destination
    if (!includes(name, item.location, modeLabel[item.mode], stateLabel[item.state]) && !matchesArea(item, keyword)) continue
    matches++
    if (!groups.has(name)) groups.set(name, [])
    groups.get(name)!.push(item)
  }
  return createPortal(<dialog ref={dialog} className="workspace-links workspace-links--files" aria-label="文件关联" onCancel={onClose}>
    <header><Link2 size={19} /><h2>{choosing ? '选择文件留版' : '文件关联'}</h2>
      {!choosing && data && onVersions && <button type="button" onClick={() => setChoosing(true)}><History size={15} />选择文件留版</button>}
      {!choosing && <button type="button" disabled={!data && !error} aria-label="刷新文件关联" onClick={() => setReload(value => value + 1)}><RotateCw size={16} /></button>}
      <button type="button" aria-label="关闭文件关联" onClick={onClose}><X size={18} /></button>
    </header>
    {choosing && data && onVersions
      ? <LinkedVersionChoice data={data} windows={/^[A-Za-z]:[\\/]/.test(root.resolvedPath) || root.resolvedPath.startsWith('\\\\')}
        onNext={onVersions} onBack={() => setChoosing(false)} />
      : <><strong>{data?.path ?? entry.name}</strong>
    {error ? <DismissibleError message={error} /> : !data ? <p role="status">正在读取工作空间中已保存的关联…</p> : <>
      {(query || data.references.length > 1 || data.internal?.length) ? <input type="search" className="form-input" value={query}
        aria-label="查找文件关联" placeholder="搜索文件、单元格、采用值或状态" onChange={e => setQuery(e.target.value)} /> : null}
      <div className="workspace-links__summary">
      <p>{keyword && !matches && !internal?.length && !via?.length ? '没有找到相符的关联或原件。'
        : data.internal?.length && !data.references.length ? '此工程没有工作空间外链。'
        : '关联文件 · ' + groups.size + ' 份 · ' + matches + (keyword || onlyUnavailable ? ' / ' + data.references.length : '') + ' 处'}</p>
      {unavailable > 0 && <button type="button" aria-pressed={onlyUnavailable} aria-label="只看不可用的来源"
        onClick={() => setOnlyUnavailable(!onlyUnavailable)}>
        <TriangleAlert size={14} />{unavailable} 处来源不可用 · {onlyUnavailable ? '取消筛选' : '只看这些'}
      </button>}
      </div>
      <div className="workspace-links__results" key={onlyUnavailable + ':' + keyword}>
      {!data.internal?.length && data.references.length === 0 && <p>未找到已保存的关联。Word 和 PPT 可关联 Excel，PPT 还可引用 Word。选中 GLX 内的原件后，在属性中选择「工作空间关联」。</p>}
      <ul>{[...groups].map(([name, items]) => {
        const reverse = items[0].destination === name
        const canOpen = onOpen && (reverse || items.some(item => item.mode !== 'pinned' && item.state !== 'unavailable'))
        const labels = items.map(item => [modeLabel[item.mode], item.commit?.slice(0, 8), stateLabel[item.state]].filter(Boolean).join(' · '))
        const common = new Set(labels).size === 1
        const positions = items.map((item, i) => <div key={i} className="workspace-links__use">
          <span>{item.location}{!common && <small>{labels[i]}</small>}</span>
          {onOpen && <div className="workspace-links__jump">
            {!reverse && item.origin && <button type="button"
              aria-label={('word' in item.origin ? '查看原文 ' : '查看原表 ') + item.source + ' ' + item.location}
              onClick={() => open(item.source, item.origin)}>{'word' in item.origin ? '原文' : '原表'}</button>}
            {item.placement && <button type="button" aria-label={'定位 ' + item.destination + ' ' + item.location}
              onClick={() => open(item.destination, item.placement)}>定位</button>}
          </div>}
        </div>)
        return <li key={name}>
          <div><div><small>{reverse ? '使用此文件' : '引用来源'}</small><b>{name}</b></div>
            {canOpen && <button type="button" aria-label={'打开 ' + name} onClick={() => open(name)}>打开 <ArrowUpRight size={14} /></button>}</div>
          {items.length > 3 && !keyword && !onlyUnavailable
            ? <details><summary>{items.length} 处引用 · {common ? labels[0] : [...new Set(labels)].join('、')}</summary>{positions}</details>
            : <>{positions}{common && <small>{labels[0]}</small>}</>}
          {!reverse && onOpen && items.some(item => item.state === 'unavailable' && item.placement && 'fieldId' in item.placement) &&
            <p>文件改名或移动后，可先定位，再到文稿的关联列表中点「更改」。</p>}
        </li>
      })}</ul>
      {!!via?.length && <section className="workspace-links__chain" aria-label="间接引用">
        <b>间接使用这些文件的文稿和工程</b>
        <p>沿箭头依次核对并保存中间文稿或工程，后续文件才能读到更新。实际变化取决于引用的内容。</p>
        {via.map(({ document, intermediate = [], project, mode }) => {
          const path = [document, ...intermediate].join(' → ')
          return <div key={JSON.stringify([document, ...intermediate, project])}>
            <span>{path} → {project}<small>{mode === 'manual' ? '含手动刷新' : '实时跟随'}</small></span>
            {onOpen && <button type="button" aria-label={'打开 ' + project + '（经' + path + '）'} onClick={() => open(project)}>打开 <ArrowUpRight size={14} /></button>}
          </div>
        })}
      </section>}
      {!!internal?.length && data.internal && <EmbeddedSources sources={data.internal} filtered={internal}
        actions={onPlaceBook && data.projectId ? item => item.format === 'xlsx' && !!(item.views.length || item.readers.length) &&
          <button type="button" onClick={() => onPlaceBook({ projectId: data.projectId!, assetId: item.id, name: item.name })}>
            放入当前 GLX…
          </button> : undefined}
        locate={onOpen && data.projectId
        ? instanceId => open(data.path, { projectId: data.projectId!, instanceId }) : undefined} />}
      {data.skipped.length > 0 && <details><summary>未能读取 {data.skipped.length} 项，结果可能不全</summary>{data.skipped.map(name => <p key={name}>{name}</p>)}</details>}
      </div>
    </>}
    <footer>按工作空间内已保存的 GLX、Word 和 PPT 统计。未保存的修改请在原文档中查看。</footer></>}
  </dialog>, document.body)
}
