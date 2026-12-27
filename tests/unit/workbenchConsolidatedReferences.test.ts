import { describe, expect, it, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { MarkdownDriver } from '../../src/core/drivers/MarkdownDriver'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import type { ExecutionDocumentReference } from '../../src/shared/workbench/executionDesktop'
import { captureSelection, SelectionContextController } from '../../src/renderer/workbench/SelectionContextController'
import { documentReferenceLocation, documentScopeOptions, mergeAutomaticReferences, singleHtmlTextReference, pinReferences, referenceIdentity, splitComposerReferences } from '../../src/renderer/workbench/composerReferences'

const reference = (surfaceId: string, instanceIds: string[] = []): ExecutionDocumentReference => ({ documentId: 'project', epoch: 'epoch', revision: 2,
  writable: [{ kind: 'document' }], selection: instanceIds.length ? instanceIds.map(instanceId => ({ kind: 'course-instance', surfaceId, instanceId })) : [{ kind: 'course-surface', surfaceId }] })
describe('current automatic context and independent pins', () => {
  it('keeps only the current click with its page without changing a fixed page grant', () => {
    const point = { surfaceId: 'A', stateId: null, revision: 2, epoch: 'epoch', x: 13, y: 44 }
    const [page, object] = splitComposerReferences([{ ...reference('A', ['P']), canvasPoint: point }])
    expect(page!.canvasPoint).toEqual(point)
    expect(object!.canvasPoint).toBeUndefined()
    const fixed = { ...page!, pinned: true, writable: [] }
    const [later] = mergeAutomaticReferences([fixed], splitComposerReferences([{ ...reference('A'), canvasPoint: { ...point, x: 90 } }]))
    expect(later).toEqual({ ...fixed, canvasPoint: { ...point, x: 90 } })
    expect(mergeAutomaticReferences([later!], splitComposerReferences([reference('A')]))[0]?.canvasPoint).toBeUndefined()
    const [previous, current] = mergeAutomaticReferences([later!], splitComposerReferences([reference('B')]))
    expect(previous).toEqual({ ...fixed, canvasPoint: undefined })
    expect(current?.canvasPoint).toBeUndefined()
    expect(fixed.canvasPoint).toEqual(point)
  })
  it('keeps the precise inline click and state through a page switch and later clicks on the same page', () => {
    const point = { surfaceId: 'A', stateId: 'guess', revision: 2, epoch: 'epoch', x: 113, y: 44, rendered: '原稿文字 · 邻文' }
    const [page] = splitComposerReferences([{ ...reference('A'), canvasPoint: point }])
    const pin = { ...page!, pinned: true }
    const away = mergeAutomaticReferences([pin], splitComposerReferences([reference('B')]))
    expect(away[0]?.canvasPoint).toEqual(point)
    const back = mergeAutomaticReferences(away, splitComposerReferences([{ ...reference('A'), canvasPoint: { ...point, x: 230 } }]))
    expect(back[0]?.canvasPoint).toEqual(point)
  })
  it('leads a canvas quote with its text or object name while preserving the captured address', () => {
    const path = 'web/b1d3a21d-6faa-47cd-ae22-2f5c6c398c32/lesson.html'
    const files = { [path]: Buffer.from('<h2>交朋友</h2>'), 'card.html': Buffer.from('<p>朋友</p>'),
      '.guoling/canvas.json': Buffer.from(JSON.stringify({ cameras: [], states: [], blocks: [
        { id: 'card', name: '问答卡', path: 'card.html', pageId: 'start', frame: { x: 10, y: 20, w: 180, h: 50, z: 1 } },
      ] })) }
    const snapshot: DocumentSnapshot = { documentId: 'project', epoch: 'epoch', revision: 2,
      model: createGlxModel({ title: '总结', files }), binding: { kind: 'untitled', suggestedName: '课件.glx' },
      dirty: false, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0 }
    const rendered = path + ' · 交朋友 · 第一步\nmain.js · UTF-16 [27,36)'
    const point = { surfaceId: 'start', stateId: null, revision: 2, epoch: 'epoch', x: 40, y: 30, rendered }
    const pin = { ...reference('start'), canvasPoint: point, pinned: true }
    const captured = structuredClone(pin)
    expect(documentReferenceLocation(pin, snapshot)).toBe('交朋友 · 第一步 · 总结 · ' + path)
    expect(pin).toEqual(captured)
    const card = { ...reference('start', ['card']), canvasPoint: { ...point, rendered: 'card.html' } }
    expect(documentReferenceLocation(card, snapshot)).toBe('问答卡 · 总结 · card.html')
    card.canvasPoint.rendered = '手选对象 · 第二组'
    expect(documentReferenceLocation(card, snapshot)).toBe('手选对象 · 第二组')
  })
  it('labels the original position of a pinned multiline text range after unsaved edits shift it', () => {
    const text = '青蓝🌊\r\n\r\n温度：  15℃'
    const source = '上午\r\n' + text + '\r\n下午\r\n' + text
    const from = source.lastIndexOf(text), to = source.length
    const pin: ExecutionDocumentReference = { ...reference('root'), pinned: true, selection: [{ kind: 'markdown-range', from, to }] }
    const snapshot: DocumentSnapshot = { documentId: pin.documentId, epoch: pin.epoch, revision: pin.revision,
      model: { kind: 'text', source, resources: { assets: {}, components: {} } },
      binding: { kind: 'untitled', suggestedName: '每日记录.txt' }, dirty: true, saving: false, recoverable: true, undoDepth: 1, redoDepth: 0 }
    expect(documentReferenceLocation(pin, snapshot)).toBe(`文字「${text}」`)
    const updated = { ...snapshot, revision: snapshot.revision + 1, model: { ...snapshot.model, source: '补记🐚。\r\n' + source } }
    expect(documentReferenceLocation(pin, updated)).toBe(`选中时的位置 ${from + 1}–${to}`)
    expect(documentReferenceLocation(pin)).toBe(`选中时的位置 ${from + 1}–${to}`)
  })
  it('uses the displayed text without exposing a generated DOM key in pinned HTML labels', () => {
    expect(documentReferenceLocation({ ...reference('root'), selection: [{
      kind: 'html-author-field', field: 'text', authorKey: 'dom-generated',
      record: { kind: 'text', overrides: {}, binding: { kind: 'dom', baseline: '桥梁', path: [{ tag: 'h1', index: 1 }] } },
    }] })).toBe('所选文字「桥梁」')
  })
  it('names separate program fields and keeps one copy of their document grant when pinned', () => {
    const selected = reference('root')
    selected.selection = ['夜读', '20:45'].map((initialValue, index) => ({
      kind: 'html-author-field', field: 'text', authorKey: 'field-' + index,
      record: { kind: 'text', overrides: {},
        binding: { kind: 'dom', baseline: initialValue, path: [{ tag: 'button', index: 1, attributes: { value: 'late' } }] } },
    }))
    const automatic = splitComposerReferences([selected])
    const pinned = pinReferences(automatic, automatic.slice(1))
    expect(pinned.map(item => item.displayLabel)).toEqual(['所选文字「夜读」', '所选文字「20:45」'])
    expect(pinned.every(item => item.writable[0]?.kind === 'document')).toBe(true)
    expect(mergeAutomaticReferences(pinned, automatic)).toEqual(pinned)
    expect(pinReferences(pinned, [automatic[0]!])).toHaveLength(3)
    expect(singleHtmlTextReference([{ ...automatic[1]!, writable: [selected.selection![1]!] }])).toBeUndefined()
  })
  it('keeps GLX page and block pins independent without converting a focus into a write grant', () => {
    const focus = { ...reference('A'), selection: undefined, glxSelection: { pageId: 'A', blockIds: ['a', 'b'] }, writable: [] }
    const [page, a, b] = splitComposerReferences([focus])
    expect(page!.glxSelection).toEqual({ pageId: 'A', blockIds: [] })
    expect(a!.glxSelection).toEqual({ pageId: 'A', blockIds: ['a'] })
    expect(referenceIdentity(a!)).not.toBe(referenceIdentity(b!))
    expect(mergeAutomaticReferences([{ ...a!, pinned: true }], splitComposerReferences([{ ...focus,
      writable: [{ kind: 'document' }] }]))).toEqual([{ ...a!, pinned: true }])
    const options = documentScopeOptions(a!, focus, true)
    expect(options.map(option => option.target?.glxSelection)).toEqual([undefined, page!.glxSelection, focus.glxSelection])
    expect(options.every(option => option.target?.writable.length === 0)).toBe(true)
    const next = { ...focus, writable: [{ kind: 'document' as const }], glxSelection: { pageId: 'B', blockIds: ['next'] } }
    const fixed = { ...a!, pinned: true }
    expect(documentScopeOptions(fixed, next, true).every(option => option.target?.writable.length === 0)).toBe(true)
    expect(pinReferences([fixed], splitComposerReferences([next])).every(item => !item.writable.length)).toBe(true)
    const whole = documentScopeOptions(fixed, next, true)[0]!.target!
    expect(mergeAutomaticReferences([{ ...whole, pinned: true }], splitComposerReferences([next]))).toEqual([{ ...whole, pinned: true }])
  })
  it('pins one GLX block once across a canvas click and a source-editor request', () => {
    const automatic = splitComposerReferences([{ ...reference('A'), selection: undefined,
      glxSelection: { pageId: 'A', blockIds: ['a'] } }])
    const explicit = splitComposerReferences([{ ...reference('A'),
      selection: [{ kind: 'course-instance', instanceId: 'a', surfaceId: 'A' }] }])[1]!
    const refs = mergeAutomaticReferences(pinReferences(automatic, [explicit]), automatic)
    expect(refs.filter(ref => ref.selection?.[0]?.kind === 'course-instance')).toEqual([{ ...explicit, pinned: true }])
    const state = splitComposerReferences([{ ...reference('A'),
      selection: [{ kind: 'course-instance', surfaceId: 'A', instanceId: 'a', stateId: 'focus' }] }])[1]!
    expect(referenceIdentity(state)).not.toBe(referenceIdentity(explicit))
  })
  it('keeps a source range narrow on tab focus and still accepts an explicit whole-file pin', () => {
    const selected = { kind: 'markdown-range' as const, from: 13, to: 18 }
    const source: ExecutionDocumentReference = { documentId: 'data.ts', epoch: 'e', revision: 3, selection: [selected], writable: [selected] }
    const automatic = splitComposerReferences([{ ...source, selection: [{ ...selected, from: 9 }], writable: [{ kind: 'document' }] }])
    const range = splitComposerReferences([source])[1]!
    const pinned = pinReferences(automatic, [range])
    expect(pinned).toEqual([{ ...range, pinned: true }])
    const other = splitComposerReferences([reference('A')])
    expect(mergeAutomaticReferences(pinned, [...automatic, ...other])).toEqual([...pinned, ...other])
    expect(pinReferences(pinned, [automatic[0]!])).toEqual([...pinned, { ...automatic[0]!, pinned: true }])
  })
  it('keeps A1/A2 and B fixed while the automatic page follows C, without losing the submitted snapshot', () => {
    let draft = splitComposerReferences([reference('A', ['A1', 'A2'])])
    draft = pinReferences(draft, draft.filter(item => item.displayLabel === '所选内容块'))
    draft = pinReferences(draft, splitComposerReferences([reference('B')]))
    const submitted = structuredClone(draft)
    draft = mergeAutomaticReferences(draft, splitComposerReferences([reference('C')]))
    expect(draft.map(item => item.selection![0])).toEqual([{ kind: 'course-instance', surfaceId: 'A', instanceId: 'A1' }, { kind: 'course-instance', surfaceId: 'A', instanceId: 'A2' }, { kind: 'course-surface', surfaceId: 'B' }, { kind: 'course-surface', surfaceId: 'C' }])
    expect(submitted.at(-1)?.selection).toEqual([{ kind: 'course-surface', surfaceId: 'B' }])
    const removed = draft[1]!
    draft = draft.filter(item => referenceIdentity(item) !== referenceIdentity(removed))
    expect(draft.map(referenceIdentity)).not.toContain(referenceIdentity(removed))
    expect(draft.filter(item => item.pinned)).toHaveLength(2)
  })
  it('does not recreate a removed automatic item from unchanged focus and deduplicates refreshed logical pins', () => {
    const automatic = splitComposerReferences([reference('A', ['A1'])]), removed = new Set([referenceIdentity(automatic[1]!)])
    expect(mergeAutomaticReferences([], automatic, removed)).toHaveLength(1)
    const pinned = { ...automatic[1]!, referenceId: 'stable-pin-id', revision: 9, pinned: true }
    expect(mergeAutomaticReferences([pinned], automatic).filter(item => item.displayLabel === '所选内容块')).toHaveLength(1)
  })
})
it('removing the current range clears its real selection and invalidates an earlier focus read, while another pin is harmless', async () => {
  const snapshot: DocumentSnapshot = { documentId: 'md', epoch: 'epoch', revision: 0, model: new MarkdownDriver().load(new TextEncoder().encode('一二三四五六')),
    binding: { kind: 'untitled', suggestedName: '未保存.md' }, dirty: true, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0 }
  let resolve!: (snapshot: DocumentSnapshot) => void
  const controller = new SelectionContextController(() => new Promise(done => { resolve = done }))
  const selected = captureSelection(snapshot, [{ kind: 'markdown-range', from: 0, to: 2 }], '当前文字'), clear = vi.fn()
  controller.registerSelectionClearer('md', clear); controller.setManual('md', selected)
  const oldFocus = controller.observe('md', 0, () => selected)
  controller.removeSelection('md', [{ kind: 'markdown-range', from: 3, to: 5 }])
  expect(clear).not.toHaveBeenCalled()
  controller.removeSelection('md', selected.targets)
  resolve(snapshot); await oldFocus
  expect(clear).toHaveBeenCalledOnce(); expect(controller.getManual('md')).toBeNull()
  controller.setManual('md', selected)
  expect(controller.getManual('md')).toEqual(selected)
})

it('current-work confirmation waits for the input owner ACK and returns the actual unsaved revision, rejecting a reopened epoch', async () => {
  const before: DocumentSnapshot = { documentId: 'confirm', epoch: 'epoch', revision: 0, model: new MarkdownDriver().load(new TextEncoder().encode('旧稿')),
    binding: { kind: 'untitled', suggestedName: '未保存.md' }, dirty: true, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0 }
  const controller = new SelectionContextController(async () => before)
  let ack!: (snapshot: DocumentSnapshot) => void
  controller.register('confirm', () => new Promise(resolve => { ack = resolve }))
  const question = { prompt: '当前稿可以吗？', questions: [{ id: 'q', header: '确认', question: '当前稿可以吗？', options: [{ label: '可以', description: '继续' }] }], currentDraft: [{ documentId: 'confirm', epoch: 'epoch', revision: 0, target: { kind: 'markdown-range', from: 0, to: 2 } }] } as unknown as Parameters<typeof controller.prepareQuestion>[0]
  const settled = vi.fn(), preparing = controller.prepareQuestion(question).then(settled)
  await Promise.resolve(); expect(settled).not.toHaveBeenCalled()
  ack({ ...before, revision: 3, model: new MarkdownDriver().load(new TextEncoder().encode('新')) }); await preparing
  expect(settled).toHaveBeenCalledWith([{ documentId: 'confirm', epoch: 'epoch', revision: 3 }])
  controller.register('confirm', async () => ({ ...before, epoch: 'reopened', revision: 7 }))
  await expect(controller.prepareQuestion(question)).rejects.toThrow('重新核对当前稿')
})
