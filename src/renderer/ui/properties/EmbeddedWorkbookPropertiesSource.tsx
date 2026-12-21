import { useEffect, useRef, useState } from 'react'
import type { EmbeddedWorkbookOrigin } from '../../../shared/contracts/component-platform/project'
import type { WorkspaceVersion } from '../../../shared/workbench/workspaceVersions'
import type { WorkspaceSourcePanel } from '../../composition/embeddedWorkbookLinks'
import type { WorkspaceSourceComparison } from '../../composition/workspaceSourceComparison'
import { workspaceFormatMatches } from '../../../shared/workbench/workspaceLinks'
import { SourceLinkConflict } from '../../../core/course/embeddedSourceLink'
import { programAdoptedVersion } from '../../../core/course/embeddedProgram'
import { SourceComparisonDialog } from './SourceComparisonDialog'

const labels = { live: '实时跟随', manual: '手动刷新', pinned: '固定版本' }
const describe = (error: unknown) => error instanceof Error ? error.message : String(error)
type ProjectBook = { path: string; embedded: EmbeddedWorkbookOrigin; hint?: string }
const bookKey = (book?: ProjectBook) => book ? JSON.stringify([book.path, book.embedded.projectId, book.embedded.assetId]) : ''
const bookName = (book: ProjectBook) => [book.path, book.embedded.name, book.hint].filter(Boolean).join(' · ')

export function EmbeddedOfficeSource({ source, name }: { source: WorkspaceSourcePanel; name: string }) {
  const { link, workspaceId, format } = source
  const [conflict, setConflict] = useState<string>()
  const workbook = format === 'xlsx', design = format === 'design.json', page = format === 'html', image = format === 'image'
  const object = workbook ? '工作簿' : design ? '设计稿' : page ? '网页程序' : image ? '图片' : '文档'
  const fileLabel = workbook ? '来源工作簿' : design ? '来源分层设计稿' : page ? '入口网页' : image ? '来源图片'
    : format === 'pptx' ? '来源 PPT 演示文稿' : '来源 Word 文档'
  const effects = workbook ? '共享视图和联动内容' : page ? '网页和本地依赖' : '全部共享视图'
  const [expanded, expand] = useState(false)
  const [mode, setMode] = useState(link?.mode ?? 'live')
  const linkedBook = link?.embedded ? { path: link.path, embedded: link.embedded } : undefined
  const [fromProject, setFromProject] = useState(!!linkedBook)
  const project = workbook && fromProject
  const [picked, pick] = useState<ProjectBook | undefined>(linkedBook)
  const [books, setBooks] = useState<ProjectBook[]>([])
  const [scanning, setScanning] = useState(false)
  const [scanError, setScanError] = useState('')
  const [selected, select] = useState(linkedBook ? '' : link?.path ?? '')
  const [chosen, choose] = useState(link?.commit ?? '')
  const [projectVersion, chooseProjectVersion] = useState(linkedBook ? link?.commit : undefined)
  const [files, setFiles] = useState<string[]>([])
  const [versions, setVersions] = useState<WorkspaceVersion[]>([])
  const [revision, refresh] = useState(0)
  const [listing, setLoading] = useState(false)
  const loading = listing || project && scanning
  const [busy, setBusy] = useState(false)
  const [issue, report] = useState('')
  const [result, notify] = useState('')
  const [overwrite, allow] = useState(false)
  const [review, setReview] = useState<{ version: string; message: string }>()
  const [comparison, setComparison] = useState<WorkspaceSourceComparison>()
  const [expectedSourceVersion, setExpectedSourceVersion] = useState<string>()
  const pinned = mode === 'pinned'
  useEffect(() => {
    setMode(link?.mode ?? 'live')
    setFromProject(!!linkedBook)
    pick(linkedBook)
    select(linkedBook ? '' : link?.path ?? '')
    choose(link?.commit ?? '')
    chooseProjectVersion(linkedBook ? link?.commit : undefined)
  }, [link?.mode, link?.path, link?.commit, link?.embedded?.projectId, link?.embedded?.assetId])
  useEffect(() => {
    if (!expanded || !workspaceId) return
    let active = true
    report('')
    if (project && !pinned) { setLoading(false); return }
    setLoading(true)
    const query = pinned
      ? source.history().then(history => { if (active) setVersions(history) })
      : source.list().then(list => { if (active) setFiles(list) })
    void query.catch(e => {
      if (!active) return
      if (pinned) setVersions([])
      else setFiles([])
      report(describe(e))
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [expanded, pinned, workspaceId, revision, format, project])
  const paths = pinned && !project
    ? [...new Set(versions.flatMap(version => version.files.map(item => item.path).filter(file => workspaceFormatMatches(file, format))))]
    : files
  const filePath = selected || paths.find(item => item.split('/').pop() === name) || paths[0]
  const history = pinned ? versions.filter(version => version.files.some(item =>
    project ? /\.glx$/i.test(item.path) : item.path === filePath)) : []
  const preferred = projectVersion ?? (linkedBook && history.find(version =>
    version.files.some(file => file.path === linkedBook.path))?.commit)
  const commit = project ? history.find(version => version.commit === preferred)?.commit
    : history.find(version => version.commit === chosen)?.commit ?? history[0]?.commit
  // Historical workbooks come only from the selected Git tree. Its project may no longer exist on disk.
  useEffect(() => {
    setBooks([])
    setScanError('')
    if (!expanded || !workspaceId || !project || !source.listProjectWorkbooks || (pinned && !commit)) {
      setScanning(false)
      return
    }
    let active = true
    setScanning(true)
    const query = commit ? source.listProjectWorkbooks(commit) : source.listProjectWorkbooks()
    void query.then(list => { if (active) setBooks(list) }).catch(error => {
      if (active) setScanError(describe(error))
    }).finally(() => { if (active) setScanning(false) })
    return () => { active = false }
  }, [expanded, project, workspaceId, revision, pinned, commit])
  const available = new Map(books.map(item => [bookKey(item), item]))
  const choices = new Map(available)
  if (picked && !choices.has(bookKey(picked))) choices.set(bookKey(picked), picked)
  const book = project ? choices.get(bookKey(picked)) : undefined
  const counts = new Map<string, number>()
  for (const item of choices.values()) counts.set(bookName(item), (counts.get(bookName(item)) ?? 0) + 1)
  const bookLabel = (item: ProjectBook) => bookName(item) + ((counts.get(bookName(item)) ?? 0) > 1 ? ' · ' + item.embedded.assetId : '')
  const path = project ? book?.path ?? '' : filePath
  const missing = path && (project ? !available.has(bookKey(book)) : !paths.includes(path))
  const sameSource = path === link?.path && bookKey(book) === bookKey(linkedBook)
  const same = sameSource && mode === link?.mode && (!pinned || commit === link?.commit)
  const pause = sameSource && mode === 'manual' && link?.mode === 'live'
  const location = { path, ...(book && { embedded: book.embedded }), ...(pinned && { commit }) }
  const compared = expanded ? source.comparisonKey?.() ?? source.version : undefined
  const selection = JSON.stringify([source.key, workspaceId, mode, path, bookKey(book), commit, link?.version, expanded, compared])
  const current = useRef(selection)
  current.current = selection
  const locallyEdited = source.locallyEdited || conflict === selection
  useEffect(() => {
    allow(false)
    setReview(undefined)
    setComparison(undefined)
    setExpectedSourceVersion(undefined)
  }, [selection])
  async function compare() {
    if (!path || !source.compare || busy) return
    setBusy(true)
    report(''); notify('')
    try {
      const pair = await source.compare({ ...location, overwrite: locallyEdited })
      if (current.current !== selection) return
      if (pair.format === 'html' && !link && pair.current.authoring?.programOriginal && !locallyEdited &&
        programAdoptedVersion(pair.current, pair.incoming.originalAdopted) !== source.version) setConflict(selection)
      if (expectedSourceVersion !== pair.version) { setReview(undefined); allow(false) }
      setExpectedSourceVersion(pair.version)
      setComparison(book && pair.format === 'xlsx' ? { ...pair, path: bookLabel(book) } : pair)
    } catch (error) { if (current.current === selection) report(describe(error)) }
    finally { setBusy(false) }
  }
  async function apply(choice: Parameters<WorkspaceSourcePanel['apply']>[0]) {
    setBusy(true)
    report('')
    notify('')
    try {
      const changed = await source.apply(choice)
      if (typeof changed !== 'boolean') { setReview(changed); return }
      setComparison(undefined)
      setExpectedSourceVersion(undefined)
      setReview(undefined)
      notify(!changed ? '已是当前版本。' : choice.action === 'unlink' ? '已解除关联，' + object + '保留在工程中。'
        : choice.action === 'relocate' ? '已更新来源位置，保留原件和本地修改。'
        : choice.action === 'pause' ? '已切换为手动刷新。' : '已采用所选版本，' + effects + '已更新。')
      if (choice.action === 'relocate') refresh(n => n + 1)
      allow(false)
    } catch (error) {
      if (error instanceof SourceLinkConflict) setConflict(selection)
      report(describe(error))
    }
    finally { setBusy(false) }
  }
  const action = busy ? '正在处理…' : pause ? '暂停实时跟随'
    : review?.version.startsWith('address:rows:') ? '按原地址更新'
    : review?.version.startsWith('rows:') ? '跟随名称更新引用'
    : review ? (design ? '采用来源设计并更新关联' : format === 'docx' ? '按原段落编号更新' : '按原页码更新')
    : same ? '刷新' + object : link ? '更换关联' : '采用并关联'
  const mergeOffice = same && !pinned && (format === 'docx' || format === 'pptx')
  // The previous link can be stale even when the selected copy is exactly the current workbook.
  const sameWorkbook = workbook && !!expectedSourceVersion && expectedSourceVersion === compared
  const needsOverwrite = locallyEdited && !sameWorkbook
  const disabled = busy || loading || !path || !pause && (!!missing || needsOverwrite && !overwrite && !mergeOffice)
  const adopt = (byAddress = false) => {
    const options = { overwrite: overwrite && !sameWorkbook, confirmView: byAddress ? 'address:' + review?.version : review?.version, ...(expectedSourceVersion && { expectedSourceVersion }) }
    void apply(pause ? { action: 'pause' } : same ? { action: 'refresh', ...options }
      : { action: 'link', ...location, mode, ...options })
  }
  const confirmOverwrite = needsOverwrite && !pause && !(same && pinned) &&
    <label className="property-hint"><input type="checkbox" checked={overwrite} disabled={busy}
      onChange={e => allow(e.target.checked)} /> 用来源替换工程内的{object}修改</label>
  const historyPicker = pinned && history.length > 0 && <label className="form-field">历史版本
    <select className="form-input" value={commit ?? ''} disabled={busy || listing} onChange={event => {
      if (project) { chooseProjectVersion(event.target.value); notify('') }
      else choose(event.target.value)
    }}>
      {project && <option value="">请选择历史版本</option>}
      {history.map(version => <option key={version.commit} value={version.commit}>
        {version.name} · {version.commit.slice(0, 8)}
      </option>)}
    </select>
  </label>
  return <details className="controller-property-details" onToggle={e => expand(e.currentTarget.open)}>
    <summary>工作空间关联{link ? ' · ' + labels[link.mode] : ''}{source.notice && ' · 待核对'}</summary>
    {link && <p className="property-hint" style={{ overflowWrap: 'anywhere' }}>
      {linkedBook ? bookLabel(linkedBook) : link.path}{link.commit && ' · ' + link.commit.slice(0, 8)}
      {locallyEdited && (format === 'pptx' ? ' · 工程副本与上次采用的外件有差异' : ' · 工程内已单独修改')}
    </p>}
    {source.notice && !review && <p className="property-hint" role="status">{source.notice}</p>}
    {!!source.dependencies?.length && <details><summary>本地依赖 · {source.dependencies.length}</summary>
      {source.dependencies.map(path => <p key={path} className="property-hint" style={{ overflowWrap: 'anywhere' }}>{path}</p>)}
    </details>}
    {!workspaceId ? <p className="property-hint">{source.unavailable}</p> : <>
      {source.movedTo && <button type="button" className="secondary-button"
        disabled={busy} title={source.movedTo}
        onClick={() => void apply({ action: 'relocate', to: source.movedTo! })}>只更新来源位置</button>}
      {workbook && (source.listProjectWorkbooks || linkedBook) && <label className="form-field">工作簿来源
        <select className="form-input" value={project ? 'project' : 'excel'} disabled={busy}
          onChange={event => { setFromProject(event.target.value === 'project'); notify('') }}>
          <option value="excel">工作空间 Excel</option>
          <option value="project">其他 GLX 中的工作簿</option>
        </select>
      </label>}
      <label className="form-field">关联方式
        <select className="form-input" value={mode} disabled={busy} onChange={e => setMode(e.target.value as keyof typeof labels)}>
          {Object.entries(labels).map(([value, title]) => <option key={value} value={value}>{title}</option>)}
        </select>
      </label>
      <p className="property-hint">{pinned ? '采用已保存的本地版本，来源变化不会覆盖它。'
        : page && mode === 'live' ? '外部保存后自动重载网页，投票、答题等进度可能重置。现场演示可改用「手动刷新」。'
        : page && pause ? '点「暂停实时跟随」保留当前版本，之后可自行刷新。'
        : page ? '刷新后会重新加载网页，投票、答题等进度可能重置。'
        : mode === 'live' ? '来源文件保存后，自动更新已打开的工程。' : '来源文件保存后，按需刷新。'}工程内的修改不会写回来源。</p>
      {project && <p className="property-hint">采用整本 Excel，包含所有工作表。只读取来源 GLX 已保存的工作簿，未保存的修改不会同步。</p>}
      {project && scanError && <p className="property-hint" role="alert">{scanError}</p>}
      {project && historyPicker}
      {project && pinned && !commit ? !listing && !issue && <p className="property-hint">
        {history.length ? '先选择本地版本，再选择该版本中的工作簿。' : '还没有包含 GLX 工程的本地版本。'}
      </p> : project || paths.length > 0 || selected ? <>
        {project ? <label className="form-field">{fileLabel}
          <select className="form-input" value={bookKey(book)} title={book && bookLabel(book)} disabled={busy || loading}
            onChange={e => { pick(choices.get(e.target.value)); notify('') }}>
            <option value="">请选择工作簿</option>
            {[...choices].map(([key, item]) => {
              const absent = !available.has(key)
              return <option key={key} value={key} disabled={absent}>
                {bookLabel(item)}{absent && !loading && '（未找到）'}
              </option>
            })}
          </select>
        </label> : <label className="form-field">{fileLabel}
          <select className="form-input" value={path} title={path} disabled={busy || loading} onChange={e => select(e.target.value)}>
            {missing && <option value={path} disabled>{path}{!loading && '（未找到）'}</option>}
            {paths.map(item => <option key={item} value={item}>{item}</option>)}
          </select>
        </label>}
        {project && !choices.size && !loading && !scanError &&
          <p className="property-hint">{pinned ? '此版本没有可用的工作簿。请切换本地版本。'
            : '未找到工作簿。可保存包含工作簿的其他 GLX 工程，或选择固定版本。'}</p>}
        {!project && historyPicker}
        {missing && !loading && !scanError && <p className="property-hint">
          {pinned && project ? '此版本没有原先的工作簿。请选择其他版本或工作簿。'
            : pinned ? '请为来源' + object + '保存本地版本，或选择已有版本的' + object + '。'
            : '来源不可用，工程内的' + object + '已保留。可选择新来源或解除关联。'}
        </p>}
        {path && !same && !pause && !missing && <p className="property-hint">{page
          ? '采用后会替换本程序的 HTML 和依赖，网页中的脚本会随程序运行。可撤销。'
          : image ? '沿用画框、裁切和显示效果。图片比例改变时请检查构图。'
          : sameWorkbook ? '工作簿与工程当前稿相同，只更新关联，可撤销。'
          : '采用后会替换内嵌' + object + '，并更新' + effects + '，可撤销。'}</p>}
        {source.compare && path && !missing && !pause &&
          <button type="button" className="secondary-button" disabled={busy || loading} onClick={() => void compare()}>
            {expectedSourceVersion ? '重新查看差异' : '查看差异'}</button>}
        {!comparison && confirmOverwrite}
        {review && <p className="property-hint" role="alert" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          {review.message}
        </p>}
        {review?.version.startsWith('rows:') && <button type="button" className="secondary-button" disabled={disabled} onClick={() => adopt(true)}>按原地址更新</button>}
        {!(same && pinned) && <button type="button" className="secondary-button" disabled={disabled} onClick={() => adopt()}>{action}</button>}
        {review && <button type="button" className="secondary-button" disabled={busy}
          onClick={() => setReview(undefined)}>保留当前稿</button>}
      </> : !loading && !issue && <p className="property-hint">
        {pinned ? '请在文件树中为' + (image ? '图片' : ' ' + format.toUpperCase() + ' ') + '保存本地版本。'
          : image ? '工作空间内没有可用的图片。' : '工作空间内没有可用的 ' + format.toUpperCase() + ' 文件。'}
      </p>}
      <button type="button" className="secondary-button" disabled={busy || loading} onClick={() => refresh(n => n + 1)}>
        {loading ? '正在查找…' : '刷新来源列表'}
      </button>
    </>}
    {link && <button type="button" className="secondary-button" disabled={busy} title={workbook ? '保留当前内嵌工作簿及网页联动' : '保留当前内嵌' + object + '和全部视图'}
      onClick={() => void apply({ action: 'unlink' })}>解除关联</button>}
    {issue && <p className="property-hint" role="alert">{issue}</p>}
    {result && <p className="property-hint" role="status">{result}</p>}
    {comparison && <SourceComparisonDialog name={name} comparison={comparison} pending={busy}
      history={pinned ? history.find(item => item.commit === commit)?.name : undefined}
      issue={issue || review?.message || ''} close={() => setComparison(undefined)}>
      {confirmOverwrite}
      <button type="button" className="secondary-button" disabled={busy} onClick={() => void compare()}>重新查看差异</button>
      {review?.version.startsWith('rows:') && <button type="button" className="secondary-button" disabled={disabled} onClick={() => adopt(true)}>按原地址更新</button>}
      {!(same && pinned) && <button type="button" className="primary-button" disabled={disabled} onClick={() => adopt()}>{action}</button>}
    </SourceComparisonDialog>}
  </details>
}

export const EmbeddedWorkbookPropertiesSource = EmbeddedOfficeSource
