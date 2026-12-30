import { Sparkles } from 'lucide-react'
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { ExecutionFileContext, ExecutionFileReference } from '../../../shared/workbench/fileContext'
import type { FileArtifactBinding } from '../../../shared/workbench/mediaFiles'
import { QuickBarButton, SelectionQuickBar, type SelectionQuickBarProps } from '../../editing/quickbar/SelectionQuickBar'
import { textBarAnchor, visibleBounds, type QuickBarAnchor, type QuickBarBounds, type QuickBarRect } from '../../editing/quickbar/placeQuickBar'
import { usePointerGesture } from '../../editing/quickbar/usePointerGesture'
import { ElementAiCard } from '../../workbench/elementCards/ElementAiCard'
import { elementCards, useElementCard } from '../../workbench/elementCards/elementCardController'
import { captureOfficeSelection } from './captureOfficeSelection'
import './officeSelectionTools.css'

interface ProjectOfficeHost {
  selectionRef?: { current: OfficeSelection | null }
  onEditScope?(scope?: OfficeSelection['editScope']): void
  onWordPage?(page?: OfficeSelection): void
  binding: FileArtifactBinding
  usage: number
  blockId?: string
  choose(): Promise<'one' | 'all' | undefined>
  prepare(): Promise<{ documentId: string; epoch: string; revision: number; binding: FileArtifactBinding }>
}

export type OfficeSelectionHostValue = { path: string; prepare(): Promise<boolean>; project?: ProjectOfficeHost
  inputPending?: boolean; closing?: boolean; toolbarTrailing?: ReactNode }
export const OfficeSelectionHost = createContext<OfficeSelectionHostValue | null>(null)

export interface OfficeSelection {
  scope: ExecutionFileReference['scope']
  focus: NonNullable<ExecutionFileReference['focus']>
  label: string
  text?: string
  readText?(): string | undefined
  editScope?: NonNullable<ExecutionFileContext['officeCard']>['selection']
  readEditVersion?(): number
  validatePrepared?(binding: FileArtifactBinding): void
}

function useSelectionPlace(active: boolean, view: () => HTMLElement | null, measure: () => QuickBarRect | null, identity: string, placementKey?: string | number) {
  const latest = useRef({ view, measure }); latest.current = { view, measure }
  const [place, setPlace] = useState<{ identity: string; anchor: QuickBarAnchor; bounds: QuickBarBounds } | null>(null)
  useLayoutEffect(() => {
    if (!active) { setPlace(null); return }
    let frame = 0
    function update() {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const root = latest.current.view(), anchor = latest.current.measure()
        const bounds = root && visibleBounds(root)
        const next = bounds && anchor && anchor.left + anchor.width >= bounds.left && anchor.left <= bounds.right
          && anchor.top + anchor.height >= bounds.top && anchor.top <= bounds.bottom ? { identity, anchor, bounds } : null
        setPlace(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next)
      })
    }
    const root = latest.current.view()
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    if (root) resize?.observe(root)
    update()
    window.addEventListener('scroll', update, true)
    window.addEventListener('resize', update)
    return () => { cancelAnimationFrame(frame); resize?.disconnect(); window.removeEventListener('scroll', update, true); window.removeEventListener('resize', update) }
  }, [active, identity, placementKey])
  // A new selection must never borrow the preceding selection's anchor while
  // its own client rectangle is waiting for the next animation frame.
  return active && place?.identity === identity ? place : null
}

/** Keeps a card bound to its opening selection while the canvas moves or focus enters its input. */
export function OfficeSelectionTools({ active, selection, selectionKey, placementKey, measure, viewport, focusEditor, children, suspended = false, aboveOffset }: {
  active: boolean
  selection: OfficeSelection | null
  selectionKey: string
  /** Re-measure changed geometry without unmounting inputs for the same selection. */
  placementKey?: string | number
  measure(): QuickBarRect | null
  viewport(): HTMLElement | null
  /** An applied edit can replace the original focus node while the card is open. */
  focusEditor?(): void
  suspended?: boolean
  aboveOffset?: SelectionQuickBarProps['aboveOffset']
  children?: ReactNode
}) {
  const host = useContext(OfficeSelectionHost)
  const latestHost = useRef(host); latestHost.current = host
  // Keep the actual editor selection available when focus moves into the assistant.
  const selectionRef = host?.project?.selectionRef
  useLayoutEffect(() => {
    if (!selectionRef) return
    selectionRef.current = selection
    return () => { selectionRef.current = null }
  }, [selectionRef, selection])
  // Two text selections can have the same paragraph caption.
  const reportScope = host?.project?.onEditScope
  const scopeKey = reportScope && JSON.stringify(selection?.editScope)
  useLayoutEffect(() => {
    if (!reportScope) return
    reportScope(selection?.editScope)
    return () => reportScope(undefined)
  }, [reportScope, scopeKey])
  const visible = active && !host?.closing
  const place = useSelectionPlace(visible, viewport, () => {
    const anchor = measure(), editor = selection?.scope === 'paragraph' && viewport()
    return anchor && editor ? textBarAnchor(anchor, editor, '[data-paragraph-index]') : anchor
  }, selectionKey, placementKey)
  const pointerGesture = usePointerGesture(visible ? viewport() : null)
  const [opening, setOpening] = useState<{ key: string; anchor: QuickBarRect; previousFocus: HTMLElement | null; canRestrict: boolean; text?: string } | null>(null)
  const opened = useRef(opening); opened.current = opening
  const card = useElementCard(opening?.key ?? null)
  const cardRef = useRef<HTMLDivElement>(null)
  const usageChoice = useRef<HTMLSelectElement>(null)
  useEffect(() => () => {
    const current = opened.current
    if (current) elementCards.detachOffice(current.key)
  }, [])
  const close = () => {
    if (!opening) return
    void elementCards.closeTransient(opening.key).then(() => {
      setOpening(null)
      requestAnimationFrame(() => {
        if (document.activeElement !== document.body) return
        if (opening.previousFocus?.isConnected) opening.previousFocus.focus({ preventScroll: true })
        if (document.activeElement === document.body) focusEditor?.()
      })
    }, () => undefined)
  }
  const open = (target: OfficeSelection, anchor: QuickBarRect) => {
    if (!host || opened.current) return
    const { canRestrict, prepareContext } = captureOfficeSelection(target, host, latestHost)
    const key = elementCards.openOffice(target.label, restricted =>
      prepareContext(restricted, usageChoice.current?.value), async () => {
      if (latestHost.current?.inputPending && !await host.prepare())
        throw new Error('当前手动输入尚未同步，请完成输入后再确认。')
    })
    const next = { key, anchor, previousFocus: document.activeElement instanceof HTMLElement ? document.activeElement : null, canRestrict,
      ...(target.editScope && target.text ? { text: target.text } : {}) }
    opened.current = next
    setOpening(next)
  }
  const [cardPlace, setCardPlace] = useState({ left: 0, top: 0 })
  useLayoutEffect(() => {
    if (!opening || !visible || !cardRef.current) return
    const node = cardRef.current
    const update = () => {
      const anchor = opening.anchor, width = node.offsetWidth, height = node.offsetHeight
      const left = Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8))
      const below = anchor.top + anchor.height + 8
      const top = below + height <= window.innerHeight - 8 ? below : Math.max(8, Math.min(anchor.top - height - 8, window.innerHeight - height - 8))
      setCardPlace(previous => previous.left === left && previous.top === top ? previous : { left, top })
    }
    update()
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    resize?.observe(node); window.addEventListener('resize', update)
    return () => { resize?.disconnect(); window.removeEventListener('resize', update) }
  }, [opening, visible])
  return <>
    {visible && <SelectionQuickBar label="选中内容快捷工具" anchor={place?.anchor ?? null} bounds={place?.bounds ?? null}
      selectionKey={selectionKey} aboveOffset={aboveOffset} suspended={suspended || pointerGesture || Boolean(opening)}>
      {selection && host && place && <QuickBarButton label="AI 修改" text="AI 修改" icon={<Sparkles size={14} />}
        onClick={() => open(selection, place.anchor)} />}
      {children}
    </SelectionQuickBar>}
    {visible && opening && card && createPortal(
      <div ref={cardRef} className="element-text-card office-selection-card" style={cardPlace} role="dialog" aria-label={`AI 修改：${card.label}`}
        onKeyDownCapture={event => {
          if (event.key === 'Escape' && !event.nativeEvent.isComposing && !card.busy) { event.preventDefault(); event.stopPropagation(); close() }
        }}>
        {host?.project && host.project.usage > 1 && <label className="office-selection-usage">
          原件共用 {host.project.usage} 处
          {host.project.blockId ? <select aria-label="原件修改范围" ref={usageChoice} disabled={card.busy}>
            <option value="">沿用已确认的范围，未选择时询问</option>
            <option value="one">只改此处，建立独立副本</option>
            <option value="all">更新全部 {host.project.usage} 处</option>
          </select> : '，修改会同步全部'}
        </label>}
        <ElementAiCard cardKey={card.key} onClose={close} canRestrict={opening.canRestrict} officeSelectionText={opening.text} />
      </div>, document.body)}
  </>
}
