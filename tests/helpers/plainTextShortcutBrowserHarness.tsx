import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { useState } from 'react'
import { CanvasPlainTextEditor } from '../../src/renderer/ui/CanvasPlainTextEditor'
import { isEditorTextInputEvent } from '../../src/renderer/editing/inputFocus'
import { editorShortcut } from '../../src/shared/editorShortcuts'

export function mountPlainTextShortcutHarness(container: HTMLElement) {
  const root = createRoot(container), facts = { draft: 'alpha beta', commits: [] as string[], objectActions: [] as string[],
    clipboard: '', clipboardKeys: [] as string[] }
  // Cancel the browser's OS clipboard action during capture, even if focus
  // has left the editor. Only this page's in-memory plain text crosses events.
  window.addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey) || !['KeyC', 'KeyX', 'KeyV'].includes(event.code)) return
    event.preventDefault()
    const command = editorShortcut(event)
    if (command !== 'copy' && command !== 'cut' && command !== 'paste') return
    if (!event.isTrusted || !(event.target instanceof HTMLElement) || !container.contains(event.target)) return
    facts.clipboardKeys.push(command)
    const data = new DataTransfer()
    if (command === 'paste') data.setData('text/plain', facts.clipboard)
    const useDefault = event.target.dispatchEvent(new ClipboardEvent(command, {
      clipboardData: data, bubbles: true, cancelable: true,
    }))
    if (command === 'paste') return // CanvasPlainTextEditor owns insertion and native undo.
    facts.clipboard = useDefault ? document.getSelection()?.toString() ?? '' : data.getData('text/plain')
    if (useDefault && command === 'cut') document.execCommand('delete')
  }, true)
  // Observe shortcuts escaping the inline owner with the same input check as HtmlPreviewPane.
  container.addEventListener('keydown', event => {
    const shortcut = editorShortcut(event)
    if (shortcut && !isEditorTextInputEvent(event)) facts.objectActions.push(shortcut)
  })
  function View() {
    const [value, setValue] = useState(facts.draft)
    return <CanvasPlainTextEditor presentation="inline" label="Shared inline text" bounds={{ x: 20, y: 20, width: 400, height: 80 }} value={value} multiline
      onDraftChange={text => { facts.draft = text; setValue(text) }} onCommit={text => { facts.commits.push(text) }} onCancel={() => {}} />
  }
  flushSync(() => root.render(<View />))
  return facts
}
