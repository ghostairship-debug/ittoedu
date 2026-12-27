import { keymap, type Command } from '@codemirror/view'

// The browser can only move to nodes CodeMirror has rendered, not to the end of a long file.
function documentEdge(end: boolean, extend = false): Command {
  return view => {
    const head = end ? view.state.doc.length : 0
    view.dispatch({ selection: { anchor: extend ? view.state.selection.main.anchor : head, head },
      scrollIntoView: true, userEvent: 'select' })
    return true
  }
}

export const sourceNavigation = keymap.of([
  { key: 'Mod-Home', run: documentEdge(false), shift: documentEdge(false, true) },
  { key: 'Mod-End', run: documentEdge(true), shift: documentEdge(true, true) },
])
