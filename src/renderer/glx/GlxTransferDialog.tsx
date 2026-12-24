import { DismissibleError } from '../ui/DismissibleError'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ArrowDown, ArrowRight, ArrowUp, Boxes, FileStack, FolderOpen, GripVertical, RefreshCw, Search, X } from 'lucide-react'
import { modelToProjectData } from '../../core/v2/glxDocumentModel'
import { glxMaterialLocations, glxMaterialUses } from '../../core/v2/glxMaterialIndex'
import { transferSummary, type GlxTransferRequest, type GlxTransferSource } from '../../core/v2/glxTransfer'
import { blocksForPage, type ProjectData } from '../../core/v2/guolingProject'
import { placementTree, type PlacementNode } from '../../core/v2/placementGroups'
import type { DocumentHostAPI } from '../../shared/workbench/desktop'
import type { GlxDocumentScope, GlxTransferSnapshot } from '../../shared/workbench/glxDesktop'
import { GlxPageThumbnail } from './GlxPageThumbnail'
import './GlxPageRail.css'
import './GlxTransferDialog.css'

interface Props {
  api: Pick<DocumentHostAPI, 'list'>
  project: ProjectData
  scope: GlxDocumentScope
  pageId: string
  stateId?: string
  point?: { x: number; y: number }
  initial?: GlxTransferSource
  onClose(): void
  onApply(request: GlxTransferRequest): Promise<void>
}
type Block = ProjectData['canvas']['blocks'][number]
const explain = (error: unknown) => error instanceof Error ? error.message : String(error)
const nameOf = (b: Block) => b.name || b.path.split('/').at(-1) || b.id
function title(s: GlxTransferSnapshot) {
  return s.binding.kind === 'file' ? s.binding.path.split(/[\\/]/).at(-1) : s.binding.suggestedName
}

export function GlxTransferDialog(props: Props) {
  const { api, initial, scope, onClose } = props
  const [list, setList] = useState<GlxTransferSnapshot[]>([])
  const [id, setId] = useState(initial?.documentId ?? '')
  const [revision, reload] = useState(0)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const close = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const focus = document.activeElement
    close.current?.focus()
    return () => { if (focus instanceof HTMLElement && focus.isConnected) focus.focus() }
  }, [])
  useEffect(() => {
    let live = true
    setLoading(true); setError('')
    void api.list().then(snapshots => {
      if (!live) return
      const sources = snapshots.filter(s => s.documentId !== scope.documentId && s.model.resources.glx)
      setList(sources)
      setId(old => sources.some(s => s.documentId === old) ? old : !old ? sources[0]?.documentId ?? '' : '')
      setNotice(id && !sources.some(s => s.documentId === id) ? '之前的来源工程已关闭，请重新选择。' : '')
    }).catch(e => { if (live) setError(explain(e)) }).finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [api, scope.documentId, revision])
  const snapshot = list.find(s => s.documentId === id)
  async function readFile(filename?: string) {
    const desktop = window.desktopAPI
    if (busy || loading || !desktop?.glx) return
    setBusy(true)
    try {
      const path = filename ?? await desktop.pickWorkspaceFile?.()
      if (!path) return
      const source = await desktop.glx({ type: 'transfer-source', ...scope, path })
      if (source.documentId === scope.documentId) throw new Error('请另选一份来源工程。')
      setList(current => [...current.filter(item => !item.sourceFile && item.documentId !== source.documentId), source])
      setId(source.documentId)
      setNotice(''); setError('')
    } catch (e) { setError(explain(e)) }
    finally { setBusy(false) }
  }
  const data = useMemo(() => {
    if (!snapshot) return
    try { return { source: modelToProjectData(snapshot.model) } }
    catch (e) { return { error: explain(e) } }
  }, [snapshot])
  function keyboard(e: KeyboardEvent) {
    e.stopPropagation()
    if (e.key === 'Escape' && !busy && !e.nativeEvent.isComposing) onClose()
    if (e.key !== 'Tab') return
    const controls = e.currentTarget.querySelectorAll<HTMLElement>('button:enabled, input:enabled, select:enabled, summary')
    const first = controls[0], last = controls[controls.length - 1]
    if (e.target === (e.shiftKey ? first : last)) { e.preventDefault(); (e.shiftKey ? last : first)?.focus() }
  }
  return createPortal(<div className="modal-backdrop">
    <section role="dialog" aria-modal="true" aria-label="跨工程复用" className="modal glx-transfer"
      aria-busy={busy || loading} onKeyDown={keyboard}>
      <header>
        <h2 className="modal__title">跨工程复用</h2>
        <label>来源工程<select aria-label="来源工程" value={id} disabled={busy || loading || !list.length}
          onChange={e => { setId(e.target.value); setNotice(''); setError('') }}>
          <option disabled value="">{loading ? '正在读取…' : list.length ? '选择已打开的工程' : '没有其他已打开的 GLX'}</option>
          {list.map((s, i) => <option key={s.documentId} value={s.documentId}>
            {i + 1} · {title(s)}{s.dirty ? '（未保存）' : s.sourceFile ? '（文件）' : ''}
          </option>)}
        </select></label>
        {window.desktopAPI?.pickWorkspaceFile && window.desktopAPI.glx && <button type="button" title="从文件选取 GLX 来源"
          disabled={busy || loading} onClick={() => void readFile()}><FolderOpen size={14}/>选择 GLX</button>}
        <button type="button" title="刷新来源" aria-label="刷新来源" disabled={busy || loading}
          onClick={() => snapshot?.sourceFile ? void readFile(snapshot.sourceFile) : reload(n => n + 1)}>
          <RefreshCw size={14}/></button>
        <button ref={close} type="button" title="关闭" aria-label="关闭跨工程复用" disabled={busy} onClick={onClose}><X size={16}/></button>
      </header>
      {error || data?.error ? <div className="glx-transfer-empty">
        <DismissibleError key={revision} message={error || data?.error} />
        请切换或刷新来源工程。
      </div>
        : snapshot && data?.source ? <Transfer key={JSON.stringify(snapshot.sourceFile
          ? [snapshot.sourceFile, data.source.manifest.projectId] : [snapshot.documentId, snapshot.epoch])}
          {...props} source={data.source} snapshot={snapshot} busy={busy || loading} setBusy={setBusy} />
        : <p className="glx-transfer-empty" role="status">{loading ? '正在读取已打开的工程…'
          : notice || (window.desktopAPI?.pickWorkspaceFile ? '选择 GLX 文件，或在此窗口打开另一份工程后刷新来源。'
            : '在同一窗口打开另一个 GLX 工程，再刷新来源。')}</p>}
    </section>
  </div>, document.body)
}

function Transfer({ project, snapshot, source, initial, pageId, point, stateId, onApply, onClose, busy, setBusy }: Props & {
  snapshot: GlxTransferSnapshot; source: ProjectData; busy: boolean; setBusy(value: boolean): void
}) {
  const { documentId, epoch, revision: baseRevision } = snapshot
  const { pages } = source.deck
  const seed = initial?.documentId === documentId && initial.epoch === epoch ? initial : undefined
  const [page, setPage] = useState(seed?.pageId || source.canvas.blocks[0]?.pageId || pages[0].id)
  const [byPage, setByPage] = useState(!seed && (!!snapshot.sourceFile || !source.canvas.blocks.length))
  const [selection, select] = useState<string[]>(seed?.blockIds ?? [])
  const [order, setOrder] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [withBooks, include] = useState(false)
  const [showFiles, revealFiles] = useState(false)
  const [picks, pick] = useState<Record<string, string | null>>({})
  const [error, setError] = useState('')
  const [drag, setDrag] = useState<number>()
  const [over, setOver] = useState<number>()
  const current = pages.find(p => p.id === page) ?? pages[0]
  const blocks = useMemo(() => blocksForPage(source, current.id).reverse(), [source, current.id])
  const visible = (byPage ? order : selection).filter(id => (byPage ? pages : blocks).some(p => p.id === id))
  const missing = (byPage ? order : selection).length - visible.length
  const term = query.trim().toLocaleLowerCase()
  const matches = (...fields: Array<string | undefined>) => fields.join(' ').toLocaleLowerCase().includes(term)
  const results = byPage
    ? pages.filter(p => matches(p.title, p.path, p.chapter, ...p.chapterPath ?? [])).map(p => p.id)
    : blocks.filter(b => matches(nameOf(b), b.path, b.id)).map(b => b.id)
  const identical = !!seed && seed.baseRevision === baseRevision && !byPage && page === seed.pageId &&
    visible.length === seed.blockIds.length && visible.every(id => seed.blockIds.includes(id))
  const cut = !!seed?.cut && identical
  const uses = useMemo(() => showFiles ? glxMaterialUses(source) : undefined, [showFiles, source])
  const request = useMemo<GlxTransferRequest>(() => ({
    ...(snapshot.sourceFile && { sourceFile: snapshot.sourceFile }),
    source: { documentId, epoch, baseRevision, pageId: byPage ? visible[0] : current.id,
      blockIds: byPage ? [] : visible, ...(cut && { cut: true }) },
    pageId, ...(byPage ? { pages: visible } : { point, stateId }), includeBooks: withBooks,
  }), [snapshot, pageId, point, stateId, cut, byPage, page, order, selection, withBooks])
  const preview = useMemo(() => {
    if (!request.pages?.length && !request.source.blockIds.length) return
    try {
      const plain = transferSummary(source, { ...request, includeBooks: false })
      const books = plain.books.filter(path => !plain.files.includes(path))
      return { summary: request.includeBooks ? transferSummary(source, request) : plain, books }
    }
    catch (e) { return { error: explain(e) } }
  }, [source, request])
  const summary = preview?.summary
  const additional = byPage ? [] : summary?.blockIds.filter(id => !visible.includes(id)) ?? []
  const targets = new Map<string, string[]>()
  const warnings = new Set<string>()
  for (const link of summary?.routes ?? []) {
    if (link.readonly) warnings.add(link.label)
    else targets.set(link.to, [...targets.get(link.to) ?? [], link.label])
  }
  const redirects = Object.fromEntries([...targets.keys()].filter(id => Object.hasOwn(picks, id)).map(id => [id, picks[id]]))
  const unresolved = targets.size - Object.keys(redirects).length
  const target = project.deck.pages.find(p => p.id === pageId)
  const name = (id: string) => pages.find(p => p.id === id)?.title || id
  const actions = byPage ? setOrder : select
  function change(ids: string[], add: boolean) {
    actions(add ? [...new Set([...visible, ...ids])] : visible.filter(id => !ids.includes(id)))
    setError('')
  }
  function move(from: number, to: number) {
    if (from === to || !visible[from]) return
    const next = [...visible]
    next.splice(to, 0, ...next.splice(from, 1))
    setOrder(next)
  }
  async function apply() {
    if (!summary || unresolved || busy || !visible.length) return
    setBusy(true); setError('')
    try { await onApply({ ...request, redirects }) }
    catch (e) { setError(explain(e)) }
    finally { setBusy(false) }
  }
  const row = (b: Block) => <label key={b.id} className="glx-transfer-row" data-selected={visible.includes(b.id)}>
    <input type="checkbox" checked={visible.includes(b.id)} onChange={e => change([b.id], e.target.checked)}/>
    <span><b>{nameOf(b)}</b><small>{b.global ? '跨页 · ' : ''}{b.hidden ? '编辑隐藏 · ' : ''}{b.path}</small></span>
  </label>
  function tree(node: PlacementNode): ReactNode {
    if ('id' in node) return row(node)
    const group = node.members
    return <section key={node.key} style={node.path.length > 1 ? { marginLeft: 12 } : undefined}>
      <label className="glx-transfer-group">
        <input type="checkbox" checked={group.every(item => visible.includes(item.id))}
          ref={el => { if (el) el.indeterminate = group.some(item => visible.includes(item.id)) && !el.checked }}
          onChange={e => change(group.map(item => item.id), e.target.checked)}/>
        组合 {node.index} · {group.length} 个对象
      </label>{node.children.map(tree)}
    </section>
  }
  return <>
    <fieldset disabled={busy} onChange={() => setError('')}>
      <div className="glx-transfer-pick">
        <nav>{([false, true] as const).map(mode => <button key={String(mode)} type="button"
          aria-pressed={byPage === mode} onClick={() => { setByPage(mode); setQuery(''); setError('') }}>
          {mode ? <FileStack size={15}/> : <Boxes size={15}/>}{mode ? '整页与多页' : '对象组合'}
        </button>)}</nav>
        {!byPage && <select aria-label="来源页" value={current.id}
          onChange={e => { setPage(e.target.value); select([]); setQuery('') }}>
          {pages.map((p, i) => <option key={p.id} value={p.id}>{i + 1} · {p.title}</option>)}
        </select>}
        <label className="glx-transfer-search"><Search size={14}/>
          <input type="search" value={query} aria-label="搜索可复用内容" placeholder={byPage ? '搜索页面或章节' : '搜索对象或原件'}
            onChange={e => setQuery(e.target.value)}/></label>
        <div className="glx-transfer-tools">
          <span>{results.length} {byPage ? '页' : '个对象'}</span>
          <button type="button" disabled={!results.length} onClick={() => change(results, true)}>{term ? '全选结果' : '全选'}</button>
          <button type="button" disabled={!visible.length} onClick={() => actions([])}>清空</button>
        </div>
        <div className="glx-transfer-rows">
          {byPage ? pages.map((p, i) => results.includes(p.id) && <label key={p.id} className="glx-transfer-row" data-selected={visible.includes(p.id)}>
            <input type="checkbox" checked={visible.includes(p.id)} onChange={e => change([p.id], e.target.checked)}/>
            <GlxPageThumbnail project={source} page={p}/>
            <span><b>{i + 1} · {p.title}</b><small>{p.chapterPath?.join(' / ') || p.chapter || p.path}</small></span>
          </label>) : term ? blocks.filter(b => results.includes(b.id)).map(row) : placementTree(blocks).map(tree)}
          {!results.length && <p>{term ? '没有匹配项。' : '本页没有独立放置的对象，可切换到整页。'}</p>}
        </div>
      </div>
      <div className="glx-transfer-preview">
        <div className="glx-transfer-target"><b>{source.manifest.title}</b><ArrowRight size={15}/>
          <b>{project.manifest.title} · {target?.title}{byPage ? ' 之后' : ''}</b></div>
        {cut && <p>先在当前工程创建副本，成功后再确认清除来源。</p>}
        {seed && seed.baseRevision !== baseRevision && <p>来源有新修改，当前预览使用最新稿，仅创建副本。</p>}
        {!!missing && <p>来源中有 {missing} 项已移除，请核对剩余选择。</p>}
        {!visible.length && <p className="glx-transfer-empty">{byPage ? '勾选来源页，再拖动调整插入顺序。' : '勾选对象或组合，查看需要一起带入的文件和跳转。'}</p>}
        <DismissibleError message={preview?.error} />
        {summary && <>
          <strong>{byPage ? '插入顺序' : '已选对象'} · {visible.length}</strong>
          {byPage ? <ol>{visible.map((id, i) => <li key={id} draggable={!busy} data-over={over === i} onDragStart={e => {
            setDrag(i); e.dataTransfer.setData('application/x-glx-page-order', id)
          }} onDragOver={e => { if (drag !== undefined) { e.preventDefault(); setOver(i) } }}
            onDrop={e => { e.preventDefault(); if (drag !== undefined) move(drag, i); setOver(undefined); setDrag(undefined) }}
            onDragEnd={() => { setOver(undefined); setDrag(undefined) }}>
            <GripVertical size={13}/><span>{i + 1} · {name(id)}</span>
            <button type="button" aria-label={'上移 ' + name(id)} disabled={!i} onClick={() => move(i, i - 1)}><ArrowUp size={14}/></button>
            <button type="button" aria-label={'下移 ' + name(id)} disabled={i === visible.length - 1} onClick={() => move(i, i + 1)}><ArrowDown size={14}/></button>
            <button type="button" aria-label={'移除 ' + name(id)} onClick={() => change([id], false)}><X size={14}/></button>
          </li>)}</ol> : <p>{blocks.filter(b => visible.includes(b.id)).map(nameOf).join('、')}</p>}
          {!!additional.length && <p>同时带入锚框或拖入目标　{blocks.filter(b => additional.includes(b.id)).map(nameOf).join('、')}</p>}
          {!!preview?.books?.length && <label className="glx-transfer-books">
            <input type="checkbox" checked={withBooks} onChange={e => include(e.target.checked)}/>
            <span>带上关联工作簿<small>{preview.books.join('、')}</small>
              <small>{withBooks ? '副本中的读数关联到新表。' : '不带表时，公开读数保留当前值。'}</small></span>
          </label>}
          {!!targets.size && <strong>范围外的跳转 · {targets.size}</strong>}
          {[...targets].map(([id, labels]) => <label key={id} className="glx-transfer-redirect">
            <span>{name(id)}<small>{[...new Set(labels)].join('、')}</small></span>
            <select aria-label={'替换去向 · ' + name(id)} value={!Object.hasOwn(picks, id) ? '' : picks[id] === null ? 'none' : 'to:' + picks[id]}
              onChange={e => pick({ ...picks, [id]: e.target.value === 'none' ? null : e.target.value.slice(3) })}>
              <option value="" disabled>选择去向</option><option value="none">解除跳转</option>
              {project.deck.pages.map((p, i) => <option key={p.id} value={'to:' + p.id}>{i + 1} · {p.title}</option>)}
            </select></label>)}
          {!!warnings.size && <p>原件程序中的去向需在源码核对　{[...warnings].join('、')}</p>}
          <details open={showFiles} onToggle={e => revealFiles(e.currentTarget.open)}>
            <summary>附带文件与来源中的使用处 · {summary.files.length}</summary>
            {uses && summary.files.map(path => <div className="glx-transfer-use" key={path}>
              <b>{path}</b><small>{glxMaterialLocations(uses, path).map(use => use.label).join('、') || '随原件带入'}</small>
            </div>)}
          </details>
          <p>副本不会自动跟随。{summary.files.some(path => !source.manifest.media?.includes(path))
            ? (snapshot.sourceFile ? '本次编辑期间可从所选文件审阅更新。' : '请保持来源工程打开。') +
              '在“来源与外改”中选择“跨稿副本”，点击“审阅更新”。'
            : '仅取用流式媒体时，如需更新，请重新取材。'}</p>
        </>}
      </div>
    </fieldset>
    <footer>
      {error ? <DismissibleError message={error} onDismiss={() => setError('')} />
        : <span role="status">{busy ? '正在处理…' : unresolved ? '还需处理 ' + unresolved + ' 个去向'
          : summary ? summary.blockIds.length + ' 个对象 · ' + summary.files.length + ' 个文件' : ''}</span>}
      <button type="button" disabled={busy} onClick={onClose}>取消</button>
      <button type="button" disabled={busy || !summary || !!unresolved || !target} className="glx-transfer-submit" onClick={apply}>
        {byPage ? '插入页面副本' : '放入对象副本'}</button>
    </footer>
  </>
}
