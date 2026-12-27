import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode } from 'react'
import { ChevronDown, ChevronUp, Redo2, Save, SaveAll, Undo2, type LucideIcon } from 'lucide-react'
import { FitRow } from '../../ui/FitRow'
import './officeRibbon.css'

export function RibbonButton({ icon: Icon, label, caption, className = '', ...props }:
  ButtonHTMLAttributes<HTMLButtonElement> & { icon: LucideIcon; label: string; caption?: string }) {
  return <button type="button" aria-label={label} title={label} {...props}
    className={`office-ribbon__command${caption ? ' office-ribbon__command--large' : ''} ${className}`}>
    <Icon size={caption ? 22 : 16} aria-hidden="true" />{caption && <span>{caption}</span>}
  </button>
}

export function RibbonGroup({ label, toolbarLabel, children }: { label: string; toolbarLabel?: string; children: ReactNode }) {
  return <div className="office-ribbon__group" role={toolbarLabel ? 'toolbar' : 'group'} aria-label={toolbarLabel ?? label}>
    <div className="office-ribbon__items">{children}</div>
    <span className="office-ribbon__legend" aria-hidden="true">{label}</span>
  </div>
}

export function RibbonRow({ children }: { children: ReactNode }) {
  return <div className="office-ribbon__row">{children}</div>
}

type SaveActions = { busy: boolean; dirty: boolean; retrySaveAs?: boolean; onSave(): void; onSaveAs?(): void }

export function RibbonSaveActions({ busy, dirty, retrySaveAs, onSave, onSaveAs }: SaveActions) {
  if (retrySaveAs && onSaveAs) return <span className="file-save-pair">
    <button type="button" title="重新选择另存位置（Ctrl+S）" disabled={busy} onClick={onSaveAs}>重试另存</button>
    <button type="button" disabled={busy || !dirty} onClick={onSave}>保存原件</button>
  </span>
  return <span className="file-save-pair">
    <RibbonButton label="保存" icon={Save} title="保存（Ctrl+S）" onClick={onSave} disabled={busy || !dirty} />
    {onSaveAs && <RibbonButton label="另存为" icon={SaveAll} onClick={onSaveAs} disabled={busy} />}
  </span>
}

export function RibbonFileActions({ name, busy, dirty, onSave, onSaveAs, retrySaveAs, autoSave, onAutoSaveChange,
  undoDisabled, redoDisabled, onUndo, onRedo }: SaveActions & {
  name: string
  autoSave?: boolean; onAutoSaveChange?(enabled: boolean): void
  undoDisabled: boolean; redoDisabled: boolean; onUndo(): void; onRedo(): void
}) {
  return <>
    <span role="status" title={name} className="office-leaf-status">{busy ? '正在处理…' : dirty ? '有未保存修改' : '已保存'}</span>
    {onAutoSaveChange && <label className="office-autosave-toggle"><input type="checkbox" role="switch" checked={autoSave ?? false}
      onChange={event => onAutoSaveChange(event.target.checked)} />{autoSave && retrySaveAs ? '自动保存已暂停' : '自动保存'}</label>}
    <RibbonSaveActions busy={busy} dirty={dirty} retrySaveAs={retrySaveAs} onSave={onSave} onSaveAs={onSaveAs} />
    <RibbonButton label="撤销" icon={Undo2} title="撤销（Ctrl+Z）" disabled={undoDisabled} onClick={onUndo} />
    <RibbonButton label="重做" icon={Redo2} title="重做（Ctrl+Y）" disabled={redoDisabled} onClick={onRedo} />
  </>
}

type RibbonTab = { label: string; content: ReactNode; className?: string; toolbarLabel?: string }
type RibbonProps = {
  label: string
  header: ReactNode
  tabs: RibbonTab[]
  expanded?: boolean
  onToggle?(): void
  activeTab?: string
  onTabChange?(value: string): void
}

const commands = 'button:enabled, select:enabled, textarea:enabled, input:enabled:not([type="hidden"], [hidden])'

/** Keep inactive panels mounted so unfinished links, column settings and other drafts survive tab changes. */
export function OfficeRibbon({ label, header, tabs, expanded, onToggle, activeTab, onTabChange }: RibbonProps) {
  const id = useId()
  const strip = useRef<HTMLDivElement>(null)
  const panels = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(true)
  const [localTab, setLocalTab] = useState(tabs[0].label)
  const requested = activeTab ?? localTab
  const index = Math.max(0, tabs.findIndex(tab => tab.label === requested))
  const current = tabs[index].label
  const setTab = onTabChange ?? setLocalTab
  const shown = expanded ?? open
  const toggle = onToggle ?? (() => setOpen(value => !value))
  const Icon = shown ? ChevronUp : ChevronDown

  useEffect(() => {
    // A contextual tool (e.g. table) may disappear as the user changes selection.
    if (current !== requested) setTab(current)
  }, [requested, current, setTab])

  function select(next: number) {
    setTab(tabs[next].label)
    if (!shown) toggle()
  }
  function focusTab(next: number) {
    strip.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus()
  }
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return
    const count = tabs.length
    const next = event.key === 'ArrowLeft' ? (index + count - 1) % count : event.key === 'ArrowRight' ? (index + 1) % count :
      event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : -1
    if (next >= 0) {
      event.preventDefault()
      event.stopPropagation()
      select(next)
      focusTab(next)
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      event.stopPropagation()
      if (!shown) toggle()
      queueMicrotask(() => {
        const panel = panels.current?.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])')
        const first = panel && [...panel.querySelectorAll<HTMLElement>(commands)].find(item => item.getClientRects().length)
        first?.focus()
      })
    }
  }
  function panelKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return
    const target = event.target as HTMLElement
    if (target.closest('.selection-quick-bar__popover, [role="dialog"], [role="menu"]')) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      focusTab(index)
      return
    }
    if (!(target instanceof HTMLButtonElement) || !['ArrowRight', 'ArrowLeft'].includes(event.key)) return
    const group = target.closest('.office-ribbon__group')
    if (!group) return
    // Arrow keys on a native select can execute a command, such as inserting a row.
    // Keep lateral button navigation away from form fields. Tab still reaches them.
    const items = [...group.querySelectorAll<HTMLButtonElement>('button:enabled')].filter(item => item.getClientRects().length)
    if (items.length < 2) return
    event.preventDefault()
    event.stopPropagation()
    items[(items.indexOf(target) + (event.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length].focus()
  }
  return <div className="office-ribbon office-ribbon--tabbed">
    <div className="office-ribbon__head">
      <header>
        <FitRow outerClassName="office-ribbon__file" className="office-leaf-toolbar office-ribbon__strip">
          <div ref={strip} role="tablist" aria-label={label} onKeyDown={navigate}>
            {tabs.map((tab, i) => <button key={tab.label} type="button" role="tab" id={`${id}-tab-${i}`}
              aria-selected={i === index} aria-controls={`${id}-panel-${i}`} tabIndex={i === index ? 0 : -1}
              onClick={() => select(i)}>{tab.label}</button>)}
          </div>
          <div className="office-ribbon__actions">{header}</div>
        </FitRow>
      </header>
      <button type="button" title={shown ? '收起工具栏' : '展开工具栏'}
        aria-label={shown ? '收起工具栏' : '展开工具栏'} aria-expanded={shown} aria-controls={id}
        onClick={toggle}><Icon size={16} aria-hidden="true" /></button>
    </div>
    <div ref={panels} id={id} className="office-ribbon__tools" hidden={!shown} onKeyDown={panelKey}>
      {tabs.map((tab, i) => <div role="tabpanel" key={tab.label} id={`${id}-panel-${i}`}
        aria-labelledby={`${id}-tab-${i}`} hidden={index !== i}>
        <FitRow className={`office-ribbon__band ${tab.className ?? ''}`} role="toolbar" aria-label={tab.toolbarLabel ?? tab.label}>
          {tab.content}
        </FitRow>
      </div>)}
    </div>
  </div>
}
