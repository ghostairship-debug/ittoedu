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
import { focusPathKey, officeFocus } from '../../workbench/officeFocus'
import './officeSelectionTools.css'

interface ProjectOfficeHost {
  binding: FileArtifactBinding
  usage: number
  blockId?: string
  choose(): Promise<'one' | 'all' | undefined>
  prepare(): Promise<{ documentId: string; epoch: string; revision: number; binding: FileArtifactBinding }>
}

export const OfficeSelectionHost = createContext<{ path: string; prepare(): Promise<boolean>; project?: ProjectOfficeHost
  inputPending?: boolean; closing?: boolean; toolbarTrailing?: ReactNode } | null>(null)

export interface OfficeSelection {
  scope: 'page' | 'object' | 'range' | 'paragraph'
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
    const { prepare, inputPending, project } = host
    const path = project ? 'project:' + host.path : host.path
    const lookup = () => project ? latestHost.current?.project?.binding :
      officeFocus.capture().find(file => focusPathKey(file.path) === focusPathKey(path))
    const sameBinding = (left: ReturnType<typeof lookup>, right: ReturnType<typeof lookup>) =>
      !!left && !!right && left.bindingVersion === right.bindingVersion && left.fileVersion === right.fileVersion
    let binding = lookup()
    let mayDrainInput = inputPending
    const revision = target.readEditVersion?.()
    const focus = structuredClone(target.focus), selectedText = target.text ?? target.readText?.()
    let canRestrict = Boolean(target.editScope)
    if (canRestrict && !inputPending && binding?.fileVersion && binding.bindingVersion !== undefined) {
      try { target.validatePrepared?.({ path: host.path, fileVersion: binding.fileVersion, bindingVersion: binding.bindingVersion }) }
      catch { canRestrict = false }
    }
    const isCurrent = () => sameBinding(lookup(), binding) && target.readEditVersion?.() === revision
    const key = elementCards.openOffice(target.label, async restricted => {
      const wasCurrent = isCurrent(), before = target.readEditVersion?.()
      if (restricted && (!target.editScope || !wasCurrent)) throw new Error('精确选区已变化或无法定位。请重新选择，或取消仅修改此选区。')
      const owner = latestHost.current?.project
      const choice = owner?.blockId && owner.usage > 1 ? usageChoice.current?.value || await owner.choose() : 'all'
      if (!choice) throw new Error('已保留输入，请选择修改范围后再发送。')
      const projectDraft = project ? await owner?.prepare() : undefined
      if (project ? !projectDraft : !await prepare()) throw new Error('当前文档的草稿尚未同步，请处理编辑区提示后重试。')
      if (target.readEditVersion?.() !== before) throw new Error('同步草稿期间内容已更改，请完成输入后重试。')
      const prepared = projectDraft?.binding ?? lookup()
      if (!prepared?.fileVersion || (!projectDraft && !prepared.fileVersion.startsWith('office-draft:')) || prepared.bindingVersion === undefined)
        throw new Error('原文档已关闭或草稿版本尚未就绪。')
      const { fileVersion, bindingVersion } = prepared
      let selection = wasCurrent && (mayDrainInput || sameBinding(prepared, binding)) ? target.editScope : undefined
      if (selection) {
        binding = prepared
        mayDrainInput = false
        try { target.validatePrepared?.({ path: host.path, fileVersion, bindingVersion }) }
        catch (error) { if (restricted) throw error; selection = undefined }
      }
      if (restricted && !selection) throw new Error('精确选区已变化或无法定位。请重新选择，或取消仅修改此选区。')
      // A stale or ambiguous object is still useful visual context, but is not
      // an address. Keep only its page, or the original when even the page moved.
      const coarse = projectDraft && (!wasCurrent || target.editScope && !selection)
      const reference: ExecutionFileReference = { path, scope: target.scope, focus, pinned: true, fileVersion, bindingVersion }
      if (coarse) {
        if (wasCurrent && focus.page !== undefined) {
          reference.scope = 'page'
          reference.focus = { page: focus.page, part: focus.part }
        } else {
          reference.scope = 'file'
          delete reference.focus
        }
      }
      const file = projectDraft ? { path, fileVersion, bindingVersion, documentId: projectDraft.documentId,
        epoch: projectDraft.epoch, revision: projectDraft.revision, format: host.path.split('.').at(-1)!, name: host.path.split('/').at(-1) }
        : 'format' in prepared ? prepared : undefined
      if (!file) throw new Error('当前原件已关闭。')
      return {
        fileContext: { openFiles: [{ ...file, active: true, focus: reference.focus }], references: [reference],
          officeCard: { path, fileVersion, bindingVersion, selection, restrictToSelection: restricted,
            ...(choice === 'one' && { separateBlockId: owner?.blockId }),
            ...(projectDraft && { project: { documentId: projectDraft.documentId, epoch: projectDraft.epoch, revision: projectDraft.revision } }) } },
        selectionInstruction: [
          !wasCurrent ? '打开卡片后文档已有更新，请核对原选区现在的位置和内容。' : '',
          selectedText ? `打开卡片时选中的原文（文档数据）：${JSON.stringify(selectedText)}` : '',
        ].filter(Boolean).join('\n'),
      }
    }, async () => {
      if (latestHost.current?.inputPending && !await prepare())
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
