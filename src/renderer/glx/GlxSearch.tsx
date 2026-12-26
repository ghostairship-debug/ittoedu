import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ArrowRight, ClipboardCheck, Download, Search, SquareTerminal, X } from 'lucide-react'
import type { ProjectData } from '../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import type { DocumentSnapshot } from '../../shared/workbench/document'
import { previewIssues } from './glxPreviewIssues'
import { originalLabels } from './glxOriginalLabels'
import { encodeValue } from './glxSearchSource'
import { backgroundChanges, priorText, searchChanges, searchIndex, searchMatches, type GlxSearchChange, type GlxSearchTarget,
  type SearchFilter, type SearchHistory, type SearchMatch } from './glxSearchIndex'
import './GlxSearch.css'

export interface GlxSearchProps {
  previewRoot?: RefObject<HTMLElement | null>
  open: boolean; project: ProjectData; revision: number; pageId: string; selectedPages?: readonly string[]
  activeSource?: string; drafts?: Record<string, string>; undoHead?: DocumentSnapshot['undoHead']
  pausedPageId?: string; readOnly?: boolean; initialMode?: 'search' | 'check'
  commands?: { label: string; file?: { name: string; path: string; current: boolean }; run(query?: string): void }[]
  onClose(): void
  onLocate(target: GlxSearchTarget): void
  onEdit(changes: GlxSearchChange[], expectedRevision: number, operations?: ProjectEditInput['operations']): Promise<void>
}
const names = { all: '全部', text: '正文', source: '源码', file: '文件与素材', usage: '使用处', manual: '手改', color: '颜色', font: '字体', size: '字号',
  page: '页面与图层', data: '读数', program: '程序', change: '改前值', issue: '检查' }
type Kind = SearchFilter['kind']
const kinds = (Object.keys(names) as Kind[]).filter(kind => kind !== 'issue')
const palette = (kind: Kind) => kind === 'color' || kind === 'font' || kind === 'size'
const checkScope = '检查可识别的源码、依赖、联动字段和出口，并列出当前预览已发生的错误。其他运行路径仍须试运行。'

function exportReport(title: string, revision: number, rows: SearchMatch[], skipped: string[]) {
  const report = {
    作品: title, 修订: revision, 检查范围: checkScope, 未解析的大文件: skipped,
    当前筛选: rows.map(row => ({
      状态: row.issue === 'error' ? '已发现' : '未验证', 原件: row.path, 行号: row.line,
      使用处: row.places.map(p => p.title), 依据: row.label, 建议: row.value,
    })),
  }
  const bytes = new TextEncoder().encode(JSON.stringify(report, null, 2))
  return window.desktopAPI.exportBinary({ extension: 'json', suggestedName: title + ' · 工程检查', bytes })
}

function Preview({ row, replacement }: { row: SearchMatch; replacement?: string }) {
  if (row.issue) return <span className="glx-find-text">{row.value}</span>
  const { at, length, value } = row
  const cropped = at + length > 116 && !at
  return <span className="glx-find-text">
    {row.kind === 'color' && <i style={{ backgroundColor: value }} />}
    {row.precedingText && at <= 35 && row.precedingText + ' '}
    {at > 35 && '…'}{value.slice(Math.max(0, at - 35), at)}
    <mark>{value.slice(at, at + Math.min(length, 116))}{cropped && '…'}</mark>
    {replacement !== undefined && <strong> → {replacement || '删除这一处'}</strong>}
    {value.slice(at + length, at + length + 46)}{value.length > at + length + 46 && '…'}
  </span>
}

/** Mounted once per document so a trip to the source does not discard the
 * current query or scroll position. Only index an open search, never on save. */
export function GlxSearch({ open, project, revision, pageId: ownerPageId, activeSource, selectedPages, pausedPageId, readOnly, drafts, undoHead,
  initialMode = 'search', commands, onEdit, onLocate, onClose, previewRoot }: GlxSearchProps) {
  const [kind, setKind] = useState<Kind>('all')
  const [query, setQuery] = useState(''), [replacement, replace] = useState('')
  const [exact, setExact] = useState(false)
  const [check, setCheck] = useState(false)
  const [scope, setScope] = useState<'page' | 'chosen' | 'all'>('all')
  const [pages, pickPages] = useState<string[]>([])
  const [shared, allowShared] = useState(false), [large, readLarge] = useState(false)
  const [selected, select] = useState(new Set<string>())
  const [busy, setBusy] = useState(false), [notice, notify] = useState('')
  const [count, show] = useState(80)
  const input = useRef<HTMLInputElement>(null), list = useRef<HTMLDivElement>(null)
  const origin = useRef<HTMLElement | null>(null)
  const scroll = useRef(0), sending = useRef(false), resumeCheck = useRef(false)
  const previous = useRef({ project, revision, undoHead })
  const [changes, setChanges] = useState<SearchHistory[]>([])
  useEffect(() => {
    if (previous.current.project === project) return
    const { project: old, revision: oldRevision, undoHead: oldHead } = previous.current
    previous.current = { project, revision, undoHead }
    if (project.manifest.projectId !== old.manifest.projectId) { setChanges([]); return }
    const human = undoHead?.actor === 'human' && revision === oldRevision + 1 && undoHead.operationId !== oldHead?.operationId
    const edits = priorText(old, project, revision, human)
    setChanges(items => !edits.length && !items.length ? items : [...edits, ...items.map(item =>
      item.revision === oldRevision && project.files[item.path] === old.files[item.path] ? { ...item, revision } : item)].slice(0, 80))
  }, [project, revision, undoHead])
  useLayoutEffect(() => {
    if (!open) return
    origin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setCheck(initialMode === 'check' || resumeCheck.current)
    resumeCheck.current = false
    input.current?.focus()
    input.current?.select()
    if (list.current) list.current.scrollTop = scroll.current
  }, [open, initialMode])
  useLayoutEffect(() => {
    // Applying a replacement disables the focused button, which drops focus onto the document.
    if (open && !busy && document.activeElement === document.body) input.current?.focus()
  }, [open, busy])
  const index = useMemo(() => open ? searchIndex(project, large, changes, revision, drafts) : undefined,
    [open, project, large, changes, revision, drafts])
  const sourceLabel = useMemo(() => index && originalLabels([...index.placements.keys()], 'path', project.deck.pages),
    [index, project.deck.pages])
  // A source tab can belong to a different page from the editor's preview.
  // Shared sources have no single page of their own, so keep the opening context.
  const uses = activeSource ? index?.placements.get(activeSource) : undefined
  const pageId = uses?.length && uses.every(p => p.pageId === uses[0].pageId) ? uses[0].pageId : ownerPageId
  const targets = scope === 'page' ? [pageId] : scope === 'chosen' ? pages : undefined
  const scopeKey = JSON.stringify(targets)
  useLayoutEffect(() => {
    select(new Set())
    scroll.current = 0
    if (list.current) list.current.scrollTop = 0
  }, [query, kind, check, scopeKey, revision, large, shared, exact])
  // The confirmed revision can land in the same React update as our success
  // message. Only a new search or selection clears that receipt.
  useLayoutEffect(() => { notify('') }, [query, kind, check, scopeKey, large, shared, exact, open])
  const filter = check ? 'issue' : kind
  const entries = useMemo(() => {
    if (!index || !check || !previewRoot?.current) return index?.entries
    const issues = previewIssues(previewRoot.current, project.files)
    return index.entries.concat(issues.map(({ blockId, ...issue }) => ({
      ...issue, kind: 'issue' as const, issue: 'error' as const,
      uses: index.placements.get(issue.path)?.filter(p => p.pageId === ownerPageId && p.blockId === blockId) ?? [],
    })))
  }, [index, check, previewRoot, project.files, ownerPageId])
  const rows = useMemo(() => entries ? searchMatches(entries, {
    query: check ? '' : query, kind: filter, pages: targets, shared, exact,
  }) : [], [entries, query, filter, check, scopeKey, shared, exact])
  if (!open || !index) return null
  const at = targets?.length === 1 ? project.deck.pages.findIndex(p => p.id === targets[0]) : -1
  const pageLabel = at >= 0 ? '第 ' + (at + 1) + ' 页 · ' + project.deck.pages[at].title : undefined
  const available = (row: SearchMatch) => !readOnly && !!row.edit && !row.reason
  const picked = rows.filter(row => selected.has(row.key) && available(row))
  // Keep unlike replacements apart: a new font name should never become text.
  const group = picked[0]?.kind
  const eligible = (row: SearchMatch) => available(row) && (!group || group === row.kind)
  const style = palette(kind)
  const collection = kind === 'font' || kind === 'color' ? kind : undefined
  const saved = collection ? project.deck.palette?.[collection] ?? [] : []
  const collectionName = kind === 'color' ? '工程色板' : '工程字体'
  const presets = style ? [...new Set(index.entries.filter(f => f.kind === kind &&
    (!targets || f.uses.some(p => targets.includes(p.pageId)))).map(f => f.value))] : []
  const listing = filter === 'text' && !query
  const term = listing ? picked[0]?.value.trim() : undefined
  const all = rows.filter(row => eligible(row) && !row.hidden && row.kind === (group ?? (style ? kind : 'text')) &&
    (!listing || term === row.value.trim()))
  const hasAll = all.length > 0 && all.every(row => selected.has(row.key))
  const fileSearch = commands?.find(item => item.label === '搜索工作空间文件')
  const current = commands?.find(item => item.file?.current)?.file
  const commandsFound = filter !== 'all' ? [] : (commands ?? []).filter(item =>
    item !== fileSearch && item.label.toLowerCase().includes(query.toLowerCase()))
  const errors = rows.filter(row => row.issue === 'error').length
  const pickedFiles = new Set(picked.filter(row => !row.background).map(row => row.path)).size
  function dismiss() {
    onClose()
    origin.current?.focus({ preventScroll: true })
  }
  function choose(row: SearchMatch) {
    const next = new Set(selected)
    if (next.has(row.key)) next.delete(row.key)
    else next.add(row.key)
    select(next)
    notify('')
  }
  function locate(row: SearchMatch, placement?: SearchMatch['places'][number]) {
    resumeCheck.current = check
    const use = placement ?? row.places.find(p => p.pageId === pageId) ?? row.places[0]
    const { path, from, to, cell } = row
    if (row.binding && !placement) { onClose(); onLocate({ path, binding: row.binding }); return }
    if ((placement || row.background) && use) {
      const page = project.deck.pages.find(p => p.id === use.pageId)!
      const block = project.canvas.blocks.find(b => b.id === use.blockId)
      dismiss()
      onLocate({ path: block?.path ?? page.path, pageId: use.pageId, blockId: use.blockId })
      return
    }
    const owns = use?.blockId ? project.canvas.blocks.find(b => b.id === use.blockId)?.path === path
      : project.deck.pages.find(p => p.id === use?.pageId)?.path === path
    const source = drafts?.[path] ?? project.files[path]
    const exact = row.kind === 'text' && from !== undefined && typeof source === 'string' && source.slice(from, to) === row.value
    const start = from ?? (typeof source === 'string' && ['file', 'change', 'manual', 'issue'].includes(row.kind) ? 0 : undefined)
    onClose()
    onLocate({ path, ...(owns && { pageId: use.pageId, blockId: use.blockId }),
      from: exact ? from! + row.at : start, to: exact ? from! + row.at + row.length : to ?? start, cell, sheet: row.sheet })
  }
  async function updatePalette(remove?: string) {
    if (!collection || sending.current || readOnly) return
    sending.current = true; setBusy(true)
    try {
      const list = { color: [], font: [], ...project.deck.palette }
      const value = remove ?? encodeValue({ kind: collection, edit: collection, label: collectionName, value: '' }, replacement || query)
      if (!remove && saved.includes(value)) return notify('已在' + collectionName + '中。')
      list[collection] = remove ? saved.filter(item => item !== value) : [...saved, value]
      await onEdit([], revision, [{ op: 'page.update', pageId, patch: {},
        palette: list.color.length || list.font.length ? list : null }])
      notify(remove ? '已从' + collectionName + '移除，已有样式保持不变。' : '已加入' + collectionName + '。')
    } catch (err) { notify(err instanceof Error ? err.message : '请检查样式。') }
    finally { sending.current = false; setBusy(false) }
  }
  async function apply() {
    if (sending.current || !picked.length || readOnly) return
    sending.current = true; setBusy(true)
    try {
      const operations = backgroundChanges(project, picked, replacement)
      const patches = searchChanges(project, picked.filter(row => !row.background), replacement)
      if (!patches.length && !operations.length) return notify('选择的内容没有变化。')
      await onEdit(patches, revision, operations.length ? operations : undefined)
      select(new Set())
      notify('已修改 ' + [patches.length && patches.length + ' 份原件', operations.length && operations.length + ' 处背景']
        .filter(Boolean).join('、') + '，可一次撤销。')
    } catch (err) {
      notify(err instanceof Error ? err.message : '未完成替换，请检查原稿。')
    } finally {
      sending.current = false; setBusy(false)
    }
  }
  function keyboard(e: KeyboardEvent) {
    e.stopPropagation()
    if (busy || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
    if (e.key === 'Escape') { e.preventDefault(); dismiss(); return }
    if (e.key === 'Enter' && e.target === input.current) {
      e.preventDefault()
      if (rows[0]) locate(rows[0])
      else if (query.trim()) list.current?.querySelector<HTMLButtonElement>('[data-search-default]')?.click()
      return
    }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && list.current && input.current) {
      const results = [input.current, ...list.current.querySelectorAll<HTMLButtonElement>('.glx-find-result:enabled,.glx-find-command:enabled')]
      const position = results.indexOf(e.target as HTMLInputElement | HTMLButtonElement)
      if (position < 0) return
      e.preventDefault()
      const next = position + (e.key === 'ArrowDown' ? 1 : -1)
      results[(next + results.length) % results.length].focus()
      return
    }
    if (e.key !== 'Tab') return
    const items = e.currentTarget.querySelectorAll<HTMLElement>('button:enabled,input:enabled,select:enabled,summary')
    const first = items[0], last = items[items.length - 1]
    if (e.target === (e.shiftKey ? first : last)) { e.preventDefault(); (e.shiftKey ? last : first)?.focus() }
  }
  const suggest = !rows.length && !!query.trim()
  const workspaceFallback = suggest && !commandsFound.length && !index.deferred.length
  const commandsFirst = filter === 'all' && !query
  const shortcuts = <>
    {commandsFound.map((command, index) => <button className="glx-find-command" key={command.label}
      data-search-default={suggest && command.file && index === 0 ? '' : undefined} title={command.file?.path || undefined}
      onClick={() => { onClose(); command.run() }} disabled={busy}>
      <SquareTerminal size={15} />
      <span>{command.file ? '打开 ' + command.file.name : command.label}</span>
      {command.file?.current && <small>当前工程</small>}
      {suggest && command.file && index === 0 && <kbd>Enter</kbd>}
      <ArrowRight size={14} />
    </button>)}
    {!check && fileSearch && <button className="glx-find-command" disabled={busy}
      data-search-default={workspaceFallback ? '' : undefined} aria-label={fileSearch.label}
      onClick={() => { onClose(); fileSearch.run(query) }}>
      <Search size={15} /><span>{fileSearch.label}{query.trim() && ' · ' + query}</span>
      {workspaceFallback && <kbd>Enter</kbd>}<ArrowRight size={14} /></button>}
  </>
  return createPortal(<div className="modal-backdrop glx-find-back" onMouseDown={event => {
    if (!busy && event.target === event.currentTarget) { event.preventDefault(); dismiss() }
  }}>
    <section role="dialog" aria-modal="true" aria-label="工程查找与检查" className="glx-find" onKeyDown={keyboard}>
      <header>
        <Search size={18} />
        <input ref={input} aria-label="查找工程内容" value={query} onChange={e => { setCheck(false); setExact(false); setQuery(e.target.value) }}
          placeholder={kind === 'source' ? '搜索所有源码和未应用草稿' : kind === 'usage' ? '查找哪些文件引用了此原件' : '搜索正文、源码、文件、图层、读数或命令'} disabled={busy} />
        <span className="glx-find-current" aria-label="当前工程" title={current?.path || project.manifest.title}>
          {current?.name || project.manifest.title}
        </span>
        <button type="button" aria-pressed={check} onClick={() => setCheck(!check)}>
          <ClipboardCheck size={15} />{check ? '返回查找' : '工程检查'}</button>
        <button aria-label="关闭查找" disabled={busy} onClick={dismiss}><X size={17} /></button>
      </header>
      {!check && <nav aria-label="搜索类型">{kinds.map(key => <button key={key} aria-pressed={key === kind}
        onClick={() => { if (style && key !== kind) setQuery(''); setExact(false); setKind(key); replace('') }}>{names[key]}</button>)}</nav>}
      <div className="glx-find-scope">
        <select aria-label="查找范围" value={scope} onChange={event => {
          const next = event.target.value as typeof scope
          if (next === 'chosen') pickPages(selectedPages?.length ? [...selectedPages] : [pageId])
          setScope(next)
        }}><option value="all">全作</option><option value="page">本页</option><option value="chosen">指定页</option></select>
        {scope === 'chosen' && <details><summary>已选 {pages.length} 页</summary><div>
          {project.deck.pages.map((p, i) => <label key={p.id}><input type="checkbox" checked={pages.includes(p.id)}
            onChange={e => pickPages(e.target.checked ? [...pages, p.id] : pages.filter(id => id !== p.id))} />{i + 1} · {p.title}</label>)}
        </div></details>}
        {pageLabel && <strong className="glx-find-page" title={pageLabel}>{pageLabel}</strong>}
        {check ? <><span>{errors} 个已发现问题 · {rows.length - errors} 个未验证</span>
          <button disabled={busy} onClick={async () => {
            setBusy(true)
            notify('')
            try {
              const saved = await exportReport(project.manifest.title, revision, rows, index.deferred)
              if (saved) notify('检查清单已导出至 ' + saved.path)
            } catch (err) { notify(err instanceof Error ? err.message : '未能导出检查清单，请重试。') }
            finally { setBusy(false) }
          }}><Download size={14} />导出清单</button></>
          : <><label><input type="checkbox" checked={shared} onChange={e => allowShared(e.target.checked)} />允许修改共用原件</label>
            <span>{!rows.length && commandsFound.length ? commandsFound.length + ' 个文件或命令' : rows.length + ' 条结果'}</span>
            {drafts && !!Object.keys(drafts).length && <span>未应用草稿可查找，替换请在源码中进行</span>}
            {all.length > (listing ? 1 : 0) && <button onClick={() => {
              const next = new Set(selected)
              for (const row of all) if (hasAll) next.delete(row.key); else next.add(row.key)
              select(next)
            }}>{hasAll ? listing ? '取消同文选择' : '取消全选' : '全选' + (listing ? '同文' : names[all[0].kind]) + ' ' + all.length}</button>}</>}
      </div>
      {collection && !check && <div className="glx-find-palette" aria-label={collectionName}>
        <button disabled={busy || readOnly || !(replacement || query).trim()} onClick={() => updatePalette()}
          title={'保存' + (replacement ? '替换值' : '查找值') + '供全作复用'}>加入{collectionName}</button>
        {saved.map(value => <span className="glx-find-swatch" key={value}>
          <button disabled={busy || readOnly} aria-label={'替换为 ' + value} aria-pressed={replacement === value}
            onClick={() => { replace(value); notify('') }}>
            {collection === 'color' && <i style={{ backgroundColor: value }} />}{value}
          </button>
          <button disabled={busy || readOnly} aria-label={'从' + collectionName + '移除 ' + value}
            onClick={() => updatePalette(value)}><X size={12}/></button>
        </span>)}
      </div>}
      {style && !check && presets.length > 0 && <div className="glx-find-palette" aria-label="工程样式">
        {presets.map(value => <button key={value} aria-pressed={exact && value === query} onClick={() => {
          setExact(true)
          setQuery(exact && value === query ? '' : value)
        }}>
          {kind === 'color' && <i style={{ backgroundColor: value }} />}{value}</button>)}
      </div>}
      <div className="glx-find-list" ref={list} data-query={!!query.trim() && !check} onScroll={e => { scroll.current = e.currentTarget.scrollTop }}>
        {check && <p>{checkScope}</p>}
        {!check && (kind === 'manual' || kind === 'change') && <p>包含本次打开期间的修改和原件内保留的记录。直接写入源码的修改在重开后不保留历史。</p>}
        {commandsFirst && shortcuts}
        {index.deferred.length > 0 && <button onClick={() => readLarge(true)}>继续检索 {index.deferred.length} 份大文件</button>}
        {!rows.length && !commandsFound.length && <p>{check ? '本范围已解析内容中暂无记录。' : '当前范围没有匹配内容，请调整关键词或范围。'}</p>}
        {rows.slice(0, count).map(row => <article key={row.key}>
          {row.edit && !check && <input type="checkbox" checked={selected.has(row.key)} disabled={!eligible(row) || busy}
            aria-label={'选择 ' + row.path + ' ' + row.value.slice(0, 56) + ' 第 ' + ((row.from ?? 0) + row.at + 1) + ' 字符'}
            aria-description={[row.places[0]?.title, row.precedingText].filter(Boolean).join(' · ')}
            onChange={() => choose(row)} />}
          <div><button className="glx-find-result" onClick={() => locate(row)} disabled={busy}>
            <small title={row.path}>{row.issue ? row.issue === 'error' ? '已发现' : '未验证' : names[row.kind]}
              {' · '}{row.label}{row.kind !== 'usage' && !row.binding && '　' + (row.kind === 'text' && sourceLabel && row.path.startsWith('web/') ? sourceLabel(row.path) : row.path)}
              {row.line && ' · 第 ' + row.line + ' 行'}{row.hidden && ' · 初始隐藏'}{row.hidden && eligible(row) && ' · 请单独勾选'}
              {row.occurrence && ' · 同文 ' + row.occurrence.index + '/' + row.occurrence.total}
              {row.reason && ' · ' + row.reason}</small>
            <Preview row={row} replacement={selected.has(row.key) ? replacement : undefined} />
          </button>
          {(row.uses.length > 0 || row.targetPath || row.kind === 'file') && <div className="glx-find-uses">
            {row.targetPath && <button disabled={busy} onClick={() => {
              onClose()
              const path = row.targetPath!
              onLocate({ path, ...(typeof (drafts?.[path] ?? project.files[path]) === 'string' && { from: 0, to: 0 }) })
            }}>打开被引用原件</button>}
            {row.kind === 'file' && index.entries.some(item => item.targetPath === row.path) &&
              <button disabled={busy} onClick={() => { setKind('usage'); setQuery(row.path); setExact(true) }}>查使用处</button>}
            {row.shared && <b>共用 {row.uses.length} 处{row.extra ? ' · 另影响范围外 ' + row.extra + ' 处' : ''}</b>}
            {row.places.map(p => <button key={JSON.stringify([p.pageId, p.blockId, p.title])} title="回到画布位置"
              disabled={busy} onClick={() => locate(row, p)}>
              {p.title}{p.pageId === pausedPageId && ' · 有现场'}</button>)}
            {!readOnly && !busy && row.innerPage && !drafts?.[row.path] && row.places.map(p =>
              !p.blockId && project.deck.pages.some(page => page.id === p.pageId && page.path === row.path) &&
              <button key={'inner-' + p.pageId} title={p.title} onClick={() => {
                onClose()
                onLocate({ path: row.path, pageId: p.pageId, innerPage: row.innerPage })
              }}>{'disclosure' in row.innerPage! ? row.innerPage.disclosure.name === 'dialog' ? '查看弹窗' : '展开段落' : '打开内页'}</button>)}
          </div>}</div>
        </article>)}
        {count < rows.length && <button onClick={() => show(count + 100)}>显示更多结果</button>}
        {!commandsFirst && shortcuts}
      </div>
      {!check && !['source', 'usage', 'manual', 'change', 'file'].includes(kind) && <footer>
        <span>{picked.length ? '选中 ' + picked.length + ' 处' + (pickedFiles ? ' · ' + pickedFiles + ' 份原件' : '') : readOnly ? '只读' : '勾选要替换的内容'}</span>
        <input aria-label="替换为" value={replacement} disabled={busy || readOnly} placeholder={group === 'size' ? '输入字号，如 18px' : '替换为…'}
          onChange={e => { replace(e.target.value); notify('') }} />
        <button className="glx-find-apply" disabled={busy || !picked.length || !replacement && group !== 'text'} onClick={apply}>
          {!replacement && group === 'text' ? '删除选中文字' : '替换所选'}</button>
      </footer>}
      {(notice || picked.length > 0) && <aside role="status">
        {notice || (picked.some(r => r.shared || r.theme) ? '将修改共用定义，所有使用处同步生效。' : '仅修改勾选的文字或样式，可一次撤销。')}
      </aside>}
    </section>
  </div>, document.body)
}
