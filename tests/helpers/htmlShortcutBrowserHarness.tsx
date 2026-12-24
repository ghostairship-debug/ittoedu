import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { useEffect, useState } from 'react'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import type { HtmlPreviewLease } from '../../src/shared/workbench/htmlPreview'
import { HtmlPreviewPane } from '../../src/renderer/documentFiles/html/HtmlPreviewPane'
import { HtmlTextDrafts } from '../../src/renderer/documentFiles/html/htmlTextDrafts'
import { workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'
import { ElementTextCardLayer } from '../../src/renderer/workbench/elementCards/ElementTextCards'
import { elementCards } from '../../src/renderer/workbench/elementCards/elementCardController'

export function mountHtmlShortcutHarness(container: HTMLElement, initial: DocumentSnapshot, lease: HtmlPreviewLease, withCards = false) {
  const root = createRoot(container), textDrafts = new HtmlTextDrafts()
  let latest = initial
  const facts = { errors: [] as string[], cards: () => elementCards.texts().map(card => ({
    ...card, pickedElement: elementCards.matchesTextCapture(card.key, { documentId: latest.documentId, epoch: latest.epoch,
      revision: latest.revision, targets: [card.target], label: card.label }, true),
  })) }
  function View() {
    const [committed, setCommitted] = useState(initial)
    const [currentLease, setLease] = useState(lease)
    const update = (next: DocumentSnapshot) => { latest = next; flushSync(() => setCommitted(next)) }
    useEffect(() => {
      if ((window as any).readHtmlModule) return workbenchSelection.setFallback((window as any).readHtmlModule)
      if (withCards) return workbenchSelection.register(initial.documentId, async () => latest)
    }, [])
    const documents = (window as any).openHtmlModule && { open: (window as any).openHtmlModule, dispatch: (window as any).editHtmlModule }
    ;(window as any).desktopAPI = { documents, workspaceFiles: async (request: unknown) => {
      const packet = await (window as any).htmlShortcutCall(request)
      update(packet.snapshot)
      return packet.response
    } }
    const history = async (direction: 'undo' | 'redo') => {
      try { update(await (window as any).htmlShortcutHistory(direction)) }
      catch (error) { facts.errors.push(error instanceof Error ? error.message : String(error)) }
    }
    return <><HtmlPreviewPane lease={currentLease} committed={committed} tabId="shortcut-tab" textDrafts={textDrafts}
      onReloadRequest={withCards ? () => setLease({ ...lease, leaseId: crypto.randomUUID(), loadId: crypto.randomUUID(),
        revision: committed.revision, url: lease.url + '?revision=' + committed.revision }) : undefined}
      onUndo={() => { void history('undo') }} onRedo={() => { void history('redo') }} />
      {withCards && <ElementTextCardLayer />}</>
  }
  flushSync(() => root.render(<View />))
  return facts
}
