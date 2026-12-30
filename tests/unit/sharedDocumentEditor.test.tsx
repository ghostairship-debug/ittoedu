import * as editorSession from '@/renderer/document/editorSession'
import { FONT_FAMILY_OPTIONS } from '@/shared/fonts/fontFamilyCatalog'
import { describe, expect, it, vi } from 'vitest'
import { createRef, StrictMode } from 'react'
import { render, cleanup, act, fireEvent, within } from '@testing-library/react'
import { SharedDocumentEditor, type SharedDocumentEditorHandle } from '@/renderer/document/SharedDocumentEditor'
import type { MarkdownProjection } from '@/shared/document/markdownIdentity'
import { parseDocumentMarkdown, serializeDocumentMarkdown } from '@/shared/document/markdown'
import { TextSelection } from 'prosemirror-state'
import { Slice } from 'prosemirror-model'
import { splitBlock, joinBackward } from 'prosemirror-commands'
import { createLayoutEditor } from '@/renderer/document/editorSession'
import { layoutPreviewKey, layoutPreviewPlugin } from '@/renderer/document/editPreviewWidgets'
import { fromEditorDocument, toEditorDocument, editorPositionToPoint, renewEditorIdentities } from '@/renderer/document/documentAdapter'
import type { DocumentContent } from '@/shared/document/content'
import { emptyDocumentResources } from '@/shared/document/resources'

const content: DocumentContent = { blocks: [
  { id: 'p1', type: 'paragraph', content: { inlines: [{ type: 'text', text: '中文😀' }, { type: 'math', formulaId: 'f1', latex: 'x^2', accessibleText: 'x的平方' }, { type: 'text', text: '末尾', style: { bold: true, color: '#112233' } }] } },
  { id: 'p2', type: 'paragraph', content: { inlines: [{ type: 'text', text: '第二段' }] } },
  { id: 'list', type: 'list', ordered: false, items: [{ id: 'item', content: { inlines: [{ type: 'text', text: '列表' }] } }] },
  { id: 'table', type: 'table', columns: [{ id: 'column', header: { inlines: [{ type: 'text', text: '表头' }] } }], rows: [{ id: 'row', cells: { column: { inlines: [{ type: 'text', text: '单元格' }] } } }] },
] }
function mount() {
  const element = document.createElement('div'); document.body.append(element)
  const change = vi.fn(); const undo = vi.fn(); const redo = vi.fn(); const diagnostic = vi.fn()
  const editor = createLayoutEditor(element, { document: { content, resources: emptyDocumentResources() }, revision: '1', change, undo, redo, diagnostic })
  return { ...editor, change, undo, redo, diagnostic, cleanup: () => { editor.destroy(); element.remove() } }
}
describe('sharedDocumentEditor', () => {
  it('moves the layout caret and pinned range without serializing the source revision', () => {
    const source = '正文选区'.repeat(1024)
    const parsed = parseDocumentMarkdown(source, { target: 'file', createId: () => 'paragraph' })
    if (parsed.status !== 'valid') throw new Error('Expected valid Markdown')
    const factory = vi.spyOn(editorSession, 'createLayoutEditor'), onSelection = vi.fn()
    const rendered = render(<SharedDocumentEditor target="file" initialMode="layout" document={parsed.document}
      sourceMap={parsed.sourceMap} sourceDraft={source} revision={source} onChange={() => true}
      onSelection={onSelection} onDraft={vi.fn()} onUndo={vi.fn()} onRedo={vi.fn()} />)
    const { view } = factory.mock.results.at(-1)!.value as ReturnType<typeof createLayoutEditor>
    const stringify = vi.spyOn(JSON, 'stringify')
    try {
      for (const end of [2, 4, 6]) {
        act(() => view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2, end))))
        expect(onSelection).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'text', revision: source,
          head: expect.objectContaining({ offset: end - 1 }) }))
      }
      expect(stringify.mock.calls.some(([value]) => value?.revision === source)).toBe(false)
    } finally { stringify.mockRestore(); factory.mockRestore(); rendered.unmount() }
  })

  it('discards only the local file draft while retaining original unsupported source verbatim', async () => {
    const source = '<div>完整原始课文</div>\n'
    const original = { content: { blocks: [] }, resources: emptyDocumentResources() }
    const handle = createRef<SharedDocumentEditorHandle>(), onDraft = vi.fn()
    const view = render(<SharedDocumentEditor ref={handle} document={original} sourceDraft={source} revision="original" target="file" initialMode="source" onChange={() => true} onDraft={onDraft} onUndo={() => {}} onRedo={() => {}} />)
    try {
      await act(async () => { await handle.current!.discardDraft() })
      expect(onDraft.mock.calls.at(-1)?.[0]).toBe(source)
      expect((await handle.current!.drainSource()).source).toBe(source)
      expect((await handle.current!.drainSource()).ready).toBe(true)
      expect(view.getByRole('textbox', { name: '正文编辑' })).toBeInTheDocument()
      expect(view.container.querySelector('pre')?.textContent).toBe(source.trimEnd())
    } finally { view.unmount() }
  })
  it('uses one full toolbar for inline range and caret formatting while retaining Flow selection tools', () => {
    const factory = vi.spyOn(editorSession, 'createLayoutEditor')
    const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 600, 400))
    const initial = { content: { blocks: [{ id: 'toolbar-body', type: 'paragraph' as const,
      content: { inlines: [{ type: 'text' as const, text: 'alpha beta' }] } }] }, resources: emptyDocumentResources() }
    const props = { document: initial, revision: '1', onChange: vi.fn(), onDraft() {}, onUndo() {}, onRedo() {} }
    const toolbarHost = document.createElement('div'); document.body.append(toolbarHost)
    try {
      const inline = render(<SharedDocumentEditor {...props} contentScope="inline-text" toolbarHost={toolbarHost} />)
      const editor = factory.mock.results.at(-1)!.value as ReturnType<typeof createLayoutEditor>
      act(() => { editor.view.focus(); editor.view.dispatch(editor.view.state.tr.setSelection(TextSelection.create(editor.view.state.doc, 1, 6))) })
      expect(inline.queryByRole('toolbar', { name: '选中内容快捷工具' })).toBeNull()
      const full = within(toolbarHost).getByRole('toolbar', { name: '正文工具' })
      fireEvent.click(within(full).getByRole('button', { name: '加粗' }))
      let block = fromEditorDocument(editor.view.state.doc).blocks[0]
      expect(block.type === 'paragraph' && block.content.inlines[0]).toMatchObject({ text: 'alpha', style: { bold: true } })
      fireEvent.click(within(full).getByRole('button', { name: '清除文字格式' }))
      block = fromEditorDocument(editor.view.state.doc).blocks[0]
      expect(block.type === 'paragraph' && block.content.inlines.every(value => value.type !== 'text' || !value.style?.bold)).toBe(true)
      act(() => editor.view.dispatch(editor.view.state.tr.setSelection(TextSelection.create(editor.view.state.doc, editor.view.state.doc.content.size - 1))))
      fireEvent.click(within(full).getByRole('button', { name: '加粗' }))
      act(() => editor.view.dispatch(editor.view.state.tr.insertText('!')))
      block = fromEditorDocument(editor.view.state.doc).blocks[0]
      expect(block.type === 'paragraph' && block.content.inlines.at(-1)).toMatchObject({ text: '!', style: { bold: true } })
      fireEvent.click(within(full).getByRole('button', { name: '清除文字格式' }))
      act(() => editor.view.dispatch(editor.view.state.tr.insertText('?')))
      block = fromEditorDocument(editor.view.state.doc).blocks[0]
      expect(block.type === 'paragraph' && block.content.inlines.at(-1)).toMatchObject({ text: '?' })
      const lastInline = block.type === 'paragraph' ? block.content.inlines.at(-1) : undefined
      expect(lastInline?.type === 'text' && lastInline.style?.bold).toBeFalsy()
      inline.unmount()

      const flow = render(<SharedDocumentEditor {...props} target="flow" />)
      const flowEditor = factory.mock.results.at(-1)!.value as ReturnType<typeof createLayoutEditor>
      act(() => { flowEditor.view.focus(); flowEditor.view.dispatch(flowEditor.view.state.tr.setSelection(TextSelection.create(flowEditor.view.state.doc, 1, 6))) })
      const top = within(flow.getByRole('toolbar', { name: '正文工具' }))
      expect(top.getByLabelText('字号')).toBeVisible()
      expect(top.getByLabelText('字体')).toBeVisible()
      fireEvent.click(top.getByRole('button', { name: '上标' }))
      const superscript = fromEditorDocument(flowEditor.view.state.doc).blocks[0]
      expect(superscript.type === 'paragraph' && superscript.content.inlines[0]).toMatchObject({ text: 'alpha', style: { baseline: 0.35 } })
      expect(top.getByRole('button', { name: '下标' })).toBeVisible()
      const compact = flow.getByRole('toolbar', { name: '选中内容快捷工具' })
      expect(within(compact).getByRole('button', { name: '加粗' })).toBeVisible()
      fireEvent.click(within(compact).getByRole('button', { name: '加粗' }))
      fireEvent.click(within(compact).getByRole('button', { name: '更多文字格式' }))
      fireEvent.click(flow.getByRole('menuitem', { name: '清除文字格式' }))
      const flowBlock = fromEditorDocument(flowEditor.view.state.doc).blocks[0]
      expect(flowBlock.type === 'paragraph' && flowBlock.content.inlines.every(value => value.type !== 'text' || !value.style?.bold)).toBe(true)
    } finally { cleanup(); toolbarHost.remove(); factory.mockRestore(); bounds.mockRestore() }
  })
  it('formats selected Markdown paragraphs as one numbered list while keeping a backward selection and inline marks', () => {
    const factory = vi.spyOn(editorSession, 'createLayoutEditor')
    const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 520, 400))
    try {
      const draft = '# 标题\n\n测**量初温**\n\n记录[读数](<./table.md>)\n'
      const options = { target: 'file' as const, createId: () => crypto.randomUUID(), recoverUnsupportedBlocks: true }
      const initial = parseDocumentMarkdown(draft, options)
      if (initial.status !== 'valid') throw new Error('Expected two valid paragraphs')
      let parsed: MarkdownProjection | undefined
      const change = vi.fn(() => true)
      const props = { compactDocumentToolbar: true, initialMode: 'layout' as const, target: 'file' as const, onChange: change,
        onDraft: (_text: string, _issues: unknown, value?: MarkdownProjection) => { parsed = value }, onUndo() {}, onRedo() {} }
      const original = <SharedDocumentEditor {...props} document={initial.document} sourceDraft={draft} sourceMap={initial.sourceMap} revision={draft} />
      const view = render(original)
      const editor = factory.mock.results.at(-1)!.value as ReturnType<typeof createLayoutEditor>
      editor.view.setProps({ handleScrollToSelection: () => true })
      const doc = editor.view.state.doc
      const selection = TextSelection.create(doc, doc.content.size - 2, doc.firstChild!.nodeSize + 2)
      act(() => { editor.view.focus(); editor.view.dispatch(editor.view.state.tr.setSelection(selection)) })
      const toolbar = within(view.getByRole('toolbar', { name: '正文工具' }))
      fireEvent.click(toolbar.getByRole('button', { name: '更多正文工具' }))
      expect(view.queryByRole('toolbar', { name: '选中内容快捷工具' })).toBeNull()
      fireEvent.click(toolbar.getByRole('button', { name: '有序列表' }))
      const after = editor.view.state
      expect(fromEditorDocument(after.doc).blocks.slice(1)).toMatchObject([
        { type: 'list', ordered: true, items: initial.document.content.blocks.slice(1).map(block => ({ content: 'content' in block && block.content })) },
      ])
      expect(after.selection).toMatchObject({ anchor: selection.anchor + 1, head: selection.head + 1 })
      expect(view.queryByRole('alert')?.textContent).toBeUndefined()
      expect(change).toHaveBeenCalledWith(expect.objectContaining({ content: fromEditorDocument(after.doc) }), expect.anything())
      if (!parsed) throw new Error('Expected the accepted projection for the file host')
      const source = parsed.source
      view.rerender(<SharedDocumentEditor {...props} document={parsed.document} sourceDraft={source} sourceMap={parsed.sourceMap} revision={source} />)
      expect(editor.view.state.selection.toJSON()).toEqual(after.selection.toJSON())
      const caret = after.selection.head
      act(() => editor.view.dispatch(editor.view.state.tr.setSelection(TextSelection.create(after.doc, caret))))
      const externalSource = source.replace('# 标题', '# 课前标题')
      const external = parseDocumentMarkdown(externalSource, { ...options, previous: parsed })
      if (external.status !== 'valid') throw new Error('Expected a heading and a numbered list')
      view.rerender(<SharedDocumentEditor {...props} document={external.document} sourceDraft={externalSource} sourceMap={external.sourceMap} revision={externalSource} />)
      expect(editor.view.state.selection.head).toBe(caret + 2)
      view.rerender(original)
      expect(fromEditorDocument(editor.view.state.doc).blocks.map(block => block.type)).toEqual(['heading', 'paragraph', 'paragraph'])
    } finally { cleanup(); factory.mockRestore(); bounds.mockRestore() }
  })
  it('retains Flow presentation views through resource refresh without changing document content', () => {
    const element = document.createElement('div'); document.body.append(element)
    const flowDocument = { content: { blocks: [
      { id: 'section', type: 'section' as const, title: { inlines: [{ type: 'text' as const, text: '小节' }] }, collapsedByDefault: false, blocks: [content.blocks[0]!] },
      { id: 'quote', type: 'quote' as const, content: { inlines: [{ type: 'text' as const, text: '引用' }] }, citation: { inlines: [{ type: 'text' as const, text: '来源' }] } },
    ] }, resources: emptyDocumentResources() }
    const change = vi.fn(), options = { document: flowDocument, revision: '1', presentation: 'flow' as const, change, diagnostic: vi.fn(), undo: vi.fn(), redo: vi.fn(), objectRevision: {} }
    const editor = createLayoutEditor(element, options)
    try {
      expect(element.querySelector('details[open] > summary [data-flow-idle-rich-text]')?.textContent).toBe('小节')
      expect(element.querySelector('blockquote > cite [data-flow-idle-rich-text]')?.textContent).toBe('来源')
      expect(element.querySelector('.document-object')).toBeNull()
      editor.update({ ...options, objectRevision: {} })
      expect(element.querySelector('details[open] > summary')?.textContent).toBe('小节')
      expect(element.querySelector('p[data-flow-body-block="paragraph"] [data-flow-idle-rich-text]')).toBeTruthy()
      expect(fromEditorDocument(editor.view.state.doc)).toEqual(flowDocument.content)
      expect(change).not.toHaveBeenCalled()
    } finally { editor.destroy(); element.remove() }
  })
  it('shows the full formal font catalog, mixed selection and stored input style, then refreshes after owner Undo', () => {
    const factory = vi.spyOn(editorSession, 'createLayoutEditor')
    const initial = { content: { blocks: [{ id: 'font-body', type: 'paragraph' as const, content: { inlines: [
      { type: 'text' as const, text: '甲乙', style: { fontFamily: 'SimSun', fontSize: 20, bold: true } },
      { type: 'text' as const, text: '丙丁', style: { fontFamily: 'Arial', fontSize: 30 } },
    ] } }] }, resources: emptyDocumentResources() }
    const onChange = vi.fn(); const onDraft = vi.fn()
    const props = { document: initial, revision: '1', target: 'file' as const, onChange, onDraft, onUndo() {}, onRedo() {} }
    const rendered = render(<SharedDocumentEditor {...props} />)
    const editor = factory.mock.results.at(-1)!.value as ReturnType<typeof createLayoutEditor>
    try {
      const family = rendered.getByLabelText('字体') as HTMLSelectElement
      expect(Array.from(family.options).filter(option => option.value).map(option => option.value)).toEqual(FONT_FAMILY_OPTIONS.map(option => option.family))
      expect(family.value).toBe('SimSun')
      act(() => editor.view.dispatch(editor.view.state.tr.setSelection(TextSelection.create(editor.view.state.doc, 1, 5))))
      expect(family.value).toBe('__mixed')
      expect(rendered.getByLabelText('字号').getAttribute('placeholder')).toBe('混合')
      expect(rendered.getByRole('button', { name: '粗体' }).getAttribute('aria-pressed')).toBe('mixed')
      fireEvent.change(family, { target: { value: 'KaiTi' } })
      expect(family.value).toBe('KaiTi')
      const changed = fromEditorDocument(editor.view.state.doc).blocks[0]
      expect(changed.type === 'paragraph' && changed.content.inlines.every(inline => inline.type === 'text' && inline.style?.fontFamily === 'KaiTi')).toBe(true)
      act(() => editor.view.dispatch(editor.view.state.tr.setSelection(TextSelection.create(editor.view.state.doc, 5))))
      fireEvent.change(rendered.getByLabelText('字号'), { target: { value: '32' } })
      expect((rendered.getByLabelText('字号') as HTMLInputElement).value).toBe('32')
      act(() => editor.view.dispatch(editor.view.state.tr.insertText('新')))
      const typed = fromEditorDocument(editor.view.state.doc).blocks[0]
      expect(typed.type === 'paragraph' && typed.content.inlines.at(-1)).toMatchObject({ text: '新', style: { fontFamily: 'KaiTi', fontSize: 32 } })
      // Owner restores the canonical document; editor has no independent Undo history.
      expect(editor.view.state.selection.anchor).toBe(6)
      rendered.rerender(<SharedDocumentEditor {...props} revision="2" />)
      // The removed character maps the caret to the old tail, instead of rebuilding at the first paragraph.
      expect(editor.view.state.selection.anchor).toBe(5)
      expect(fromEditorDocument(editor.view.state.doc)).toEqual(initial.content)
      expect(family.value).toBe('Arial')
      expect((rendered.getByLabelText('字号') as HTMLInputElement).value).toBe('30')
      expect(rendered.getByRole('button', { name: '粗体' }).getAttribute('aria-pressed')).toBe('false')
    } finally { cleanup(); factory.mockRestore() }
  })
  it('captures a clicked DOM caret before toolbar focus changes and preserves subsequent stored marks', () => {
    const factory = vi.spyOn(editorSession, 'createLayoutEditor')
    const initial = { content: { blocks: [{ id: 'caret', type: 'paragraph' as const, content: { inlines: [
      { type: 'text' as const, text: '甲乙', style: { bold: true } }, { type: 'text' as const, text: '丙丁' },
    ] } }] }, resources: emptyDocumentResources() }
    const onChange = vi.fn()
    const rendered = render(<SharedDocumentEditor document={initial} revision="1" target="file" onChange={onChange} onDraft={() => {}} onUndo={() => {}} onRedo={() => {}} />)
    const editor = factory.mock.results.at(-1)!.value as ReturnType<typeof createLayoutEditor>
    try {
      act(() => { editor.view.focus(); editor.view.dispatch(editor.view.state.tr.setSelection(TextSelection.create(editor.view.state.doc, 1, 5))) })
      expect(rendered.getByRole('button', { name: '粗体' })).toHaveAttribute('aria-pressed', 'mixed')
      // Browser caret changes before its asynchronous selectionchange reaches PM.
      const end = editor.view.domAtPos(5)
      document.getSelection()!.collapse(end.node, end.offset)
      expect(editor.view.state.selection.empty).toBe(false)
      fireEvent.pointerDown(rendered.getByRole('toolbar', { name: '正文工具' }))
      fireEvent.change(rendered.getByLabelText('字体'), { target: { value: 'KaiTi' } })
      fireEvent.change(rendered.getByLabelText('字号'), { target: { value: '32' } })
      expect(editor.view.state.selection.empty).toBe(true)
      expect(rendered.getByRole('button', { name: '粗体' })).toHaveAttribute('aria-pressed', 'false')
      expect(onChange).not.toHaveBeenCalled()
      act(() => editor.view.dispatch(editor.view.state.tr.insertText('新')))
      const block = fromEditorDocument(editor.view.state.doc).blocks[0]
      expect(block.type === 'paragraph' && block.content.inlines.at(-1)).toMatchObject({ text: '新', style: { fontFamily: 'KaiTi', fontSize: 32 } })
      expect(block.type === 'paragraph' && block.content.inlines.slice(0, -1)).toEqual(initial.content.blocks[0].content.inlines)
    } finally { cleanup(); factory.mockRestore() }
  })
  it('does not commit source merely because StrictMode remounts its view', () => {
    const onChange = vi.fn(); const onDraft = vi.fn()
    const document = { content, resources: emptyDocumentResources() }
    const rendered = render(<StrictMode><SharedDocumentEditor document={document} sourceDraft={serializeDocumentMarkdown(document)} revision="1" onChange={onChange} onDraft={onDraft} onUndo={() => {}} onRedo={() => {}} /></StrictMode>)
    expect(rendered.getAllByLabelText('正文源文编辑')).toHaveLength(1)
    expect(onChange).not.toHaveBeenCalled()
    expect(onDraft).not.toHaveBeenCalled()
    cleanup()
  })
  it('does not publish a queued composition after the owner unmounts', async () => {
    const editor = mount()
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    editor.view.dispatch(editor.view.state.tr.insertText('未提交', 1))
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    editor.cleanup()
    await Promise.resolve()
    expect(editor.change).not.toHaveBeenCalled()
  })
  it('delegates undo after an external refresh without committing a projection as a new edit', () => {
    const editor = mount(), { view, change, undo, redo, diagnostic } = editor
    try {
      editor.update({ document: { content: { blocks: content.blocks.slice(0, -1) }, resources: emptyDocumentResources() },
        revision: '2', change, undo, redo, diagnostic })
      expect(view.state.doc.textContent).not.toContain('表头')
      view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }))
      expect(undo).toHaveBeenCalledOnce()
      expect(change).not.toHaveBeenCalled()
    } finally { editor.cleanup() }
  })
  it('releases a paste blocked by the active preview and delivers the next attachment on its own', async () => {
    const element = document.createElement('div'); document.body.append(element)
    const change = vi.fn(), blocked = vi.fn(), discard = vi.fn(async () => {})
    const editor = createLayoutEditor(element, { document: { content, resources: emptyDocumentResources() }, revision: '1',
      change, diagnostic: vi.fn(), undo() {}, redo() {}, projectionPlugins: [layoutPreviewPlugin(blocked)],
      clipboardResourcePort: context => ({ discard, prepareResources: async () => ({
        resources: { assets: [{ assetId: 'pasted-image', source: { kind: 'project' } }], components: [] },
        assetIds: { image: 'pasted-image' }, components: [], prepared: context,
      }) }),
    })
    const { view } = editor
    const source = toEditorDocument({ blocks: [{ id: 'media', type: 'media', mediaKind: 'image', assetId: 'image', layout: 'content-width' }] })
    const paste = async (context: string) => {
      const data = JSON.stringify({ editorId: 'other', context, slice: new Slice(source.content, 0, 0).toJSON(),
        resources: { assets: [{ assetId: 'image', source: { kind: 'project' } }], components: [] } })
      view.someProp('handlePaste', handle => handle(view, { clipboardData: { getData: () => data } } as unknown as ClipboardEvent, Slice.empty))
      await editor.drain()
    }
    try {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 3))
        .setMeta(layoutPreviewKey, { editId: 'edit', from: 1, to: 3, value: '进行中', cancel() {} }))
      await paste('blocked')
      expect(blocked).toHaveBeenCalledOnce()
      expect(change).not.toHaveBeenCalled()
      view.dispatch(view.state.tr.setMeta(layoutPreviewKey, null))
      await paste('applied')
      expect(change).toHaveBeenCalledOnce()
      expect(change.mock.calls[0][1]).toMatchObject({ preparedResources: 'applied', preparedResourceBatches: ['applied'] })
      expect(discard).toHaveBeenCalledExactlyOnceWith('blocked')
    } finally { editor.destroy(); element.remove() }
  })
  it.each(['current', 'stale', 'composing'])('prepares cross-owner resource paste for a %s target', async target => {
    const stale = target === 'stale'
    const element = document.createElement('div'); document.body.append(element)
    const change = vi.fn(); const diagnostic = vi.fn(); const discard = vi.fn(async () => {})
    let finish!: () => void
    const ready = new Promise<void>(resolve => { finish = resolve })
    const handle = {}
    const editor = createLayoutEditor(element, { document: { content, resources: emptyDocumentResources() }, revision: '1', change, diagnostic, undo() {}, redo() {}, clipboardResourcePort: () => ({ discard, prepareResources: async () => { await ready; return { resources: { assets: [{ assetId: 'target-image', source: { kind: 'project' } }], components: [] }, assetIds: { image: 'target-image' }, components: [], prepared: handle } } }) })
    const source = toEditorDocument({ blocks: [{ id: 'media', type: 'media', mediaKind: 'image', assetId: 'image', layout: 'content-width' }] })
    const payload = JSON.stringify({ editorId: 'other-owner', slice: new Slice(source.content, 0, 0).toJSON(), resources: { assets: [{ assetId: 'image', source: { kind: 'project' } }], components: [] } })
    editor.view.someProp('handlePaste', fn => fn(editor.view, { clipboardData: { getData: () => payload } } as unknown as ClipboardEvent, Slice.empty))
    expect(change).not.toHaveBeenCalled()
    if (stale) editor.view.dispatch(editor.view.state.tr.insertText('新', 1))
    if (target === 'composing') editor.view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    finish()
    if (target === 'composing') {
      await vi.waitFor(() => expect(editor.view.dom.querySelector('.document-media')).toBeTruthy())
      expect(change).not.toHaveBeenCalled()
      editor.view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    }
    await vi.waitFor(() => stale ? expect(discard).toHaveBeenCalledWith(handle) : expect(change).toHaveBeenCalledOnce())
    if (!stale) {
      expect(change.mock.calls[0][1].preparedResources).toBe(handle)
      expect(change.mock.calls[0][0].content.blocks.some((block: { assetId?: string }) => block.assetId === 'target-image')).toBe(true)
    } else expect(change).toHaveBeenCalledOnce()
    if (stale) expect(diagnostic).toHaveBeenCalledWith('粘贴目标已改变，素材未应用；请在需要的位置重新粘贴。')
    else expect(diagnostic).not.toHaveBeenCalled()
    editor.destroy(); element.remove()
  })
  it('round trips mixed body slots and maps Unicode plus math atoms', () => {
    const doc = toEditorDocument(content)
    expect(fromEditorDocument(doc)).toEqual(content)
    expect(editorPositionToPoint(doc, 6)).toMatchObject({ blockId: 'p1', offset: 4 })
    const editor = mount()
    expect(editor.view.dom.textContent).toContain('中文😀')
    expect(editor.view.dom.querySelector('[data-document-slot="column:column"]')?.textContent).toBe('表头')
    expect(editor.view.dom.querySelector('[data-formula-id="f1"]')).toBeTruthy()
    editor.cleanup()
  })
  it('preserves DOM during composition and publishes one completed edit', async () => {
    const editor = mount()
    const original = editor.view.dom.firstChild
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    editor.view.dispatch(editor.view.state.tr.insertText('输入', 1))
    expect(editor.change).not.toHaveBeenCalled()
    expect(editor.view.dom.firstChild).toBe(original)
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    await Promise.resolve()
    expect(editor.change).toHaveBeenCalledTimes(1)
    expect(editor.change.mock.calls[0][0].content.blocks[0].content.inlines[0].text).toBe('输入中文😀')
    expect(editor.diagnostic).not.toHaveBeenCalled()
    editor.cleanup()
  })
  it('splits with a fresh right identity, joins, and delegates undo to the owner', () => {
    const editor = mount()
    editor.view.dispatch(editor.view.state.tr.setSelection(TextSelection.create(editor.view.state.doc, 3)))
    splitBlock(editor.view.state, editor.view.dispatch)
    const split = fromEditorDocument(editor.view.state.doc)
    expect(split.blocks[0].id).toBe('p1')
    expect(split.blocks[1].id).not.toBe('p1')
    expect(new Set(split.blocks.map(b => b.id)).size).toBe(split.blocks.length)
    joinBackward(editor.view.state, editor.view.dispatch, editor.view)
    expect(fromEditorDocument(editor.view.state.doc)).toEqual(content)
    editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }))
    expect(editor.undo).toHaveBeenCalledOnce()
    expect(editor.diagnostic).not.toHaveBeenCalled()
    editor.cleanup()
  })
  it('uses a shared input group until selection moves', () => {
    const editor = mount()
    editor.view.dispatch(editor.view.state.tr.insertText('甲', 1))
    editor.view.dispatch(editor.view.state.tr.insertText('乙', 2))
    expect(editor.change.mock.calls[0][1].historyGroup).toBe(editor.change.mock.calls[1][1].historyGroup)
    editor.view.dispatch(editor.view.state.tr.setSelection(TextSelection.create(editor.view.state.doc, 6)))
    editor.view.dispatch(editor.view.state.tr.insertText('丙', 6))
    expect(editor.change.mock.calls[2][1].historyGroup).not.toBe(editor.change.mock.calls[1][1].historyGroup)
    editor.cleanup()
  })
  it('copies complete list/table/math identities and keeps source identities intact', () => {
    let id = 0
    const copy = fromEditorDocument(renewEditorIdentities(toEditorDocument(content), () => `copy-${++id}`, true))
    expect(copy.blocks.map(block => block.id)).not.toEqual(content.blocks.map(block => block.id))
    const list = copy.blocks[2]
    const table = copy.blocks[3]
    expect(list.type === 'list' && list.items[0].id).not.toBe('item')
    expect(table.type === 'table' && table.columns[0].id).not.toBe('column')
    expect(table.type === 'table' && table.rows[0].cells[table.columns[0].id].inlines[0]).toEqual({ type: 'text', text: '单元格' })
    expect(fromEditorDocument(toEditorDocument(content))).toEqual(content)
  })
  it('deletes a cross-paragraph range containing a math atom in one transaction', () => {
    const editor = mount()
    const secondStart = editor.view.state.doc.child(0).nodeSize + 1
    editor.view.dispatch(editor.view.state.tr.setSelection(TextSelection.create(editor.view.state.doc, 3, secondStart + 1)).deleteSelection())
    const document = fromEditorDocument(editor.view.state.doc)
    expect(document.blocks[0].id).toBe('p1')
    expect(document.blocks[0].type === 'paragraph' && document.blocks[0].content.inlines.map(atom => atom.type === 'text' ? atom.text : '$').join('')).toBe('中文二段')
    expect(editor.change).toHaveBeenCalledOnce()
    editor.cleanup()
  })
})


it('refreshes an outdated selection after a background edit without taking focus from the next draft', () => {
  const factory = vi.spyOn(editorSession, 'createLayoutEditor'), handle = createRef<SharedDocumentEditorHandle>()
  const props = { target: 'file' as const, initialMode: 'layout' as const, onChange: vi.fn(), onDraft() {}, onUndo() {}, onRedo() {} }
  const view = (active: boolean, text: string) => <><input aria-label="草稿" /><SharedDocumentEditor {...props}
    ref={handle} active={active} revision={text} document={{ content: { blocks: [{ id: 'body', type: 'paragraph',
      content: { inlines: [{ type: 'text', text }] } }] }, resources: emptyDocumentResources() }} /></>
  try {
    const ui = render(view(true, '先看鸟类。'))
    const editor = factory.mock.results.at(-1)!.value as ReturnType<typeof createLayoutEditor>
    act(() => editor.view.dispatch(editor.view.state.tr.setSelection(TextSelection.create(editor.view.state.doc, 5, 1))))
    const draft = ui.getByRole('textbox', { name: '草稿' })
    draft.focus()
    const selected = handle.current!.getContextualEditTarget()
    expect(selected?.revision).toBe('先看鸟类。')
    ui.rerender(view(false, '先看鸟类。'))
    ui.rerender(view(true, '先看鸟类。'))
    expect(handle.current!.getContextualEditTarget()).toEqual(selected)
    ui.rerender(view(false, '先看鸟类。'))
    ui.rerender(view(false, '记录水位。'))
    expect(editor.view.state.selection.empty).toBe(true)
    ui.rerender(view(true, '记录水位。'))
    expect(handle.current!.getContextualEditTarget()).toBeNull()
    expect(draft).toHaveFocus()
    expect(props.onChange).not.toHaveBeenCalled()
  } finally { cleanup(); factory.mockRestore() }
})

it.each([[2, 2], [1, 3]])('retains the current field owner through a late revision and lets the same PM selection %s:%s reclaim ownership', (from, to) => {
  const factory = vi.spyOn(editorSession, 'createLayoutEditor')
  const initial = { content: { blocks: [{ id: 'body', type: 'paragraph' as const,
    content: { inlines: [{ type: 'text' as const, text: '正文' }] } }] }, resources: emptyDocumentResources() }
  let owner = 'document'
  const onSelection = vi.fn(() => { owner = 'document' }), onContextualTargetChange = vi.fn(), onChange = vi.fn()
  const props = { document: initial, target: 'flow' as const, onSelection, onContextualTargetChange, onChange, onDraft() {}, onUndo() {}, onRedo() {} }
  const ui = render(<SharedDocumentEditor {...props} revision="1" />)
  const editor = factory.mock.results.at(-1)!.value as ReturnType<typeof editorSession.createLayoutEditor>
  try {
    act(() => editor.view.dispatch(editor.view.state.tr.setSelection(TextSelection.create(editor.view.state.doc, from, to))))
    owner = 'image-field'
    onSelection.mockClear()
    onContextualTargetChange.mockClear()
    // Flow passes this existing precise-field fact while a registered field owns selection.
    ui.rerender(<SharedDocumentEditor {...props} revision="2" contextualCardSuppressed />)
    expect(onSelection).not.toHaveBeenCalled()
    expect(onContextualTargetChange).not.toHaveBeenCalled()
    expect(owner).toBe('image-field')
    expect(factory).toHaveBeenCalledTimes(1)
    expect(editor.view.dom.textContent).toBe('正文')
    const state = editor.view.state
    fireEvent.pointerDown(editor.view.dom.querySelector('[data-flow-idle-rich-text]')!, { button: 0 })
    expect(onSelection).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'object', blockId: 'body', revision: '2' }))
    expect(onContextualTargetChange).toHaveBeenCalledTimes(1)
    expect(owner).toBe('document')
    expect(editor.view.state.doc.eq(state.doc)).toBe(true)
    expect(editor.readSelection()).toMatchObject({ kind: 'object', blockId: 'body' })
    expect(onChange).not.toHaveBeenCalled()
    onSelection.mockClear()
    ui.rerender(<SharedDocumentEditor {...props} revision="3" />)
    expect(onSelection).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'object', blockId: 'body', revision: '3' }))
    expect(owner).toBe('document')
    expect(factory).toHaveBeenCalledTimes(1)
    expect(onChange).not.toHaveBeenCalled()
  } finally { cleanup(); factory.mockRestore() }
})


it.each(['external', 'focused', 'content', 'explicit'] as const)('keeps an external owner only for blurred DOM selection reconstruction: %s', mode => {
  const factory = vi.spyOn(editorSession, 'createLayoutEditor'), handle = createRef<SharedDocumentEditorHandle>()
  const initial = { content: { blocks: [{ id: 'body', type: 'paragraph' as const,
    content: { inlines: [{ type: 'text' as const, text: '正文' }] } }] }, resources: emptyDocumentResources() }
  let owner = 'external'
  const onSelection = vi.fn(() => { owner = 'document' }), onContextualTargetChange = vi.fn(), onChange = vi.fn()
  const ui = render(<SharedDocumentEditor ref={handle} document={initial} target="flow" revision="1" contextualCardSuppressed
    onSelection={onSelection} onContextualTargetChange={onContextualTargetChange} onChange={onChange} onDraft={() => {}} onUndo={() => {}} onRedo={() => {}} />)
  const editor = factory.mock.results.at(-1)!.value as ReturnType<typeof createLayoutEditor>
  // This ownership check delegates viewport scrolling because JSDOM has no Range geometry.
  editor.view.setProps({ handleScrollToSelection: () => true })
  const button = document.createElement('button'); button.textContent = 'external field action'; document.body.append(button)
  try {
    act(() => editor.view.dispatch(editor.view.state.tr.setSelection(TextSelection.create(editor.view.state.doc, 2))))
    button.focus()
    expect(editor.view.hasFocus()).toBe(false)
    owner = 'external'; onSelection.mockClear(); onContextualTargetChange.mockClear(); onChange.mockClear()
    const before = editor.view.state.doc
    if (mode === 'explicit') {
      act(() => { expect(handle.current!.focusBlock('body')).toBe(true) })
      expect(editor.view.hasFocus()).toBe(true)
    } else {
      if (mode === 'focused') act(() => editor.view.dom.focus())
      const text = editor.view.dom.querySelector('p')!.firstChild!
      if (mode === 'content') text.textContent = '正文修改'
      const range = document.createRange(); range.setStart(text, 0); range.collapse(true)
      document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(range)
      // Invoke the real per-view DOM reader with unchanged content or the actual text mutation.
      const observer = (editor.view as unknown as { domObserver: { handleDOMChange(from: number, to: number, typeOver: boolean, added: globalThis.Node[]): void } }).domObserver
      act(() => observer.handleDOMChange(0, editor.view.state.doc.content.size, false, []))
    }
    expect(editor.view.state.selection.from).toBe(1)
    if (mode === 'external') {
      expect(editor.view.state.doc.eq(before)).toBe(true)
      expect(owner).toBe('external'); expect(onSelection).not.toHaveBeenCalled(); expect(onContextualTargetChange).not.toHaveBeenCalled(); expect(onChange).not.toHaveBeenCalled()
      // An actual ordinary pointer now reacquires the block as an object without input.
      fireEvent.pointerDown(editor.view.dom.querySelector('p')!, { button: 0 })
      expect(owner).toBe('document'); expect(onSelection).toHaveBeenCalledOnce(); expect(onContextualTargetChange).toHaveBeenCalledOnce()
    } else {
      expect(owner).toBe('document'); expect(onSelection).toHaveBeenCalledOnce(); expect(onContextualTargetChange).toHaveBeenCalledOnce()
      if (mode === 'content') { expect(onChange).toHaveBeenCalledOnce(); expect(editor.view.state.doc.textContent).toBe('正文修改') }
      else { expect(onChange).not.toHaveBeenCalled(); expect(editor.view.state.doc.eq(before)).toBe(true) }
    }
  } finally { ui.unmount(); button.remove(); factory.mockRestore() }
})
