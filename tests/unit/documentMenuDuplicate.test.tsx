// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { SharedDocumentEditor } from '../../src/renderer/document/SharedDocumentEditor'
import { fileClipboardResourcePort, readFileClipboardContext, selectedFileClipboardContext } from '../../src/renderer/documentFiles/fileDocumentClipboard'
import type { FilePreparedDocumentResources } from '../../src/renderer/document/fileDocumentResources'
import { parseDocumentMarkdown, serializeDocumentMarkdown, type MarkdownDocument } from '../../src/shared/document/markdown'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { MarkdownDriver } from '../../src/core/drivers/MarkdownDriver'

it('duplicates a chapter from the real menu with separate attachment references in one undoable edit', async () => {
  const document: MarkdownDocument = {
    content: { blocks: [{ id: 'chapter', type: 'section', title: { inlines: [{ type: 'text', text: '章节' }] },
      collapsedByDefault: false, blocks: [{ id: 'image', type: 'media', assetId: 'diagram', mediaKind: 'image', layout: 'content-width' }] }] },
    resources: { assets: [{ assetId: 'diagram', source: { kind: 'relative', path: 'resources/diagram.svg' } }], components: [] },
  }
  const source = serializeDocumentMarkdown(document, 'file')
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>'
  const bytes = Uint8Array.from(new TextEncoder().encode(svg))
  const context = await readFileClipboardContext(document.resources, async name => {
    expect(name).toBe('resources/diagram.svg')
    return { bytes, mime: 'image/svg+xml', filename: 'diagram.svg' }
  }, { blocks: document.content.blocks })
  const driver = new MarkdownDriver()
  const session = await DocumentSession.create({ documentId: 'doc', epoch: 'epoch',
    model: { kind: 'markdown', source, resources: { assets: { 'resources/diagram.svg': bytes }, components: {} } },
    binding: { kind: 'untitled', suggestedName: 'copy.md' } }, driver,
    { async append() {}, async save() { throw new Error('No disk save in this fixture') } })
  const geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 600, 400))
  const commit = vi.fn(async (next: MarkdownDocument, operation: { preparedResources?: unknown }) => {
    const additions = (operation.preparedResources as FilePreparedDocumentResources).attachments
    const assets = { ...session.read().model.resources.assets }
    for (const { relativePath, bytes } of additions) assets[relativePath] = bytes
    const result = await session.execute({ documentId: 'doc', epoch: 'epoch', operationId: 'menu-duplicate', baseRevision: 0, actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source: serializeDocumentMarkdown(next, 'file'),
        resources: { assets, components: {} } } } })
    return result.status === 'applied'
  })
  try {
    const ui = render(<SharedDocumentEditor document={document} revision={source} target="file"
      clipboardContext={(resources: MarkdownDocument['resources']) => selectedFileClipboardContext(context, resources)} clipboardResourcePort={fileClipboardResourcePort}
      renderObject={(_block, host) => { host.textContent = '插图' }} onChange={commit} onDraft={() => {}} onUndo={() => {}} onRedo={() => {}} />)
    fireEvent.contextMenu(ui.container.querySelector('[data-flow-block-id="chapter"]')!, { clientX: 100, clientY: 100 })
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: '复制段落' })) })
    await vi.waitFor(() => expect(session.read().undoDepth).toBe(1))
    expect(commit).toHaveBeenCalledOnce()
    const { model } = session.read()
    const reopened = parseDocumentMarkdown(model.source, { target: 'file', createId: () => crypto.randomUUID() })
    if (reopened.status !== 'valid') throw new Error('Copied Markdown cannot reopen')
    const { content, resources } = reopened.document
    expect(content.blocks).toHaveLength(2)
    const [a, b] = content.blocks
    if (a.type !== 'section' || b.type !== 'section') throw new Error('Expected two chapters')
    expect(a.id).not.toBe(b.id)
    expect(a.blocks[0].id).not.toBe(b.blocks[0].id)
    expect(b.title).toEqual(a.title)
    expect(resources.assets).toHaveLength(2)
    const copy = resources.assets.find(ref => ref.assetId !== 'diagram')
    if (copy?.source.kind !== 'relative') throw new Error('Copied resource missing')
    expect(copy.source.path).not.toBe('resources/diagram.svg')
    expect(b.blocks[0]).toMatchObject({ assetId: copy.assetId })
    expect(new TextDecoder().decode(model.resources.assets[copy.source.path])).toBe(svg)
    await session.execute({ documentId: 'doc', epoch: 'epoch', operationId: 'undo', baseRevision: 1, actor: 'human', mutation: { type: 'undo' } })
    expect(session.read().model.source).toBe(source)
    expect(Object.keys(session.read().model.resources.assets)).toEqual(['resources/diagram.svg'])
  } finally { cleanup(); geometry.mockRestore() }
})
