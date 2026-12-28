// @vitest-environment node
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { PreviewNetworkPolicy } from '../../src/main/previewNetworkPolicy'
import { HtmlPreviewService } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'

const bytes = (value: string) => new TextEncoder().encode(value)

function fixture(draftOriginsDirectory?: string) {
  const owner = { processId: 4, frameToken: 'main', documentToken: 'active' }
  const policy = new PreviewNetworkPolicy()
  policy.activateDocument(owner)
  const snapshot: DocumentSnapshot = {
    documentId: 'doc', epoch: 'epoch', revision: 1, binding: { kind: 'untitled', suggestedName: '新网页.HTM' },
    model: { kind: 'text', source: '<p>草稿</p><img src="图.png"><link rel="stylesheet" href="card/theme.css"><script src="card/js/start.js"></script>',
      resources: { assets: { '新网页.HTM': bytes('stale'), '图.png': bytes('photo') }, components: { card: {
        'theme.css': bytes('body{background:url(https://images.example/first.png)}'), 'js/start.js': bytes('start()'),
      } } } },
    dirty: true, saving: false, recoverable: true, undoDepth: 1, redoDepth: 0,
  }
  const captured = vi.fn(async () => undefined)
  const service = new HtmlPreviewService({
    draftOriginsDirectory,
    readDocument: async () => structuredClone(snapshot),
    readDocumentIdentity: async () => ({ documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision,
      binding: snapshot.binding, kind: snapshot.model.kind }),
    readCapturedHtmlPreviewSources: captured,
    networkPolicy: policy, networkOwner: () => owner, currentMainFrame: () => ({ ...owner, webContentsId: 7 }),
    registerFrameEntry: () => () => {},
  })
  const open = (expectedBindingVersion = 0) => service.open({
    type: 'html-preview.open', documentId: 'doc', epoch: 'epoch', tabId: 'tab', expectedBindingVersion,
  })
  return { snapshot, service, policy, captured, open }
}

it('serves the current untitled source and its own relative files without looking up a disk directory', async () => {
  const { snapshot, service, policy, captured, open } = fixture()
  const realpath = vi.spyOn(fs, 'realpath')
  const readFile = vi.spyOn(fs, 'readFile')
  try {
    await expect(open(1)).rejects.toThrow('binding changed')
    const lease = await open()
    expect(lease.bindingVersion).toBe(0)
    const get = (name = '', method = 'GET') => service.handleProtocolRequest(new Request(new URL(name, lease.url), { method }))
    expect(await (await get()).text()).toBe(snapshot.model.kind === 'text' && snapshot.model.source)
    expect(await (await get('图.png')).text()).toBe('photo')
    expect(await (await get('card/js/start.js?v=1')).text()).toBe('start()')
    expect((await get('card/theme.css', 'HEAD')).headers.get('content-type')).toContain('text/css')
    expect((await get('package.json')).status).toBe(404)
    expect((await get('package.json', 'HEAD')).status).toBe(404)
    expect(policy.allowsRequest('https://images.example/first.png')).toBe(true)

    snapshot.revision++
    snapshot.model.resources.components.card!['theme.css'] = bytes('body{color:red}')
    service.releaseChangedBinding(snapshot)
    expect((await get()).status).toBe(200)
    expect(policy.allowsRequest('https://images.example/first.png')).toBe(false)
    expect(await (await get('card/theme.css')).text()).toBe('body{color:red}')
    snapshot.revision++
    snapshot.model = { kind: 'text', source: '<p>已修改</p><link rel="stylesheet" href="missing.css">', resources: { assets: {}, components: {} } }
    expect(await (await get()).text()).toBe(snapshot.model.source)
    expect((await get('图.png')).status).toBe(404)
    expect(realpath).not.toHaveBeenCalled()
    expect(readFile).not.toHaveBeenCalled()
    expect(captured).not.toHaveBeenCalled()
  } finally { vi.restoreAllMocks(); service.dispose() }
})

it.each(['current', 'stale', 'other-frame'])('hands off the patched frame on first save only at its current revision (%s)', async mode => {
  const { snapshot, service, open } = fixture()
  const folder = await fs.mkdtemp(path.join(tmpdir(), 'html-live-save-'))
  try {
    snapshot.model = { kind: 'text', source: '<p>开场</p>', resources: { assets: {}, components: {} } }
    const draft = await open()
    snapshot.model.source = '<p>改后</p>'
    snapshot.revision++
    const entry = path.join(folder, 'index.html')
    await fs.writeFile(entry, snapshot.model.source)
    snapshot.binding = { kind: 'file', path: entry, version: null, bindingVersion: 1 }
    service.releaseChangedBinding(snapshot)
    const saved = await service.open({ type: 'html-preview.open', documentId: 'doc', epoch: 'epoch', tabId: 'tab',
      expectedBindingVersion: 1, liveDraft: { loadId: mode === 'other-frame' ? 'other' : draft.loadId,
        revision: mode === 'stale' ? draft.revision : snapshot.revision } })
    if (mode !== 'current') expect(saved.loadId).not.toBe(draft.loadId)
    else {
      expect(saved).toMatchObject({ loadId: draft.loadId, leaseId: draft.leaseId, revision: draft.revision, bindingVersion: 1 })
      await expect(service.automationContext(saved.leaseId, saved.loadId, snapshot.revision)).rejects.toThrow('源码版本已变化')
    }
  } finally {
    service.dispose()
    await fs.rm(folder, { recursive: true, force: true })
  }
})

it.each([false, true])('first save resolves files beside the entry, renewing a frame with missing resources: %s', async missing => {
  const folder = await fs.mkdtemp(path.join(tmpdir(), 'html-first-save-'))
  const directory = path.join(folder, 'profile')
  const { snapshot, service, open } = fixture(directory)
  try {
    snapshot.model = { kind: 'text', source: missing ? '<img src="pin.svg">' : '<button>Book</button>', resources: { assets: {}, components: {} } }
    const origin = new URL((await open()).url).host
    snapshot.revision++
    const draft = await open()
    expect(new URL(draft.url).host).toBe(origin)
    if (missing) expect((await service.handleProtocolRequest(new Request(new URL('pin.svg', draft.url)))).status).toBe(404)
    const entry = path.join(folder, 'index.html')
    await fs.writeFile(entry, snapshot.model.source)
    await fs.writeFile(path.join(folder, 'pin.svg'), '<svg/>')
    await fs.writeFile(path.join(folder, 'seats.json'), '[6,9]')
    snapshot.binding = { kind: 'file', path: entry, version: null, bindingVersion: 1 }
    service.releaseChangedBinding(snapshot)
    const resource = () => service.handleProtocolRequest(new Request(new URL('seats.json', draft.url)))
    expect((await resource()).status).toBe(404)
    const saved = await open(1)
    if (missing) {
      expect(saved.loadId).not.toBe(draft.loadId)
      expect(await (await service.handleProtocolRequest(new Request(new URL('pin.svg', saved.url)))).text()).toBe('<svg/>')
    } else {
      expect(saved).toMatchObject({ leaseId: draft.leaseId, loadId: draft.loadId, url: draft.url, bindingVersion: 1 })
      expect(await (await resource()).text()).toBe('[6,9]')
    }
    expect((await service.automationContext(saved.leaseId, saved.loadId, snapshot.revision)).bindingPath).toBe(entry)
    const reload = await open(1)
    expect(reload.loadId).not.toBe(saved.loadId)
    expect(new URL(reload.url).host).toBe(origin)
    expect((await resource()).status).toBe(404)
    service.dispose()
    const restarted = fixture(directory)
    restarted.snapshot.binding = snapshot.binding
    restarted.snapshot.model = snapshot.model
    try { expect(new URL((await restarted.open(1)).url).host).toBe(origin) }
    finally { restarted.service.dispose() }
  } finally { service.dispose(); await fs.rm(folder, { recursive: true, force: true }) }
})

it('binds the draft on save-and-close even if no new frame opens, without sharing it with Save As', async () => {
  const folder = await fs.mkdtemp(path.join(tmpdir(), 'html-save-close-'))
  const directory = path.join(folder, 'profile')
  const { snapshot, service, open } = fixture(directory)
  const reopened = fixture(directory)
  try {
    const draft = await open()
    const file = { kind: 'file' as const, path: path.join(folder, 'first.html'), version: null, bindingVersion: 1 }
    const copy = { ...file, path: path.join(folder, 'other.html'), bindingVersion: 2 }
    for (const binding of [file, copy]) {
      await fs.writeFile(binding.path, snapshot.model.source)
      service.releaseChangedBinding({ ...snapshot, binding })
    }
    service.releaseDocument(snapshot.documentId)
    reopened.snapshot.binding = file
    expect(new URL((await reopened.open(1)).url).host).toBe(new URL(draft.url).host)
    reopened.snapshot.binding = copy
    expect(new URL((await reopened.open(2)).url).host).not.toBe(new URL(draft.url).host)
  } finally {
    service.dispose()
    reopened.service.dispose()
    await fs.rm(folder, { recursive: true, force: true })
  }
})

it('rejects non-HTML drafts and retires an untitled lease on replacement and first save', async () => {
  const { snapshot, service, policy, open } = fixture()
  try {
    snapshot.binding = { kind: 'untitled', suggestedName: 'note.txt' }
    await expect(open()).rejects.toThrow('binding changed')
    snapshot.binding = { kind: 'untitled', suggestedName: 'note.html' }
    const first = await open(), second = await open()
    expect((await service.handleProtocolRequest(new Request(first.url))).status).toBe(404)
    expect((await service.automationContext(second.leaseId, second.loadId, snapshot.revision)).bindingPath).toBe('')
    snapshot.binding = { kind: 'file', path: 'note.html', version: null, bindingVersion: 1 }
    service.releaseChangedBinding(snapshot)
    expect(policy.allowsRequest('https://images.example/first.png')).toBe(false)
    expect((await service.handleProtocolRequest(new Request(second.url))).status).toBe(404)
    await expect(open()).rejects.toThrow('binding changed')
  } finally { service.dispose() }
})
