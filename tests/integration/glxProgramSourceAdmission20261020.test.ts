// @vitest-environment node
import { beforeAll as prepareProgramSourceForTests } from 'vitest'
import { loadBuiltinComponentSource } from '../../src/core/components/source/builtinSources'
prepareProgramSourceForTests(async () => { await loadBuiltinComponentSource('guoling.html-program') })
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10, createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { InMemoryComponentCompilation } from '../../src/core/components/compilation/InMemoryComponentCompilation'
import { createEsbuildComponentCompiler } from '../../src/main/workbench/contentApply/compilation/esbuildComponentCompiler'
import { ContentApplyService } from '../../src/main/workbench/contentApply/applyService'
import { readComponentProjectFileInput, prepareComponentProjectFileSource, readInlinePageDraftInput } from '../../src/main/workbench/projectFiles/componentPlatformFileInput'
import { applyPageDraftStyle } from '../../src/shared/html/pageDraftStyle'
import { htmlDocumentKind } from '../../src/shared/html/documentKind'
import { componentSurface } from '../../src/shared/contracts/component-platform/project'
import type { CourseProjectV10, JsonObject } from '../../src/shared/contracts/component-platform'
import type { DocumentOperation } from '../../src/shared/workbench/document'

function sequence(prefix: string) { let id = 0; return () => `${prefix}-${++id}` }

async function authoring(project: CourseProjectV10) {
  const driver = new CourseV10Driver()
  let saved: Uint8Array | undefined
  const session = await DocumentSession.create({ documentId: 'program-admission', epoch: 'program-admission-epoch',
    binding: { kind: 'untitled', suggestedName: 'program.glx' },
    model: { kind: 'course-v10', project, resources: { assets: {}, components: {} } } }, driver, {
    async append() {},
    async save(input) {
      if (input.binding.kind !== 'file') throw new Error('Expected file binding')
      saved = Uint8Array.from(input.bytes)
      return { ...input.binding, version: `revision-${input.revision}` }
    },
  })
  const current = () => {
    const model = session.read().model
    if (model.kind !== 'course-v10') throw new Error('Expected work project')
    return model
  }
  const operationId = sequence('program-operation')
  const execute = (mutation: DocumentOperation['mutation']) => {
    const snapshot = session.read()
    return session.execute({ documentId: snapshot.documentId, epoch: snapshot.epoch, baseRevision: snapshot.revision,
      operationId: operationId(), actor: 'agent', mutation })
  }
  const service = new ContentApplyService({ session: { project: () => current().project, resources: () => current().resources,
    dispatch: command => execute({ type: 'command', command }) },
    compilation: new InMemoryComponentCompilation(createEsbuildComponentCompiler()), createId: sequence('admitted'),
    async measure() { throw new Error('Source content and container commands must not invent a design canvas') },
  })
  return { session, service, current, execute,
    async coldOpen() {
      await session.save({ kind: 'file', path: 'program.glx', version: null, bindingVersion: 1 })
      if (!saved) throw new Error('Expected serialized save')
      return driver.load(saved)
    } }
}

it('admits the authorized current HTML closure into an unframed Source root and preserves it through Undo and a cold archive load', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-program-admission-'))
  try {
    const html = '<!doctype html><html><head><link rel="stylesheet" href="app.css"></head><body><button id="increment">Current source</button><audio src="tone.mp3"></audio><script type="module" src="app.js"></script></body></html>'
    await fs.writeFile(path.join(root, 'app.html'), '<!doctype html><html><body>Old disk version</body></html>')
    await fs.writeFile(path.join(root, 'app.css'), '#increment{color:rgb(24,48,72)}')
    await fs.writeFile(path.join(root, 'app.js'), 'import {count} from "./state.js";document.querySelector("#increment").onclick=()=>count.next();')
    await fs.writeFile(path.join(root, 'state.js'), 'export const count={value:0,next(){return ++this.value}};')
    const tone = new Uint8Array([73, 68, 51, 4, 0, 0])
    await fs.writeFile(path.join(root, 'tone.mp3'), tone)
    const admitted = await readComponentProjectFileInput({ from: 'app.html', fileAccess: { permission: 'workspace', workspaceRoot: root },
      currentSource: async filename => filename === path.join(root, 'app.html') ? html : undefined })
    expect(admitted.text).toBe(html)
    expect(new Set(admitted.siblingFiles?.keys())).toEqual(new Set(['app.css', 'app.js', 'state.js', 'tone.mp3']))
    expect(admitted.diagnostics).toEqual([])
    const project = createBlankProgramProject('Current program', sequence('source-root'))
    const rootId = project.entry!.rootInstanceId
    const source = await prepareComponentProjectFileSource(admitted, { path: 'entry.html', kind: 'html',
      target: { kind: 'instance', instanceId: rootId } }, 'content')
    expect(source).toMatchObject({ kind: 'html', html, original: { filename: 'app.html' } })
    const harness = await authoring(project)
    const result = await harness.service.apply({ intent: 'content', target: { kind: 'instance', instanceId: rootId }, source })
    expect(result).toMatchObject({ commit: 'committed', usability: 'unverified', diagnostics: [] })
    const model = harness.current(), data = model.project.instances[rootId]!.data as JsonObject
    expect(model.project.rootIds).toEqual([rootId])
    expect(model.project.instances[rootId]).not.toHaveProperty('frame')
    expect(model.project.instances[rootId]).not.toHaveProperty('container')
    expect(model.project).not.toHaveProperty('surfaces')
    expect(data.html).toContain('Current source')
    expect(data.html).toContain('color:rgb(24,48,72)')
    expect(data.modules).toMatchObject({ 'app.js': expect.stringContaining('count.next()'), 'state.js': expect.stringContaining('value:0') })
    expect(Object.values(model.resources.assets).some(bytes => Array.from(bytes).join(',') === Array.from(tone).join(','))).toBe(true)
    expect(harness.session.read().undoDepth).toBe(1)
    expect(await harness.execute({ type: 'undo' })).toMatchObject({ status: 'applied' })
    expect((harness.current().project.instances[rootId]!.data as JsonObject).html).toBe('')
    expect(harness.current().resources.assets).toEqual({})
    expect(await harness.execute({ type: 'redo' })).toMatchObject({ status: 'applied' })
    const cold = await harness.coldOpen()
    expect(cold).toMatchObject({ kind: 'course-v10', project: { rootIds: [rootId], entry: { rootInstanceId: rootId } } })
    if (cold.kind !== 'course-v10') throw new Error('Expected cold work project')
    expect(cold.project.instances[rootId]!.data).toEqual(data)
    expect(cold.resources.assets).toEqual(model.resources.assets)
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

it('places batch CSS before page styles while preserving authored fragment and document structure', () => {
  const local = '<style>h1{color:blue}</style><h1>Slide</h1>'
  const css = 'h1{color:red}h1::before{content:"</STYLE>"}'
  const style = '<style>h1{color:red}h1::before{content:"<\\/STYLE>"}</style>'
  expect(applyPageDraftStyle(local, css)).toBe(style + local)
  expect(htmlDocumentKind(applyPageDraftStyle(local, css))).toBe('fragment')
  const head = '<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8">'
  const body = '</head><body><script>const tag = "<head>"</script></body></html>'
  expect(applyPageDraftStyle(head + local.slice(0, local.indexOf('<h1>')) + body, css))
    .toBe(head + style + local.slice(0, local.indexOf('<h1>')) + body)
  expect(applyPageDraftStyle('{"kind":"objects","objects":[]}', css)).toBe('{"kind":"objects","objects":[]}')
})

it('admits files referenced only by a batch stylesheet relative to the HTML page and cold opens the styled source', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-page-style-'))
  try {
    const html = '<!doctype html><main>Observe the spectrum</main><script>document.querySelector("main").onclick=()=>{}</script>'
    await fs.mkdir(path.join(root, 'lesson', 'art'), { recursive: true })
    await fs.writeFile(path.join(root, 'lesson', 'entry.html'), html)
    await fs.writeFile(path.join(root, 'lesson', 'art', 'colors.css'), 'main{color:#a11244;background-image:url(mark.svg)}')
    await fs.writeFile(path.join(root, 'lesson', 'art', 'mark.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><circle cx="6" cy="6" r="3"/></svg>')
    const sharedCss = '@import "art/colors.css";'
    const input = await readComponentProjectFileInput({ from: 'lesson/entry.html', sharedCss,
      fileAccess: { permission: 'workspace', workspaceRoot: root } })
    expect(input.diagnostics).toEqual([])
    expect(new Set(input.siblingFiles?.keys())).toEqual(new Set(['art/colors.css', 'art/mark.svg']))
    expect(new TextDecoder().decode(input.bytes)).toBe(html)
    const project = createBlankProgramProject('Spectrum'), rootId = project.entry!.rootInstanceId
    const source = await prepareComponentProjectFileSource(input, { path: 'entry.html', kind: 'html',
      target: { kind: 'instance', instanceId: rootId } }, 'content')
    const harness = await authoring(project)
    expect(await harness.service.apply({ intent: 'content', target: { kind: 'instance', instanceId: rootId }, source }))
      .toMatchObject({ commit: 'committed' })
    const cold = await harness.coldOpen()
    if (cold.kind !== 'course-v10') throw new Error('Expected cold work project')
    const data = cold.project.instances[rootId]!.data as JsonObject
    expect(data.html).toEqual(expect.stringContaining('#a11244'))
    expect(data.html).toEqual(expect.stringContaining('Observe the spectrum'))
    expect(data.html).not.toEqual(expect.stringContaining('@import'))
    const bindings = Object.values(data.resourceBindings as Record<string, string>)
    expect(bindings.length).toBeGreaterThan(0)
    expect(bindings.every(assetId => cold.resources.assets[assetId]?.byteLength > 0)).toBe(true)
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

it('captures inline HTML, CSS and font/image references at an authorized asset directory without opening an HTML file', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-inline-assets-'))
  try {
    const workspace = path.join(root, 'workspace'), assets = path.join(workspace, 'assets')
    const outside = path.join(root, 'private')
    await fs.mkdir(assets, { recursive: true })
    await fs.mkdir(outside)
    await fs.symlink(outside, path.join(workspace, 'alias'), process.platform === 'win32' ? 'junction' : 'dir')
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="5" height="5"><circle r="2"/></svg>'
    await fs.writeFile(path.join(assets, 'chip.svg'), svg)
    await fs.writeFile(path.join(assets, 'print.css'), '@font-face{font-family:Print;src:url(ink.woff2)}')
    await fs.writeFile(path.join(assets, 'ink.woff2'), new Uint8Array([119, 79, 70, 50]))
    await fs.writeFile(path.join(outside, 'other.svg'), svg)
    const content = applyPageDraftStyle('<h1>Print</h1><img src="chip.svg">', '@import "print.css";')
    const fileAccess = { permission: 'workspace' as const, workspaceRoot: workspace }
    const reads: string[] = []
    const input = await readInlinePageDraftInput({ content, assetBase: 'assets', fileAccess,
      async currentSource(filename) { reads.push(filename); return undefined } })
    expect(input.text).toBe(content)
    expect(input.diagnostics).toEqual([])
    expect(new Set(input.siblingFiles?.keys())).toEqual(new Set(['print.css', 'ink.woff2', 'chip.svg']))
    expect(reads.map(filename => path.basename(filename)).sort()).toEqual(['chip.svg', 'ink.woff2', 'print.css'])
    for (const assetBase of ['../private', 'alias'])
      await expect(readInlinePageDraftInput({ content, assetBase, fileAccess })).rejects.toThrow(/授权工作空间外/)
    const blocked = await readInlinePageDraftInput({ content: '<img src="../alias/other.svg"><img src="chip.svg">', assetBase: 'assets', fileAccess })
    expect([...blocked.siblingFiles!.keys()]).toEqual(['chip.svg'])
    expect(blocked.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'missing-relative-resource' })]))
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

it('adds a mixed container batch through canonical roots in one Session history entry', async () => {
  const project = createBlankCourseProjectV10('Existing work', sequence('existing'))
  const first = project.rootIds[0]!
  const harness = await authoring(project)
  const result = await harness.service.apply({ intent: 'surface.add', pages: [
    { kind: 'flow', title: 'Reading', beforeSurfaceId: first }, { kind: 'spatial', title: 'World' },
  ] })
  expect(result).toMatchObject({ commit: 'committed', usability: 'usable', diagnostics: [] })
  const next = harness.current().project
  expect(next.rootIds).toEqual([result.insertedIds[0], first, result.insertedIds[1]])
  expect(next.instances[result.insertedIds[0]!]!.container?.kind).toBe('flow')
  expect(next.instances[result.insertedIds[1]!]!.container?.kind).toBe('spatial')
  expect(componentSurface(next, first)?.kind).toBe('slide')
  expect(harness.session.read().undoDepth).toBe(1)
  expect(await harness.execute({ type: 'undo' })).toMatchObject({ status: 'applied' })
  expect(harness.current().project.rootIds).toEqual([first])
})

it('adds and orders root containers around a program root using the existing page directory indices', async () => {
  const project = createBlankProgramProject('Program with containers', sequence('program'))
  const programId = project.rootIds[0]!, harness = await authoring(project)
  const added = await harness.service.apply({ intent: 'surface.add', pages: [{ kind: 'slide', title: 'A' }, { kind: 'flow', title: 'B' }] })
  expect(added, JSON.stringify(added)).toMatchObject({ commit: 'committed', usability: 'usable' })
  const [a, b] = added.insertedIds
  expect(harness.current().project.rootIds).toEqual([programId, a, b])
  const before = await harness.service.apply({ intent: 'surface.add', kind: 'spatial', title: 'Before A', beforeSurfaceId: a })
  expect(before).toMatchObject({ commit: 'committed', usability: 'usable' })
  expect(harness.current().project.rootIds).toEqual([programId, before.insertedIds[0], a, b])
  expect(await harness.service.apply({ intent: 'surface.move', surfaceId: b!, beforeSurfaceId: a })).toMatchObject({ commit: 'committed' })
  expect(harness.current().project.rootIds).toEqual([programId, before.insertedIds[0], b, a])
  expect(harness.current().project.entry).toEqual({ rootInstanceId: programId })
})
