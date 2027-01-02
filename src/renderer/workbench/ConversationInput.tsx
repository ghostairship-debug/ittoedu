import { DismissibleError } from '../ui/DismissibleError'
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { AtSign, CircleAlert, FileText, Folder, MessageCircleQuestion, Paperclip, SlidersHorizontal, Shield, Plus, Sparkles, ChevronLeft } from 'lucide-react'
import type { WorkflowLibraryItem } from '../../shared/workbench/workflowLibrary'
import type { SkillCatalogEntry } from '../../shared/workbench/skillCatalogDesktop'
import { parseExecutionCommand } from '../../shared/workbench/execution'
import { useWorkbenchSurface } from '../lessonWorkspace/view/WorkbenchSurface'
import { studioReferenceChoices } from './studioDraftReferences'
import type { AttachmentActions } from './attachments/AttachmentComposer'
import { composerTrigger, isLeadingComposerCommand, replaceComposerTrigger, type ComposerTrigger } from './composerTrigger'

interface Props {
  placeholder?: string
  value: string; onChange(value: string): void; onBlur(): void; onFocus(): void
  inputRef: RefObject<HTMLTextAreaElement | null>; disabled: boolean; readOnly: boolean
  workspaceDirectory?: string; actions: Pick<AttachmentActions, 'addFiles' | 'canAdd' | 'referenceEntries' | 'canReference'>
  onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void
  onCompositionStart(): void; onCompositionEnd(): void
  mentionRef?: RefObject<HTMLButtonElement | null>
  onStudioReference?(text: string): void
  workflows?: { workspaceId: string; open(): void; select(item: WorkflowLibraryItem): void }
  allowAttachments?: boolean
  onModel(): void; onPermission(): void; onNewConversation(): void; onReference(selection: boolean): void; onReferencePage?(): void; onReferenceObject?(): void
}
interface WorkspaceEntry { entryId: string; name: string; kind: 'file' | 'directory' }
interface Directory { id: string; name: string }
interface Choice { id: string; label: string; detail?: string; group: string; icon: typeof FileText; select(): void }

// Chromium keeps the old scroll offset when a multiline draft shrinks to one
// unwrapped line. Reveal the active end without changing selection or focus.
function revealCompactSelection(input: HTMLTextAreaElement) {
  if (input !== document.activeElement || !input.closest('.workspace-region--assistant[data-dock=bottom][data-expanded=false]')) return
  const { value, selectionStart, selectionEnd, selectionDirection, clientHeight, clientWidth } = input
  const backward = selectionDirection === 'backward'
  const caret = backward ? selectionStart : selectionEnd
  const before = value.slice(0, caret)
  if (input.scrollHeight > clientHeight) input.scrollTop = (before.match(/\n/g)?.length ?? 0) * clientHeight
  if (input.scrollWidth <= clientWidth) return
  const context = document.createElement('canvas').getContext('2d')
  if (!context) return
  const style = getComputedStyle(input)
  context.font = style.font
  const width = clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
  const start = before.lastIndexOf('\n') + 1, end = value.indexOf('\n', caret)
  const left = context.measureText(value.slice(start, Math.max(start, selectionStart))).width
  const right = context.measureText(value.slice(start, end < 0 ? selectionEnd : Math.min(end, selectionEnd))).width
  if (left < input.scrollLeft || right > input.scrollLeft + width) {
    const center = right - left < width ? (left + right) / 2 : backward ? left : right
    input.scrollLeft = center - width / 2
  }
}

/** Only transient candidate UI; draft, references and intake stay with their existing owners. */
export function ConversationInput(props: Props) {
  const surface = useWorkbenchSurface()
  const [pickerTarget, setTrigger] = useState<ComposerTrigger | null>(null)
  const [composing, setComposing] = useState(false)
  // Hide candidates during IME preedit without leaving the selected directory.
  const trigger = composing ? null : pickerTarget
  const [active, setActive] = useState(0), [loading, setLoading] = useState(false), [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [workflows, setWorkflows] = useState<WorkflowLibraryItem[]>([])
  const [skills, setSkills] = useState<readonly SkillCatalogEntry[]>([]), [warnings, setWarnings] = useState<readonly string[]>([])
  const [workspaceId, setWorkspaceId] = useState(''), [directories, setDirectories] = useState<Directory[]>([]), [entries, setEntries] = useState<WorkspaceEntry[]>([])
  const [cursor, setCursor] = useState<string | undefined>()
  const [position, setPosition] = useState<CSSProperties>()
  const popup = useRef<HTMLDivElement>(null), live = useRef(true), generation = useRef(0)
  const menuId = useId()
  useEffect(() => { live.current = true; return () => { live.current = false; generation.current++ } }, [])
  useLayoutEffect(() => {
    const input = props.inputRef.current
    if (!input || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => revealCompactSelection(input))
    observer.observe(input)
    return () => observer.disconnect()
  }, [props.inputRef])
  const pickerOpen = Boolean(trigger)
  useLayoutEffect(() => {
    const input = props.inputRef.current
    if (!pickerOpen || !input) return
    const composer = input.closest('.execution-assistant__composer') ?? input
    const place = () => {
      const rect = input.getBoundingClientRect()
      const width = Math.min(360, Math.max(240, rect.width), window.innerWidth - 16)
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))
      // The home composer can sit halfway down the window. Leave its toolbar
      // accessible when the list fits better underneath.
      const bottom = window.innerHeight - rect.top + 6, top = composer.getBoundingClientRect().bottom + 6
      const above = window.innerHeight - bottom - 8, below = window.innerHeight - top - 8
      const height = Math.min(300, window.innerHeight * .42)
      setPosition(above >= Math.min(height, below)
        ? { width, left, bottom, maxHeight: Math.min(height, above) }
        : { width, left, top, maxHeight: Math.min(height, below) })
    }
    place()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(place)
    observer.observe(composer)
    return () => observer.disconnect()
  }, [pickerOpen, props.inputRef])
  const loadDirectory = async (id: string, trail: Directory[], selectedWorkspace = workspaceId, pageCursor?: string) => {
    const service = window.desktopAPI?.workspaceFiles
    if (!service) throw new Error('工作空间文件服务不可用')
    const token = ++generation.current; setLoading(true); setError('')
    try {
      const page = await service({ type: 'list', workspaceId: selectedWorkspace, directoryEntryId: id, limit: 200, cursor: pageCursor })
      if (!live.current || token !== generation.current) return
      const rows = page.entries.flatMap(entry => entry.status === 'accessible' ? [{ entryId: entry.entryId, name: entry.name, kind: entry.kind }] : [])
      setEntries(previous => pageCursor ? [...previous, ...rows] : rows); setDirectories(trail); setCursor(page.nextCursor); setWorkspaceId(selectedWorkspace)
    } catch (failure) { if (live.current && token === generation.current) setError(failure instanceof Error ? failure.message : '文件目录未能读取') }
    finally { if (live.current && token === generation.current) setLoading(false) }
  }
  const refresh = async (kind: '/' | '@') => {
    const token = ++generation.current
    setLoading(true); setError('')
    try {
      if (kind === '/') {
        setSkills([]); setWarnings([]); setWorkflows([])
        if (props.workflows) void window.desktopAPI?.workflowLibrary?.list(props.workflows.workspaceId).then(rows => {
          if (live.current && token === generation.current) setWorkflows(rows.filter(row => !row.inputs.length))
        }, () => { if (token === generation.current) setError('无法读取流程库') })
        const service = window.desktopAPI?.skillCatalog
        if (!service) { setError('Skill目录服务不可用；常用操作仍可使用。'); return }
        const view = await service({ workspaceDirectory: props.workspaceDirectory })
        if (live.current && token === generation.current) { setSkills(view.entries); setWarnings(view.warnings) }
      } else {
        setEntries([]); setDirectories([]); setCursor(undefined)
        if (props.allowAttachments === false || !props.workspaceDirectory) return
        if (!window.desktopAPI?.workspaceFiles) { setError('暂时无法读取工作空间文件。'); return }
        const root = await window.desktopAPI.workspaceFiles({ type: 'root', directory: props.workspaceDirectory })
        if (live.current && token === generation.current) await loadDirectory(root.rootEntryId, [{ id: root.rootEntryId, name: '工作空间' }], root.workspaceId)
      }
    } catch (failure) {
      if (live.current && token === generation.current) setError(failure instanceof Error ? failure.message : kind === '/' ? 'Skill目录未能读取' : '工作空间未能读取')
    } finally {
      if (live.current && token === generation.current) setLoading(false)
    }
  }
  useEffect(() => {
    if (!pickerTarget) return
    setActive(0); void refresh(pickerTarget.kind)
    // A query filters already loaded metadata; it does not re-scan on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return () => { generation.current++ }
  }, [pickerTarget?.kind, pickerTarget?.from, props.workflows?.workspaceId, props.workspaceDirectory, props.allowAttachments])
  useEffect(() => { if (props.disabled || props.readOnly) setTrigger(null) }, [props.disabled, props.readOnly])
  useEffect(() => {
    if (!trigger) return
    const dismiss = (event: PointerEvent) => { if (!popup.current?.contains(event.target as Node) && event.target !== props.inputRef.current) setTrigger(null) }
    const close = () => setTrigger(null)
    document.addEventListener('pointerdown', dismiss); window.addEventListener('resize', close)
    return () => { document.removeEventListener('pointerdown', dismiss); window.removeEventListener('resize', close) }
  }, [pickerOpen, props.inputRef])
  const closePicker = () => { setTrigger(null); props.inputRef.current?.focus({ preventScroll: true }) }
  const consume = (insertion = '', restoreFocus = true) => {
    if (!trigger) return
    const next = replaceComposerTrigger(props.value, trigger, insertion)
    props.onChange(next.text); setTrigger(null)
    if (restoreFocus) requestAnimationFrame(() => { props.inputRef.current?.focus(); props.inputRef.current?.setSelectionRange(next.caret, next.caret) })
  }
  const changeDirectory = (trail: Directory[]) => {
    // Keep the @ and the surrounding draft, but start a fresh search in this folder.
    if (trigger?.query) {
      const next = replaceComposerTrigger(props.value, trigger, '@')
      props.onChange(next.text)
      setTrigger({ ...trigger, query: '', to: next.caret })
      requestAnimationFrame(() => {
        const input = props.inputRef.current
        if (input?.value === next.text) input.setSelectionRange(next.caret, next.caret)
      })
    }
    setActive(0); setEntries([]); setCursor(undefined); setDirectories(trail)
    void loadDirectory(trail.at(-1)!.id, trail)
  }
  const command = (id: string, label: string, icon: Choice['icon'], action: () => void): Choice => ({ id, label, icon, group: '常用操作', select: () => {
    if (id === 'attach' && !props.actions.canAdd) { setError('附件正在处理，请稍后再添加。'); return }
    consume('', false)
    action()
  } })
  const referenceChoices = (): Choice[] => {
    if (surface?.mode !== 'studio') return surface?.mode === 'home' && !surface.hasDocument ? [] : [
      { id: 'document', label: '当前文件', group: '当前上下文', icon: FileText, select: () => { consume(); props.onReference(false) } },
      { id: 'selection', label: '当前选区', group: '当前上下文', icon: FileText, select: () => { consume(); props.onReference(true) } },
      ...(props.onReferencePage ? [{ id: 'page', label: '当前页', group: '当前上下文', icon: FileText, select: () => { consume(); props.onReferencePage?.() } }] : []),
      ...(props.onReferenceObject ? [{ id: 'object', label: '当前对象', group: '当前上下文', icon: FileText, select: () => { consume(); props.onReferenceObject?.() } }] : []),
    ]
    return studioReferenceChoices(surface).map(({ id, label, detail, source }) => ({
      id, label, detail, group: '当前上下文', icon: FileText,
      select: () => {
        const snapshot = source.current?.()
        if (!snapshot) { setError(label + '已变更，请重新选择。'); return }
        if (props.onStudioReference) { consume(); props.onStudioReference(snapshot) }
        else consume((trigger?.from ? '\n' : '') + snapshot + '\n')
      },
    }))
  }
  const choices: Choice[] = trigger?.kind === '/' ? [
    ...(isLeadingComposerCommand(props.value, trigger) ? [{ id: 'workflow-command', label: '/workflow', detail: '选择工作流或打开画布', group: '任务', icon: Sparkles,
      select: () => { if (props.workflows) { consume('', false); props.workflows.open() } else consume('/workflow ') } }] : []),
    ...(props.workflows && isLeadingComposerCommand(props.value, trigger) ? workflows.map(item => ({
      id: 'recipe-' + item.id, label: item.plan.name, detail: item.summary, group: '工作流', icon: Sparkles,
      select: () => { consume(); props.workflows?.select(item) },
    })) : []),
    ...skills.map(skill => ({ id: skill.name, label: skill.name, detail: skill.description, group: 'Skill', icon: Sparkles, select: () => consume(`使用「${skill.name}」Skill：`) })),
    ...(props.allowAttachments === false ? [] : [command('attach', '添加附件', Paperclip, props.actions.addFiles)]),
    command('model', '选择模型', SlidersHorizontal, props.onModel),
    command('permission', '权限设置', Shield, props.onPermission), command('conversation', '新建会话', Plus, props.onNewConversation),
  ] : trigger?.kind === '@' ? [
    ...(directories.length > 1 ? [] : referenceChoices()),
    ...entries.map(entry => ({ id: entry.entryId, label: entry.name, detail: directories.map(item => item.name).join('/'), group: '工作空间文件', icon: entry.kind === 'directory' ? Folder : FileText,
      select: () => { if (entry.kind === 'directory') { changeDirectory([...directories, { id: entry.entryId, name: entry.name }]) } else if (props.actions.canReference) { consume(); props.actions.referenceEntries(workspaceId, [entry.entryId]) } else setError('附件正在处理，请稍后再引用文件。') } })),
  ] : []
  const query = trigger?.query.toLocaleLowerCase() ?? ''
  const filtered = choices.filter(choice => `${choice.label} ${choice.detail ?? ''} ${trigger?.kind === '/' ? choice.id : ''}`.toLocaleLowerCase().includes(query))
  const selected = Math.min(active, Math.max(0, filtered.length - 1))
  useEffect(() => { popup.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' }) }, [selected, query])
  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (composing || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    // Holding Enter to confirm a candidate must not submit when the picker closes.
    if (event.key === 'Enter' && event.repeat && !event.shiftKey) { event.preventDefault(); return }
    const command = parseExecutionCommand(props.value)
    if (event.key === 'Enter' && !event.shiftKey && command.orchestration && !command.instruction) {
      setTrigger(null); props.onKeyDown(event); return
    }
    if (trigger && !event.shiftKey) {
      if (event.key === 'Escape') { event.preventDefault(); setTrigger(null); return }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setActive(filtered.length ? (selected + (event.key === 'ArrowDown' ? 1 : -1) + filtered.length) % filtered.length : 0); return }
      if (trigger.kind === '@' && loading && event.key === 'Enter' && !filtered[selected]) { event.preventDefault(); return }
      if ((event.key === 'Enter' || event.key === 'Tab') && filtered[selected]) { event.preventDefault(); filtered[selected].select(); return }
    }
    props.onKeyDown(event)
  }
  return <>
    {surface && <button type="button" className="execution-assistant__compact-status" title="展开对话查看详情" onClick={surface.expand}>
      <span className="execution-assistant__compact-error" title="查看错误"><CircleAlert size={14} aria-label="出错" /><span>出错</span></span>
      <span className="execution-assistant__compact-pending" title="查看待处理事项"><MessageCircleQuestion size={14} aria-label="待处理"/><span>待处理</span></span>
    </button>}
    <textarea ref={props.inputRef} aria-label="给果铃AI发消息" aria-describedby="assistant-composer-hint" aria-expanded={Boolean(trigger)} aria-controls={trigger ? menuId : undefined}
      aria-activedescendant={trigger && filtered[selected] ? `${menuId}-${selected}` : undefined} data-attachment-paste-target value={props.value} disabled={props.disabled} readOnly={props.readOnly}
      placeholder={props.placeholder ?? '问果铃 AI，或 @ 引用项目文件…'} title="按 / 选择操作，按 @ 引用文件与选区"
      onFocus={props.onFocus} onBlur={props.onBlur} onKeyDown={keyDown}
      onCompositionStart={() => { setComposing(true); props.onCompositionStart() }}
      onCompositionEnd={event => { setComposing(false); setActive(0); props.onCompositionEnd(); setTrigger(composerTrigger(event.currentTarget.value, event.currentTarget.selectionStart)) }}
      onChange={event => { props.onChange(event.target.value); if (!composing) { setActive(0); setTrigger(composerTrigger(event.target.value, event.target.selectionStart)) } }}
      onSelect={event => {
        if (!trigger) return
        const { value, selectionStart: caret } = event.currentTarget
        // A click in the picker can report textarea selection on mouseup,
        // before the option's click. Button-opened pickers have no typed @.
        if (trigger.from === trigger.to) {
          if (caret !== trigger.from) setTrigger({ ...trigger, from: caret, to: caret })
        } else setTrigger(composerTrigger(value, caret))
      }} />
    <button ref={props.mentionRef} type="button" className="execution-assistant__mention" aria-label="引用文件与选区" title="引用文件与选区 (@)"
      disabled={props.disabled || props.readOnly} aria-haspopup="listbox" aria-expanded={trigger?.kind === '@'}
      onMouseDown={event => event.preventDefault()} onClick={() => {
        const input = props.inputRef.current
        if (!input || composing) return
        input.focus()
        // The picker button has no typed token to remove from the draft.
        const caret = input.selectionStart
        setTrigger({ kind: '@', query: '', from: caret, to: caret })
      }}><AtSign size={16} /></button>
    {trigger && createPortal(<div ref={popup} className="execution-assistant__command-menu" style={position} onKeyDown={event => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
      event.preventDefault(); event.stopPropagation(); closePicker()
    }}>
      <header><strong>{trigger.kind === '/' ? 'Skill与常用操作' : '引用工作空间内容'}</strong><button type="button" aria-label="关闭候选" onClick={closePicker}>×</button></header>
      {trigger.kind === '@' && directories.length > 1 && <button type="button" onMouseDown={event => event.preventDefault()} onClick={() => changeDirectory(directories.slice(0, -1))}><ChevronLeft size={14} />返回上一级 · {directories.at(-1)?.name}</button>}
      {loading && <p role="status">正在读取…</p>}
      {error && <div onMouseDown={event => event.preventDefault()}>
        <DismissibleError key={retry} message={error} onDismiss={() => props.inputRef.current?.focus()} />
        <button type="button" onClick={() => { setRetry(value => value + 1); props.inputRef.current?.focus(); void refresh(trigger.kind) }}>重试</button>
      </div>}
      <div id={menuId} role="listbox" aria-label={trigger.kind === '/' ? 'Skill与常用操作候选' : '文件与当前上下文候选'}>
        {filtered.map((choice, index) => <div key={choice.id}>{index === 0 || choice.group !== filtered[index - 1].group ? <small className="execution-assistant__command-group">{choice.group}</small> : null}
          <button type="button" role="option" id={`${menuId}-${index}`} title={[choice.label, choice.detail].filter(Boolean).join(' · ')} aria-selected={index === selected} onMouseDown={event => event.preventDefault()} onMouseEnter={() => setActive(index)} onClick={choice.select}>
            <choice.icon size={16} /><span><strong>{choice.label}</strong>{choice.detail && <small>{choice.detail}</small>}</span>
          </button></div>)}
        {!loading && !error && !filtered.length && <p>{trigger.kind === '@' && !props.workspaceDirectory && !choices.length
          ? '打开文件或工作空间后，可在这里引用内容。' : '没有匹配项，可继续输入。'}</p>}
      </div>
      {trigger.kind === '@' && cursor && <button type="button" disabled={loading} onMouseDown={event => event.preventDefault()} onClick={() => void loadDirectory(directories.at(-1)!.id, directories, workspaceId, cursor)}>加载更多文件</button>}
      {warnings.length > 0 && trigger.kind === '/' && <details><summary>目录提示</summary>{warnings.map(warning => <p key={warning}>{warning}</p>)}</details>}
    </div>, document.body)}
  </>
}
