import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { randomUUID } from 'node:crypto'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { createRef, useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { AttachmentComposer, type AddMediaClip, type AttachmentActions } from '../../src/renderer/workbench/attachments/AttachmentComposer'
import { StudioClip } from '../../src/renderer/workbench/studio/StudioClip'
import * as studioStorage from '../../src/renderer/workbench/studio/storyboardStorage'
import { attachmentDraftChange } from '../../src/renderer/workbench/attachments/attachmentDraftChange'
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import { WorkspaceFiles } from '../../src/main/workbench/WorkspaceFiles'
import { WorkspaceFilesDesktopService } from '../../src/main/workbench/workspaceFilesDesktopService'
import { extractAttachmentMaterial } from '../../src/renderer/workbench/attachments/materialExtractionWorker'
import { MATERIAL_TEXT, r19LessonMaterials } from '../fixtures/r19LessonMaterials'
import type { AttachmentsDesktopAPI } from '../../src/shared/workbench/attachmentsDesktop'
import type { AttachmentExtractor, InputAttachmentReference } from '../../src/shared/workbench/attachments'

vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: '/pdf.worker.min.mjs' }))

const roots: string[] = [], disposers: (() => void)[] = []
beforeEach(() => { vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:fixture'), revokeObjectURL: vi.fn() })) })
afterEach(async () => { cleanup(); disposers.splice(0).forEach(dispose => dispose()); vi.unstubAllGlobals(); vi.restoreAllMocks(); for (const root of roots.splice(0)) { if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('Unexpected fixture root'); await fs.rm(root, { force: true, recursive: true }) } })
async function fixture(extractor?: AttachmentExtractor) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-composer-')); roots.push(root)
  const grants = new Map<string, string>()
  const store = new AttachmentService({ directory: path.join(root, 'managed'), extractor, resolveAuthorizedPath: async id => { const filename = grants.get(id); if (!filename) throw new Error('not authorized'); return { path: filename, kind: 'workspace' } } })
  const files = new WorkspaceFilesDesktopService(new WorkspaceFiles()); disposers.push(() => files.dispose()); await files.authorizeRoot(root)
  const api: AttachmentsDesktopAPI = {
    select: async () => [], clipboardFiles: vi.fn(async () => []),
    workspaceFiles: async input => Promise.all(input.entryIds.map(async entryId => { const entry = await files.operate({ type: 'resolve', workspaceId: input.workspaceId, entryId }); const authorizationId = randomUUID(); grants.set(authorizationId, entry.resolvedPath); return { authorizationId, name: path.basename(entry.resolvedPath) } })),
    release: async ids => { ids.forEach(id => grants.delete(id)) }, receiveGranted: input => store.receivePath(input),
    receive: input => store.receiveBytes({ name: input.name, bytes: input.bytes, source: { kind: input.source }, declaredMediaType: input.mediaType }),
    snapshot: id => store.readSnapshot(id), extract: input => store.extract(input.attachmentId, { pages: input.pages, images: input.images }),
    readRepresentation: (id, representation) => store.readRepresentation(id, representation), cancel: vi.fn(async () => {}),
  }
  return { root, api, files, store }
}
function Harness({ api, directory, changed }: { api: AttachmentsDesktopAPI; directory?: string; changed(value: InputAttachmentReference[]): void }) {
  const [value, setValue] = useState<InputAttachmentReference[]>([]), [busy, setBusy] = useState(false)
  return <><textarea aria-label="正文" /><AttachmentComposer api={api} workspaceDirectory={directory} value={value} onChange={next => { setValue(next); changed(next) }} onBusyChange={setBusy}><textarea aria-label="聊天" data-attachment-paste-target /></AttachmentComposer><button disabled={busy || !value.length}>发送附件</button></>
}
it('keeps screenshot bytes path-free, deduplicates mixed HTML paste, and leaves ordinary text/body paste native', async () => {
  const f = await fixture(); let refs: InputAttachmentReference[] = []
  render(<Harness api={f.api} changed={value => { refs = value }} />)
  const png = await sharp({ create: { width: 1, height: 1, channels: 4, background: '#ff9900' } }).png().toBuffer()
  const image = new File([png], '截图.png', { type: 'image/png' })
  fireEvent.paste(screen.getByLabelText('聊天'), { clipboardData: { files: [image], items: [{ kind: 'file', getAsFile: () => image }], getData: () => '<img src="duplicate">' } })
  await waitFor(() => expect(refs).toHaveLength(1))
  const snapshot = await f.store.readSnapshot(refs[0].attachmentId)
  expect(snapshot.source).toEqual({ kind: 'paste', readOnly: true }); expect(snapshot.representations[0]).toMatchObject({ kind: 'image', width: 1, height: 1 })
  expect(Buffer.from((await f.store.readRepresentation(snapshot.id, refs[0].representationId)).bytes)).toEqual(png)
  await waitFor(() => expect(screen.getByRole('button', { name: '发送附件' })).not.toBeDisabled())
  expect(fireEvent.paste(screen.getByLabelText('聊天'), { clipboardData: { files: [], items: [], getData: () => '普通文本' } })).toBe(true)
  expect(fireEvent.paste(screen.getByLabelText('正文'), { clipboardData: { files: [image], items: [], getData: () => '' } })).toBe(true)
  expect(f.api.clipboardFiles).not.toHaveBeenCalled(); expect(refs).toHaveLength(1)
})
it('clears only recovered HTML paste warnings after successful replacement images', async () => {
  const { api } = await fixture()
  const receive = api.receive
  api.receive = async input => {
    if (input.name === 'unreadable.png') throw new Error('这张图片没有读取成功')
    return receive(input)
  }
  render(<Harness api={api} changed={() => {}} />)
  const input = screen.getByLabelText('聊天')
  const png = await sharp({ create: { width: 1, height: 1, channels: 4, background: '#11aa66' } }).png().toBuffer()
  const image = (name: string) => new File([png], name, { type: 'image/png' })
  const broken = '<img src="data:image/png;base64,???">'
  fireEvent.paste(input, { clipboardData: { files: [], items: [], getData: (type: string) => type === 'text/html'
    ? broken + broken + '<img src="data:image/png;base64,' + png.toString('base64') + '">' : '' } })
  await screen.findByLabelText('移除附件 粘贴图片1.png')
  fireEvent.drop(input, { dataTransfer: { files: [new File(['笔记'], '笔记.txt'), image('unreadable.png')], getData: () => '' } })
  await screen.findByLabelText('移除附件 笔记.txt')
  await screen.findByText('这张图片没有读取成功')
  expect(screen.getByText(/2 张图片数据无效/)).toBeVisible()
  fireEvent.paste(input, { clipboardData: { files: [image('更正1.png')], getData: () => '' } })
  await screen.findByLabelText('移除附件 更正1.png')
  expect(screen.getByText(/1 张图片数据无效/)).toBeVisible()
  fireEvent.drop(input, { dataTransfer: { files: [image('更正2.png')], getData: () => '' } })
  await screen.findByLabelText('移除附件 更正2.png')
  expect(screen.queryByText(/图片数据无效/)).toBeNull()
  expect(screen.getByText('这张图片没有读取成功')).toBeVisible()
})

it('starts each text preview at the top when switching between same-name snapshots', async () => {
  const { api, store } = await fixture()
  const refs = await Promise.all(['甲组', '乙组'].map(async group => {
    const snapshot = await store.receiveBytes({ name: '记录.txt', bytes: strToU8(group + '\n' + '观察记录\n'.repeat(100)), source: { kind: 'paste' } })
    return { attachmentId: snapshot.id, representationId: 'original-text', role: 'reference' as const }
  }))
  render(<AttachmentComposer api={api} value={refs} onChange={() => {}} />)
  await waitFor(() => expect(screen.getAllByText('记录.txt')).toHaveLength(2))
  const triggers = screen.getAllByText('记录.txt').map(label => label.closest('summary')!)
  for (const [index, group] of ['甲组', '乙组'].entries()) {
    fireEvent.click(triggers[index])
    fireEvent.click(within(triggers[index].closest('details')!).getByRole('button', { name: '预览材料内容' }))
    const text = await screen.findByText(new RegExp('^' + group), { selector: 'pre' })
    if (index === 0) text.scrollTop = 450
    else expect(text.scrollTop).toBe(0)
  }
})

it('closes only the removed snapshot preview when attachments share a name', async () => {
  const { api } = await fixture()
  render(<Harness api={api} changed={() => {}} />)
  const input = screen.getByLabelText('聊天')
  const drop = (text: string) => fireEvent.drop(input, { dataTransfer: { files: [new File([text], '同名.txt')], getData: () => '' } })
  const remove = () => screen.getAllByRole('button', { name: '移除附件 同名.txt' })
  drop('甲稿')
  await screen.findByLabelText('移除附件 同名.txt')
  drop('乙稿')
  await waitFor(() => expect(remove()).toHaveLength(2))
  fireEvent.click(remove()[0].closest('summary')!)
  fireEvent.click(screen.getAllByRole('button', { name: '预览材料内容' })[0])
  await screen.findByText('甲稿')
  fireEvent.click(remove()[1])
  expect(screen.getByText('甲稿')).toBeVisible()
  fireEvent.click(remove()[0])
  expect(screen.queryByRole('dialog', { name: '附件预览：同名.txt' })).toBeNull()
})

it('commits the summary before its UTF-8 page and leaves no standalone retry on failure or cancellation', async () => {
  const { api, store } = await fixture()
  const source = '<!doctype html>\r\n<p>试算图表</p>\n'
  const changed = vi.fn<(value: InputAttachmentReference[]) => void>()
  const ready = vi.fn()
  let add!: AttachmentActions['addHtmlResource']
  render(<AttachmentComposer api={api} value={[]} onChange={changed}>
    {actions => { add = actions.addHtmlResource; return null }}
  </AttachmentComposer>)
  await act(async () => {
    await add('试算.html', source, ready)
    expect(ready).toHaveBeenCalledWith('试算.html')
    expect(ready).toHaveBeenCalledBefore(changed)
    expect(changed).toHaveBeenCalledOnce()
  })
  const [reference] = changed.mock.calls[0][0]
  expect(reference).toMatchObject({ role: 'reference', delivery: 'source' })
  const snapshot = await store.readSnapshot(reference.attachmentId)
  expect(snapshot.name).toBe('试算.html')
  const saved = await store.readRepresentation(reference.attachmentId, reference.representationId)
  expect(new TextDecoder().decode(saved.bytes)).toEqual(source)

  const receive = vi.spyOn(api, 'receive').mockRejectedValueOnce(new Error('保存失败'))
  await act(async () => { await expect(add('失败.html', source, ready)).rejects.toThrow('保存失败') })
  expect(screen.queryByLabelText('附件准备：失败.html')).toBeNull()
  let release!: () => void
  receive.mockImplementationOnce(async () => {
    await new Promise<void>(resolve => { release = resolve })
    return snapshot
  })
  let pending!: Promise<void>
  act(() => { pending = add('取消.html', source, ready) })
  fireEvent.click(within(screen.getByLabelText('附件准备：取消.html')).getByRole('button', { name: '取消处理' }))
  await expect(pending).rejects.toThrow('取消')
  await act(async () => { release() })
  expect(api.cancel).toHaveBeenCalledOnce()
  expect(ready).toHaveBeenCalledOnce()
  expect(changed).toHaveBeenCalledOnce()
  expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
})

it('discards a late HTML attachment when the trial has closed or another conversation owns the input', async () => {
  const { api } = await fixture()
  const receive = api.receive
  let release!: () => void
  api.receive = async input => {
    await new Promise<void>(resolve => { release = resolve })
    return receive(input)
  }
  let add!: AttachmentActions['addHtmlResource']
  const drafts = [{ text: '原会话', refs: [] as InputAttachmentReference[] }, { text: '新会话', refs: [] as InputAttachmentReference[] }]
  let active = 0
  const view = () => <AttachmentComposer api={api} value={drafts[active].refs} disabled={active !== 0}
    onChange={refs => { drafts[active].refs = refs }}>
    {actions => { add = actions.addHtmlResource; return null }}
  </AttachmentComposer>
  const mounted = render(view())
  let pending!: Promise<void>
  act(() => {
    pending = add('试算-C3.html', '<p>原试算</p>', name => {
      if (active !== 0) throw new Error('试算已关闭')
      drafts[active].text += name
    })
  })
  active = 1
  mounted.rerender(view())
  await act(async () => {
    release()
    await expect(pending).rejects.toThrow('试算已关闭')
  })
  active = 0
  mounted.rerender(view())
  expect(drafts).toEqual([{ text: '原会话', refs: [] }, { text: '新会话', refs: [] }])
  expect(screen.queryByLabelText('附件准备：试算-C3.html')).toBeNull()
})

it('uses the same distinct names for repeated trial summaries and pages in the draft and intake queue', async () => {
  const { api, store } = await fixture()
  let add!: AttachmentActions['addHtmlResource']
  const summaries: string[] = []
  let refs: InputAttachmentReference[] = []
  function TrialDraft() {
    const [value, setValue] = useState<InputAttachmentReference[]>([])
    return <AttachmentComposer api={api} value={value} onChange={next => { refs = next; setValue(next) }}>
      {actions => { add = actions.addHtmlResource; return null }}
    </AttachmentComposer>
  }
  render(<TrialDraft />)
  const trial = (text: string) => add('试算-C3.html', '<p>' + text + '</p>', name => { summaries.push(text + ' ' + name) })
  await act(async () => { await trial('甲') })
  await act(async () => { await Promise.all([trial('乙'), trial('丙')]) })
  expect(summaries).toEqual(expect.arrayContaining(['甲 试算-C3.html', '乙 试算-C3-2.html', '丙 试算-C3-3.html']))
  const pages = await Promise.all(refs.map(async ref => {
    const snapshot = await store.readSnapshot(ref.attachmentId)
    const saved = await store.readRepresentation(ref.attachmentId, ref.representationId)
    return new TextDecoder().decode(saved.bytes).slice(3, -4) + ' ' + snapshot.name
  }))
  expect(pages).toEqual(summaries)
})

it.each([
  ['same file', false, false, 1],
  ['same name in another folder', true, false, 2],
  ['new content at the same path', false, true, 2],
] as const)('retries only a missing local attachment after a corrected selection (%s)', async (_, anotherFolder, changed, count) => {
  const { api, store, root } = await fixture()
  const file = path.join(root, '数量.csv'), other = path.join(root, '另一组', '数量.csv')
  await fs.mkdir(path.dirname(other))
  await fs.writeFile(file, new Uint8Array([0, 1, 2]))
  let selected = file
  const grants = new Map<string, string>()
  api.select = async () => {
    const authorizationId = randomUUID()
    grants.set(authorizationId, selected)
    return [{ name: '数量.csv', authorizationId }]
  }
  api.receiveGranted = ({ authorizationId }) => store.receiveAuthorizedFile({ path: grants.get(authorizationId)!, authorizationId })
  api.release = async ids => { ids.forEach(id => grants.delete(id)) }
  let references: InputAttachmentReference[] = []
  render(<Harness api={api} changed={next => { references = next }} />)
  const choose = () => fireEvent.click(screen.getByRole('button', { name: '添加附件' }))
  choose()
  const retry = await screen.findByRole('button', { name: '重试' })
  const job = screen.getByLabelText('附件准备：数量.csv')
  expect(job).toHaveTextContent('修正原文件后点“重试”')
  fireEvent.click(within(job).getByRole('button', { name: '关闭提示' }))
  expect(within(job).queryByRole('alert')).toBeNull()
  await fs.writeFile(file, '白鹭,3')
  if (anotherFolder) { await fs.writeFile(other, '白鹭,3'); selected = other }
  choose()
  await waitFor(() => expect(references).toHaveLength(1))
  const first = references[0]!.attachmentId
  expect(job).toHaveTextContent('此前添加失败')
  if (changed) await fs.writeFile(file, '白鹭,5')
  fireEvent.click(retry)
  await waitFor(() => expect(screen.queryByRole('button', { name: '重试' })).toBeNull())
  await waitFor(() => expect(grants.size).toBe(0))
  expect(references).toHaveLength(count)
  expect(references[0]!.attachmentId).toBe(first)
})

it('preserves successful same-name snapshots across a retry and cancelled late result, and references real workspace files through the same intake', async () => {
  const f = await fixture(); let refs: InputAttachmentReference[] = [], failed = false, release!: () => void
  const original = f.api.receive
  f.api.receive = async input => {
    if (input.name === 'retry.txt' && !failed) { failed = true; throw new Error('暂时读取失败') }
    if (input.name === 'slow.txt') await new Promise<void>(resolve => { release = resolve })
    return original(input)
  }
  const prior = window.desktopAPI; Object.defineProperty(window, 'desktopAPI', { value: { ...prior, workspaceFiles: f.files.operate }, configurable: true }); disposers.push(() => Object.defineProperty(window, 'desktopAPI', { value: prior, configurable: true }))
  await fs.writeFile(path.join(f.root, 'reference.md'), 'frozen reference')
  render(<Harness api={f.api} directory={f.root} changed={value => { refs = value }} />)
  fireEvent.drop(screen.getByLabelText('聊天'), { dataTransfer: { files: [new File(['A'], 'same.txt'), new File(['B'], 'same.txt'), new File(['retry'], 'retry.txt'), new File(['late'], 'slow.txt')], getData: () => '' } })
  await waitFor(() => expect(refs).toHaveLength(2))
  const first = await f.store.readSnapshot(refs[0].attachmentId), second = await f.store.readSnapshot(refs[1].attachmentId)
  expect(first.name).toBe(second.name); expect(first.digest).not.toBe(second.digest)
  expect(screen.getByRole('button', { name: '发送附件' })).toBeDisabled()
  const failure = await screen.findByLabelText('附件准备：retry.txt')
  await waitFor(() => expect(within(failure).getByRole('button', { name: '重试' })).not.toBeDisabled())
  fireEvent.click(within(failure).getByRole('button', { name: '重试' })); await waitFor(() => expect(refs).toHaveLength(3))
  const slow = screen.getByLabelText('附件准备：slow.txt'); fireEvent.click(within(slow).getByRole('button', { name: '取消处理' }))
  await act(async () => { release() })
  expect(refs).toHaveLength(3); expect(f.api.cancel).toHaveBeenCalled()
  fireEvent.click(within(screen.getByLabelText('附件准备：slow.txt')).getByRole('button', { name: '移除失败项' }))
  fireEvent.click(screen.getByRole('button', { name: '@ 引用空间文件' }))
  const reference = await screen.findByRole('button', { name: '引用：reference.md' }); await waitFor(() => expect(reference).not.toBeDisabled()); fireEvent.click(reference)
  await waitFor(() => expect(refs).toHaveLength(4))
  const snapshot = await f.store.readSnapshot(refs[3].attachmentId); expect(snapshot.source.kind).toBe('workspace')
  expect(refs[3]).toMatchObject({ role: 'reference', representationId: 'original-text' })
  expect(refs[3]?.delivery).toBeUndefined()
  const control = screen.getAllByLabelText('本轮直接发送所选内容')[3] as HTMLInputElement
  expect(control.checked).toBe(true)
  fireEvent.click(control)
  expect(refs[3]?.delivery).toBe('source')
  await fs.writeFile(path.join(f.root, 'reference.md'), 'changed original')
  expect(new TextDecoder().decode((await f.store.readRepresentation(snapshot.id, refs[3].representationId)).bytes)).toBe('frozen reference')
  const root = await f.files.operate({ type: 'root', directory: f.root }), listing = await f.files.operate({ type: 'list', workspaceId: root.workspaceId, directoryEntryId: root.rootEntryId })
  const entry = listing.entries.find(item => item.status === 'accessible' && item.name === 'reference.md')! as { entryId: string }
  fireEvent.drop(screen.getByLabelText('聊天'), { dataTransfer: { files: [], getData: () => JSON.stringify({ workspaceId: root.workspaceId, ids: [entry.entryId] }) } })
  await waitFor(() => expect(refs).toHaveLength(5))
  expect((await f.store.readSnapshot(refs[4].attachmentId)).digest).not.toBe(snapshot.digest)
})

it('distinguishes same-name workspace references and the target before opening or removing them', async () => {
  const { root, store, api } = await fixture()
  const refs = await Promise.all(['', '甲/原稿', '乙/原稿'].map(async (directory, index) => {
    const file = path.join(root, directory, '同名.txt')
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, '材料' + index)
    const snapshot = await store.receiveAuthorizedFile({ path: file, kind: 'workspace', authorizationId: randomUUID() })
    const role = index === 2 ? 'target' as const : 'reference' as const
    return { attachmentId: snapshot.id, representationId: 'original-text', role }
  }))
  const change = vi.fn()
  render(<AttachmentComposer api={api} workspaceDirectory={root} value={refs} onChange={change} />)
  await waitFor(() => expect(screen.getAllByText('同名.txt')).toHaveLength(3))
  const summary = (folder: string) => screen.getByText(folder).closest('summary')!
  expect(summary('工作空间根目录')).toBeVisible()
  expect(summary('乙 / 原稿')).toHaveTextContent('待处理附件')
  expect(summary('甲 / 原稿')).not.toHaveTextContent('待处理附件')
  fireEvent.click(screen.getByRole('button', { name: /移除附件 同名.txt.*甲/ }))
  expect(change).toHaveBeenCalledWith([refs[0], refs[2]], refs)
})

function twoSlides() {
  const files = unzipSync(r19LessonMaterials().find(item => item.format === 'pptx')!.bytes)
  files['ppt/presentation.xml'] = strToU8(strFromU8(files['ppt/presentation.xml']).replace('</p:sldIdLst>', '<p:sldId id="257" r:id="slide2"/></p:sldIdLst>'))
  files['ppt/_rels/presentation.xml.rels'] = strToU8(strFromU8(files['ppt/_rels/presentation.xml.rels']).replace('</Relationships>', '<Relationship Id="slide2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>'))
  files['ppt/slides/slide2.xml'] = strToU8(strFromU8(files['ppt/slides/slide1.xml']).replace(MATERIAL_TEXT, 'Second slide'))
  files['ppt/slides/_rels/slide2.xml.rels'] = files['ppt/slides/_rels/slide1.xml.rels']
  return zipSync(files)
}

it('previews the opening Office excerpt without replacing the original or committing a new selection', async () => {
  const f = await fixture({ extract: extractAttachmentMaterial }); let refs: InputAttachmentReference[] = []
  render(<Harness api={f.api} changed={value => { refs = value }} />)
  fireEvent.drop(screen.getByLabelText('聊天'), { dataTransfer: { files: [new File([Uint8Array.from(twoSlides()).buffer], '说明.pptx')], getData: () => '' } })
  await waitFor(() => expect(refs).toHaveLength(1))
  const before = structuredClone(refs)
  fireEvent.click(screen.getByText('说明.pptx').closest('summary')!)
  fireEvent.click(screen.getByRole('button', { name: '预览材料内容' }))
  const preview = await screen.findByRole('dialog', { name: '附件预览：说明.pptx' })
  expect(preview).toHaveTextContent('第 2 页')
  expect(preview).toHaveTextContent('Second slide')
  expect(refs).toEqual(before)
})

it('keeps page reselection after actual Office extraction and preserves the current draft when extraction is cancelled', async () => {
  const f = await fixture({ extract: extractAttachmentMaterial }); let refs: InputAttachmentReference[] = []
  render(<Harness api={f.api} changed={value => { refs = value }} />)
  fireEvent.drop(screen.getByLabelText('聊天'), { dataTransfer: { files: [new File([Uint8Array.from(twoSlides()).buffer], 'two.pptx')], getData: () => '' } })
  await waitFor(() => expect(refs).toHaveLength(1))
  const originalId = refs[0]!.attachmentId
  fireEvent.change(screen.getByLabelText('two.pptx页范围'), { target: { value: '1-1' } })
  fireEvent.click(screen.getByRole('button', { name: '提取内容' }))
  await waitFor(() => expect(refs[0]?.attachmentId).not.toBe(originalId))
  expect(screen.getByLabelText('two.pptx页范围')).toHaveValue('1-1')
  fireEvent.change(screen.getByLabelText('two.pptx用途'), { target: { value: 'target' } })
  fireEvent.click(screen.getByLabelText('本轮直接发送所选内容'))
  fireEvent.change(screen.getByLabelText('two.pptx页范围'), { target: { value: '2-2' } })
  fireEvent.click(screen.getByRole('button', { name: '重新提取' }))
  await waitFor(async () => expect((await f.store.readSnapshot(refs[0]!.attachmentId)).coverage?.selectedPages).toEqual({ from: 2, to: 2 }))
  expect(refs.every(ref => ref.role === 'target' && ref.delivery === 'inline')).toBe(true)
  expect((await f.store.readSnapshot(refs[0]!.attachmentId)).derivedFrom).toBe(originalId)
  const second = [...refs], extract = f.api.extract
  let finish!: () => void
  f.api.extract = async input => { await new Promise<void>(resolve => { finish = resolve }); return extract(input) }
  fireEvent.change(screen.getByLabelText('two.pptx页范围'), { target: { value: '1-1' } })
  fireEvent.click(screen.getByRole('button', { name: '重新提取' }))
  await screen.findByRole('button', { name: '取消后续提取' })
  fireEvent.click(screen.getByRole('button', { name: '取消后续提取' }))
  await act(async () => { finish() })
  await waitFor(() => expect(screen.getByRole('button', { name: '重新提取' })).not.toBeDisabled())
  expect(refs).toEqual(second)
  expect(f.api.cancel).toHaveBeenCalled()
})

it('replaces extracted pages once in the current order while keeping concurrent edits and removals', () => {
  const file = () => ({ attachmentId: randomUUID(), representationId: 'original-text' })
  const first = file(), middle = file(), last = file(), added = file()
  const oldPage = { ...file(), representationId: 'page-1' }, oldImage = { ...oldPage, representationId: 'image-1' }
  const page = { ...file(), representationId: 'page-2' }, image = { ...page, representationId: 'image-2' }
  const previous = [first, middle, oldPage, oldImage, last], next = [first, middle, page, image, last]
  const edited = { ...middle, role: 'target' as const }
  expect(attachmentDraftChange([edited, oldPage, oldImage, last, added], previous, next)).toEqual([edited, page, image, last, added])
  expect(attachmentDraftChange([edited, last, added], previous, next)).toEqual([edited, last, added])
})

it('applies the PDF image mode before and after extraction without losing a blank selection source', async () => {
  const inputs: { images?: 'auto' | 'all'; pages?: { from: number; to: number } }[] = []
  const f = await fixture({ extract: async input => {
    inputs.push(input)
    const pages = input.pages ?? { from: 1, to: 3 }
    return { material: { version: 1, format: 'pdf', extractorVersion: 'pdf-controls-fixture', assets: [], gaps: [],
      fragments: pages.from === 3 ? [] : [{ id: 'text', kind: 'text', locator: { part: `page/${pages.from}`, page: pages.from }, text: `Page ${pages.from}` }] },
      pageImages: [], totalPages: 3, selectedPages: pages }
  } }); let refs: InputAttachmentReference[] = []
  render(<Harness api={f.api} changed={value => { refs = value }} />)
  fireEvent.drop(screen.getByLabelText('聊天'), { dataTransfer: { files: [new File(['%PDF-1.7'], 'notes.pdf')], getData: () => '' } })
  await waitFor(() => expect(refs).toHaveLength(1))
  fireEvent.drop(screen.getByLabelText('聊天'), { dataTransfer: { files: [new File(['补充说明'], 'extra.txt')], getData: () => '' } })
  await waitFor(() => expect(refs).toHaveLength(2))
  const extra = refs[1]
  fireEvent.click(screen.getByText('notes.pdf').closest('summary')!)
  fireEvent.change(screen.getByLabelText('notes.pdf页范围'), { target: { value: '1-1' } })
  fireEvent.change(screen.getByLabelText('notes.pdf图片提取方式'), { target: { value: 'all' } })
  fireEvent.click(screen.getByRole('button', { name: '提取内容' }))
  await waitFor(() => expect(screen.getByRole('button', { name: '重新提取' })).not.toBeDisabled())
  expect(refs.at(-1)).toEqual(extra)
  expect(inputs[0]).toMatchObject({ images: 'all', pages: { from: 1, to: 1 } })
  expect(screen.getByLabelText('notes.pdf图片提取方式')).toHaveValue('all')
  fireEvent.change(screen.getByLabelText('notes.pdf图片提取方式'), { target: { value: 'auto' } })
  fireEvent.change(screen.getByLabelText('notes.pdf页范围'), { target: { value: '2-2' } })
  fireEvent.click(screen.getByRole('button', { name: '重新提取' }))
  await waitFor(() => expect(inputs[1]).toMatchObject({ images: 'auto', pages: { from: 2, to: 2 } }))
  await waitFor(() => expect(screen.getByRole('button', { name: '重新提取' })).not.toBeDisabled())
  expect(refs.at(-1)).toEqual(extra)
  const prior = [...refs]
  fireEvent.change(screen.getByLabelText('notes.pdf页范围'), { target: { value: '3-3' } })
  fireEvent.click(screen.getByRole('button', { name: '重新提取' }))
  await screen.findByText('所选页面没有可提取的文字或图片；原有材料仍保留，可调整页范围。')
  expect(refs).toEqual(prior)
  expect(screen.getByLabelText('notes.pdf页范围')).toBeVisible()
})

it('offers video analysis with editable seconds and sound, and preserves explicit source-only drafts', async () => {
  const f = await fixture(); let refs: InputAttachmentReference[] = []
  render(<Harness api={f.api} changed={next => { refs = next }} />)
  const bytes = await fs.readFile('tests/fixtures/r18CommonTasks/materials/motion.webm')
  const video = new File([Uint8Array.from(bytes).buffer], '校运会.webm', { type: 'video/webm' })
  fireEvent.paste(screen.getByLabelText('聊天'), { clipboardData: { files: [video], items: [], getData: () => '' } })
  await waitFor(() => expect(refs).toHaveLength(1))
  expect(refs[0]).toMatchObject({ representationId: 'original-file', delivery: 'inline' })
  expect(refs[0].mediaClip).toBeUndefined()
  fireEvent.click(screen.getByText('校运会.webm'))
  expect(screen.queryByText('提取内容')).toBeNull()
  expect(screen.queryByText('本轮直接发送所选内容')).toBeNull()
  fireEvent.change(screen.getByLabelText('开始（秒）'), { target: { value: '0.25' } })
  fireEvent.change(screen.getByLabelText('结束（秒）'), { target: { value: '0.1' } })
  expect(screen.getByRole('button', { name: '发送附件' })).toBeDisabled()
  expect(refs[0].mediaClip?.end).toBeUndefined()
  fireEvent.change(screen.getByLabelText('结束（秒）'), { target: { value: '0.6' } })
  expect(screen.getByRole('button', { name: '发送附件' })).toBeEnabled()
  fireEvent.click(screen.getByLabelText('允许附原声'))
  expect(refs[0].mediaClip).toEqual({ start: 0.25, end: 0.6, audio: false })
  fireEvent.click(screen.getByLabelText(/本轮分析/))
  expect(refs[0].delivery).toBe('source')
  expect(screen.queryByLabelText('开始（秒）')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '预览材料内容' }))
  const player = await screen.findByLabelText('校运会.webm')
  expect(player.tagName).toBe('VIDEO')
  expect(player).toHaveAttribute('controls')
  expect(player).toHaveAttribute('src', 'blob:fixture')
  fireEvent.click(screen.getByRole('button', { name: '关闭预览' }))
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:fixture')
  cleanup()
  render(<AttachmentComposer api={f.api} value={refs} onChange={() => { throw new Error('Must not upgrade a restored draft') }} />)
  expect(await screen.findByLabelText(/本轮分析/)).not.toBeChecked()
})

it('queues one original snapshot with the selected studio cue on the source clock', async () => {
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function () { this.open = true }
    HTMLDialogElement.prototype.close = function () { this.open = false }
    onTestFinished(() => {
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
    })
  }
  const f = await fixture(), intake = createRef<AddMediaClip>(), close = vi.fn()
  const bytes = await fs.readFile('tests/fixtures/r18CommonTasks/materials/motion.webm')
  const media = new Blob([Uint8Array.from(bytes).buffer], { type: 'video/webm' })
  vi.spyOn(studioStorage, 'loadCurrentClip').mockResolvedValue({
    media, name: '原片.webm', duration: 1, trimStart: 0.05, trimEnd: 0.9, rate: 1, volume: 1, muted: false,
    playbackVtt: undefined, revision: undefined,
    captions: { vtt: 'WEBVTT\n\n00:00.150 --> 00:00.600\n选中字幕\n', offsetSeconds: 0.1 },
  })
  const change = vi.fn()
  render(<><AttachmentComposer api={f.api} mediaIntakeRef={intake} value={[]} onChange={change}/>
    <StudioClip workspaceId="w" close={close} onInsertMedia={(file, clip) => intake.current!(file, clip)}/></>)
  fireEvent.focus(await screen.findByLabelText('第 1 条字幕'))
  fireEvent.click(screen.getByRole('button', { name: '引用片段到对话' }))
  expect(close).toHaveBeenCalledOnce()
  await waitFor(() => expect(change).toHaveBeenCalledOnce())
  const [refs] = change.mock.calls[0]
  expect(refs).toMatchObject([{ delivery: 'inline', representationId: 'original-file', mediaClip: { start: 0.25, end: 0.7, audio: false } }])
  expect(await f.store.readSnapshot(refs[0].attachmentId)).toMatchObject({ name: '原片.webm', byteLength: media.size })
})
