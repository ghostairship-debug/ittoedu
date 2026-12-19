// @requires-player-bundle
import { testContainerInstance } from '../helpers/glxWorkFixture'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ComponentRuntimeHost } from '../../src/player/components/runtime/ComponentRuntimeHost'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { IMAGE_DEFINITION, createImageData } from '../../src/components/image'
import { jsonValueSchema } from '../../src/shared/contracts/component-platform/schema'
import { buildComponentWebPackage } from '../../src/renderer/export/componentPlatform/buildHtml'
import { courseDeliverySnapshot } from '../../src/renderer/app/courseDeliverySnapshot'
import { useCourseDelivery, type CourseDeliveryPorts } from '../../src/renderer/app/useCourseDelivery'
import * as size from '../../src/renderer/export/exportSize'
vi.mock('../../src/renderer/export/loadPlayerBundle', async () => { const { readFileSync } = await import('node:fs'); return { loadPlayerBundle: () => readFileSync('dist-player/player.iife.js', 'utf8') } })
vi.mock('../../src/renderer/export/loadCompiledPlayerBundle', async () => { const { readFileSync } = await import('node:fs'); return { loadCompiledPlayerBundle: () => readFileSync('dist-player/compiled-player.iife.js', 'utf8') } })
const fonts = vi.hoisted(() => ({ gate: null as Promise<void> | null }))
vi.mock('../../src/renderer/export/bundledFontEmbedding', async original => {
  const actual = await original<typeof import('../../src/renderer/export/bundledFontEmbedding')>()
  return { ...actual, prepareBundledFontEmbedding: async () => { if (fonts.gate) await fonts.gate; await actual.prepareBundledFontEmbedding() } }
})
const directories: string[] = []
const pngImage = document.defaultView!.HTMLImageElement.prototype
const originalDecode = Object.getOwnPropertyDescriptor(pngImage, 'decode')
afterEach(() => {
  if (originalDecode) Object.defineProperty(pngImage, 'decode', originalDecode)
  else Reflect.deleteProperty(pngImage, 'decode')
})
afterEach(async () => { cleanup(); vi.unstubAllGlobals(); fonts.gate = null; for (const directory of directories.splice(0)) { if (!path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('invalid fixture'); await fs.rm(directory, { recursive: true, force: true }) } })
async function setup(warning = false) {
  // Main structuredClone returns Node buffers; preserve that actual byte realm in jsdom.
  vi.stubGlobal('Uint8Array', Object.getPrototypeOf(Buffer.prototype).constructor)
  // jsdom lacks image.decode. The sole fixture is the 1 × 1 PNG below.
  Object.defineProperty(pngImage, 'decode', { configurable: true, value: async function (this: HTMLImageElement) {
    Object.defineProperties(this, { naturalWidth: { value: 1 }, naturalHeight: { value: 1 } })
  } })
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-delivery-')); directories.push(directory)
  const host = new DocumentHostService(directory), project = createBlankCourseProjectV10('完整交付')
  const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN6kAAAAASUVORK5CYII=', 'base64'))
  project.definitions.image = { ...IMAGE_DEFINITION, id: 'image' }
  project.instances.image = { id: 'image', definitionId: 'image', data: jsonValueSchema.parse(createImageData('png')), frame: { width: 100, height: 100, transform: [1, 0, 0, 1, 10, 10] } }
  project.assets.png = { id: 'png', path: 'assets/image.png', mimeType: 'image/png' }
  testContainerInstance(project, 0).childIds = ['image']
  if (warning) {
    project.definitions.web = { id: 'web', role: 'content', implementation: { kind: 'builtin', key: 'guoling.web' } }
    project.instances.web = { id: 'web', definitionId: 'web', data: { html: '<img src="https://lesson.example/online.png">' } }
    testContainerInstance(project, 0).childIds.push('web')
  }
  const model = { kind: 'course-v10' as const, project, resources: { assets: { png }, components: {} } }
  const a = await host.internalAPI.create(model, 'A.h5lesson'), b = await host.internalAPI.create(model, 'B.h5lesson')
  let active = a.documentId
  const errors: unknown[] = []
  const ports: CourseDeliveryPorts = { captureSnapshot: async () => courseDeliverySnapshot(await host.registry.get(active).drain()),
    readCanonicalSnapshot: () => courseDeliverySnapshot(host.registry.get(active).read()),
    compileComponent: async () => { throw new Error('No source modules in this sample') },
    runBusy: async action => { try { return await action() } catch (error) { errors.push(error); return undefined } }, commitStatus: vi.fn(), reportError: vi.fn(), navigateFinding: vi.fn(),
    exportHtml: vi.fn(async () => ({ path: 'generated.html' })), exportWebPackage: vi.fn(async () => null), exportPdf: vi.fn(async () => null), exportBinary: vi.fn(async () => null) }
  const hook = renderHook(() => useCourseDelivery(ports, { documentTrigger: null, sidecarTrigger: null, componentPackagesTrigger: null }))
  return { directory, host, a, b, ports, errors, hook, setActive: (id: string) => { active = id } }
}
it('withdraws a preview warning only after the last matching object rebinds and preserves other reports', async () => {
  const { hook, host, a, b } = await setup()
  const sync = vi.spyOn(ComponentRuntimeHost.prototype, 'sync')
  const root = document.body.appendChild(document.createElement('div'))
  try {
    act(() => { hook.result.current.bindPreviewHost(root); hook.result.current.openPreview() })
    const imageMount = () => sync.mock.calls.findIndex(([request]) => request.instance.id === 'image')
    await waitFor(() => expect(imageMount()).toBeGreaterThanOrEqual(0))
    const mounted = await sync.mock.results[imageMount()].value
    const diagnostic = (authorKey: string, bindingStatus: 'bound' | 'unresolved') =>
      mounted!.scope.events.emit('component.diagnostic', { authorKey, bindingStatus, ...(bindingStatus === 'unresolved' ? { message: '尚未应用' } : {}) })
    act(() => {
      mounted!.scope.events.emit('component.diagnostic', { message: '其他说明' })
      diagnostic('a', 'unresolved'); diagnostic('b', 'unresolved')
    })
    expect(hook.result.current.previewDiagnostics.filter(text => text === 'image：尚未应用')).toHaveLength(1)
    act(() => diagnostic('a', 'bound'))
    expect(hook.result.current.previewDiagnostics).toContain('image：尚未应用')
    act(() => diagnostic('b', 'bound'))
    expect(hook.result.current.previewDiagnostics).not.toContain('image：尚未应用')
    expect(hook.result.current.previewDiagnostics).toContain('image：其他说明')
  } finally {
    act(() => hook.result.current.closePreview())
    sync.mockRestore()
    root.remove()
    for (const { documentId } of [a, b]) await host.operate({ type: 'close', documentId, discardDirty: true })
  }
})
it('keeps the export default directory bound to the captured GLX when the active document changes', async () => {
  const f = await setup()
  const projectPath = path.join(f.directory, 'source.glx')
  await f.host.internalAPI.save(f.a.documentId, projectPath)
  await f.host.internalAPI.save(f.b.documentId, path.join(f.directory, 'other.glx'))
  let release!: () => void
  fonts.gate = new Promise<void>(resolve => { release = resolve })
  act(() => f.hook.result.current.exportCourse('single-html'))
  await waitFor(() => expect(f.hook.result.current.exportProgress).toBe('generating'))
  f.setActive(f.b.documentId)
  await act(async () => { release(); await fonts.gate })
  await waitFor(() => expect(f.hook.result.current.exportProgress).toBeNull())
  expect(f.errors).toEqual([])
  expect(f.hook.result.current.exportPreflightReport?.items ?? []).toEqual([])
  expect(f.ports.exportHtml).toHaveBeenCalledTimes(1)
  expect(vi.mocked(f.ports.exportHtml).mock.calls[0][0].projectPath).toBe(projectPath)
})
it('keeps a pending output notice bound to its document and cancels a delayed continuation before any write', async () => {
  const f = await setup(true)
  await act(async () => f.hook.result.current.exportCourse('single-html'))
  await waitFor(() => expect(f.hook.result.current.exportPreflightReport?.summary.warning).toBeGreaterThan(0))
  expect(f.ports.exportHtml).not.toHaveBeenCalled()
  // App.run can still have a native operation ahead of this confirmation.
  const run = f.ports.runBusy
  let release!: () => void
  const barrier = new Promise<void>(resolve => { release = resolve })
  f.ports.runBusy = async (action, fallback) => { await barrier; return run(action, fallback) }
  act(() => f.hook.result.current.continuePreflightExport())
  act(() => f.hook.result.current.cancelPreflight())
  await act(async () => { release(); await barrier })
  await waitFor(() => expect(f.hook.result.current.exportProgress).toBeNull())
  expect(f.ports.exportHtml).not.toHaveBeenCalled()
  f.ports.runBusy = run
  await act(async () => f.hook.result.current.exportCourse('single-html'))
  await waitFor(() => expect(f.hook.result.current.exportPreflightReport).not.toBeNull())
  f.setActive(f.b.documentId)
  await act(async () => f.hook.result.current.continuePreflightExport())
  await waitFor(() => expect(f.errors).toHaveLength(1))
  expect(String(f.errors[0])).toContain('切换文档'); expect(f.ports.exportHtml).not.toHaveBeenCalled()
})
it('writes the output shown in preflight even when the same document changes before confirmation', async () => {
  const f = await setup(true)
  const capture = vi.spyOn(f.ports, 'captureSnapshot')
  await act(async () => f.hook.result.current.exportCourse('single-html'))
  await waitFor(() => expect(f.hook.result.current.exportPreflightReport?.summary.warning).toBeGreaterThan(0))
  const session = f.host.registry.get(f.a.documentId)
  const before = courseDeliverySnapshot(session.read())!
  const result = await session.execute({
    documentId: before.documentId, epoch: before.epoch, baseRevision: before.revision, operationId: 'after-review', actor: 'human',
    mutation: { type: 'command', command: captureComponentOperation(before.project, [{ type: 'project.title.set', title: '预检之后的修改' }]) },
  })
  expect(result.status).toBe('applied')
  await act(async () => f.hook.result.current.continuePreflightExport())
  await waitFor(() => expect(f.ports.exportHtml).toHaveBeenCalledTimes(1))
  const output = vi.mocked(f.ports.exportHtml).mock.calls[0][0]
  expect(output.suggestedName).toBe(before.project.title + '.html')
  expect(output.html).not.toContain('预检之后的修改')
  expect(capture).toHaveBeenCalledTimes(1)
  expect(courseDeliverySnapshot(session.read())?.project.title).toBe('预检之后的修改')
  expect(f.errors).toEqual([])
})
it.each(['html', 'zip'])('keeps the program and revision at the size warning when choosing %s', async format => {
  const f = await setup(true)
  const estimate = vi.spyOn(size, 'utf8ByteLength').mockReturnValue(size.SINGLE_HTML_WARNING_BYTES + 1)
  try {
    const before = f.ports.readCanonicalSnapshot()!
    const builds: Parameters<NonNullable<CourseDeliveryPorts['buildOutput']>>[0][] = []
    f.ports.buildOutput = async input => {
      builds.push(input)
      return {
        artifacts: input.format === 'single-html' ? [{ extension: 'html', html: '已检查的投票', suggestedName: '投票.html' }]
          : [{ extension: 'zip', bytes: Uint8Array.of(1), suggestedName: '投票.zip' }],
        report: { reportVersion: 1, schemaVersion: 11, projectId: before.project.id, target: input.format, generatedAt: '',
          items: [], summary: { error: 0, warning: 0, info: 0, total: 0, canExport: true } },
      }
    }
    await act(async () => f.hook.result.current.exportCourse('single-html', 'online-lightweight', { programId: 'web' }))
    await waitFor(() => expect(f.hook.result.current.largeHtmlByteLength).toBeGreaterThan(0))
    const later = { ...before, revision: before.revision + 1 }
    f.ports.readCanonicalSnapshot = () => later
    f.ports.captureSnapshot = vi.fn(async () => later)
    await act(async () => format === 'html' ? f.hook.result.current.continueLargeHtml() : f.hook.result.current.exportLargeHtmlAsWebPackage())
    await waitFor(() => expect(format === 'html' ? f.ports.exportHtml : f.ports.exportWebPackage).toHaveBeenCalledOnce())
    expect(f.ports.captureSnapshot).not.toHaveBeenCalled()
    expect(builds.map(input => input.format)).toEqual(format === 'html' ? ['single-html'] : ['single-html', 'web-package'])
    for (const request of builds) {
      expect(request.identity.revision).toBe(before.revision)
      expect(request.options).toEqual({ programId: 'web' })
    }
    expect(f.errors).toEqual([])
  } finally { estimate.mockRestore() }
})
it('exports the captured revision and resource bytes while Main commits a newer revision, and cancels a new generation without writes', async () => {
  const f = await setup()
  let release!: () => void; fonts.gate = new Promise<void>(resolve => { release = resolve })
  await act(async () => f.hook.result.current.exportCourse('single-html'))
  await waitFor(() => expect(f.hook.result.current.exportProgress).toBe('generating'))
  const r = await f.host.registry.get(f.a.documentId).drain(); if (r.model.kind !== 'course-v10') throw new Error('fixture')
  const capturedProject = r.model.project
  await act(async () => { const receipt = await f.host.registry.get(r.documentId).execute({ documentId: r.documentId, epoch: r.epoch, baseRevision: r.revision, operationId: 'during-export', actor: 'human',
    mutation: { type: 'command', command: captureComponentOperation(capturedProject, [{ type: 'project.title.set', title: '生成期间的新标题 r+1' }]) } }); expect(receipt).toMatchObject({ status: 'applied' }) })
  await act(async () => { release(); await fonts.gate })
  await waitFor(() => expect(f.ports.exportHtml).toHaveBeenCalledTimes(1))
  const output = vi.mocked(f.ports.exportHtml).mock.calls[0][0]
  expect(output.suggestedName).toBe(`${r.model.project.title}.html`); expect(output.html).not.toContain('生成期间的新标题 r+1')
  expect(output.html).toContain(Buffer.from(r.model.resources.assets.png).toString('base64'))
  expect(output.html).toContain('guoling.navigation')
  expect((await f.host.registry.get(r.documentId).drain()).revision).toBe(r.revision + 1)
  expect(f.errors).toEqual([])
  fonts.gate = new Promise<void>(resolve => { release = resolve })
  act(() => f.hook.result.current.exportCourse('single-html'))
  await waitFor(() => expect(f.hook.result.current.exportProgress).toBe('generating'))
  act(() => f.hook.result.current.cancelExport())
  expect(f.hook.result.current.exportProgress).toBe('cancelling')
  await act(async () => { release(); await fonts.gate })
  await waitFor(() => expect(f.hook.result.current.exportProgress).toBeNull())
  expect(f.ports.exportHtml).toHaveBeenCalledTimes(1); expect(f.errors).toEqual([])
  fonts.gate = null
  await act(async () => f.hook.result.current.exportCourse('single-html'))
  await waitFor(() => expect(f.ports.exportHtml).toHaveBeenCalledTimes(2))
  const controller = new AbortController()
  const zip = buildComponentWebPackage(await f.host.internalAPI.read(f.a.documentId), f.ports.compileComponent, controller.signal)
  controller.abort(); await expect(zip).rejects.toMatchObject({ name: 'AbortError' })
})
