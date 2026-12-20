// @vitest-environment node
import { expect, it } from 'vitest'
import { HTML_PROGRAM_DEFINITION, WEB_DEFINITION } from '../../src/components/web/data'
import { loadBuiltinComponentSource } from '../../src/core/components/source/builtinSources'
import { createBlankCourseProjectV10, createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import { planProgramAdoption } from '../../src/core/course/embeddedProgram'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { componentProjectFiles, projectEntryDirectory } from '../../src/core/projectFiles/componentPlatform'
import { courseAuthorFieldTarget } from '../../src/core/tools/ToolTargets'
import { prepareWorkspaceProgram } from '../../src/main/workbench/contentApply/workspaceProgram'
import { programSelectionContext } from '../../src/main/workbench/execution/programSelectionContext'
import { captureProgramOriginal } from '../../src/main/workbench/htmlImport/programOriginal'
import { readVersionProgramFiles } from '../../src/main/workbench/htmlImport/workspaceProgramFiles'
import type { DocumentModel } from '../../src/shared/workbench/document'

async function program(html: string) {
  await loadBuiltinComponentSource('guoling.html-program')
  const project = createBlankProgramProject(), id = project.rootIds[0]!
  project.instances[id]!.data = { html }
  const model: DocumentModel = { kind: 'course-v10', project, resources: { components: {}, assets: {} } }
  return { id, model }
}

it('resolves a selected slide to its sole program and requires an explicit instance on a mixed slide', () => {
  const project = createBlankCourseProjectV10(), first = project.instances[project.rootIds[0]!]!
  project.definitions[HTML_PROGRAM_DEFINITION.id] = HTML_PROGRAM_DEFINITION
  project.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
  project.instances.intro = { id: 'intro', definitionId: HTML_PROGRAM_DEFINITION.id, data: { html: '<p>导入</p>' } }
  project.instances.note = { id: 'note', definitionId: WEB_DEFINITION.id, data: { html: '<p>说明</p>' } }
  project.instances.quiz = { id: 'quiz', definitionId: HTML_PROGRAM_DEFINITION.id, data: { html: '<p>练习</p>' } }
  first.childIds = ['intro', 'note']
  project.instances.second = { ...structuredClone(first), id: 'second', name: '练习', childIds: ['quiz'] }
  project.rootIds.push('second')
  const model: DocumentModel = { kind: 'course-v10', project, resources: { components: {}, assets: {} } }
  const mixed = { kind: 'course-surface', surfaceId: first.id } as const
  const second = { kind: 'course-surface', surfaceId: 'second' } as const
  const files = componentProjectFiles(project, model.resources)
  const programAt = (path?: string) => files.find(file => file.kind === 'html' && file.path === path)?.target
  expect(programAt(projectEntryDirectory(model, [second])?.path)).toEqual({ kind: 'instance', instanceId: 'quiz' })
  expect(projectEntryDirectory(model, [mixed])).toBeUndefined()
  expect(projectEntryDirectory(model, [mixed, second])).toBeUndefined()
  const intro = { kind: 'course-instance', surfaceId: first.id, instanceId: 'intro' } as const
  expect(programAt(projectEntryDirectory(model, [intro])?.path)).toEqual({ kind: 'instance', instanceId: 'intro' })
})

it('identifies unsaved copy among repeated labels without sending replaced words or granting source writes', async () => {
  const original = '<h1>新展</h1><p>同一展区</p><p>旧的提问</p><p>同一展区</p><script>const tip="缺少题名"</script>'
  const { id, model } = await program(original)
  const saved = structuredClone(model)
  const edited = original.replace('旧的提问', '你先听哪一块布？').replace('缺少题名', '给小展起个名。')
  model.project.instances[id]!.data = { html: edited }
  const context = programSelectionContext(model, projectEntryDirectory(model)!, [], '调整线路', saved)!
  const excerpts = context.unsavedText!.excerpts
  expect(excerpts.map(x => x.text)).toEqual(['你先听哪一块布？', '给小展起个名。'])
  expect(excerpts[0]!.offset).toBe(edited.indexOf('你先听'))
  expect(context.observed).toEqual([])
  expect(programSelectionContext(model, projectEntryDirectory(model)!, [], '调整线路', model)?.unsavedText).toBeUndefined()
})

it('shows matching JSX source beside a canvas edit without making a component instance into a source anchor', async () => {
  const { model, id } = await program('')
  const entry = 'index.html', files = new Map([
    [entry, '<main id="app"></main>'],
    ['src/First.tsx', 'export const First = () => <h2>\n  出发\n</h2>'],
    ['src/Other.jsx', 'export const Other = () => <h2>{"出发"}</h2>'],
    ['src/Unrelated.tsx', 'export const Third = () => <><h3>出发</h3><h2>等候</h2></>'],
  ])
  const source = await readVersionProgramFiles({ paths: [...files.keys()], async read(path) { return Buffer.from(files.get(path)!) } }, entry)
  const instance = model.project.instances[id]!
  const prepared = await prepareWorkspaceProgram({ ...source, instance, assetVersions: {} })
  const siblings = new Map([...files].slice(1).map(([name, text]) => [name, Buffer.from(text)]))
  const { edits } = planProgramAdoption(model, instance, { source: { ...prepared, version: source.version, paths: source.paths,
    original: captureProgramOriginal(entry, source.entryBytes, siblings) } })
  const adopted = new CourseV10Driver().apply(model, captureComponentOperation(model.project, edits))
  const binding = { kind: 'dom' as const, baseline: '出发', path: [{ tag: 'body', index: 1 }, { tag: 'h2', index: 0 }] }
  if (adopted.kind !== 'course-v10') throw new Error('Expected a GLX project')
  adopted.project.instances[id]!.authoring!.records = { title: { kind: 'text', binding, overrides: { text: '等候' } } }
  const target = courseAuthorFieldTarget(id, { instanceId: id, kind: 'text', authorKey: 'title', initialValue: '等候',
    bindingStatus: 'bound', binding })
  const context = programSelectionContext(adopted, projectEntryDirectory(adopted)!, [target], '看看标题')!
  expect(context.focus[0]).toMatchObject({ overrides: { text: '等候' } })
  expect(context.anchors).toEqual([undefined])
  expect(context.related?.map(hit => hit.path.split('/').at(-1)).sort()).toEqual(['First.tsx', 'Other.jsx'])
  for (const hit of context.related!) {
    const source = files.get(hit.path.slice(hit.path.lastIndexOf('src/')))!
    expect(source.slice(hit.offset, hit.offset + hit.text.length)).toBe(hit.text)
    expect(hit.text).toContain('出发')
  }
})

it.each(['dataset.id', 'value'])('relates a %s keyed caption to real JS data and responsive CSS in separate original files', async key => {
  const { id, model } = await program('')
  const entry = 'index.html', files = new Map([
    [entry, '<link rel="stylesheet" href="cards.css"><main></main><script src="cards.js"></script>'],
    ['cards.css', '.seat{color:#666}@media(max-width:480px){.seat{display:block}}.other{display:none}'],
    ['cards.js', `const rows = [
 { id:"east", time:"08:00" },
 { id:"west", time:"16:00" }
]
for (const row of rows) {
 const button=document.createElement("button")
 button.className="seat"
 button.${key}=row.id
 button.textContent="预约"
 document.querySelector("main").append(button)
}`],
  ])
  const source = await readVersionProgramFiles({ paths: [...files.keys()], async read(path) { return Buffer.from(files.get(path)!) } }, entry)
  const instance = model.project.instances[id]!
  const prepared = await prepareWorkspaceProgram({ ...source, instance, assetVersions: {} })
  const { edits } = planProgramAdoption(model, instance, { source: { ...prepared, version: source.version, paths: source.paths,
    original: captureProgramOriginal(entry, source.entryBytes, source.siblingFiles) } })
  const adopted = new CourseV10Driver().apply(model, captureComponentOperation(model.project, edits))
  const target = courseAuthorFieldTarget(id, { instanceId: id, kind: 'text', authorKey: 'seat', initialValue: '预约',
    scope: key === 'value' ? {} : { 'dom:0:data-id': 'west' }, bindingStatus: 'bound',
    binding: { kind: 'dom', baseline: '预约', path: [{ tag: 'body', index: 1 }, { tag: 'main', index: 0 },
      { tag: 'button', index: 0, attributes: { class: 'seat', ...(key === 'value' && { value: 'west' }) } }] } })
  const context = programSelectionContext(adopted, projectEntryDirectory(adopted)!, [target], '改这一处')
  expect(JSON.stringify(context?.focus)).toContain('west')
  expect(JSON.stringify(context?.focus)).not.toContain('"index"')
  expect(context?.observed.map(path => path.split('/').at(-1)).sort()).toEqual(['cards.css', 'cards.js'])
  expect(context?.styles).toContainEqual(expect.objectContaining({ text: '.seat{display:block}', conditions: ['@media(max-width:480px)'] }))
  const text = JSON.stringify(context?.related)
  expect(text).toContain('16:00')
  expect(text).toContain('button.' + key)
  expect(text).not.toContain('08:00')
})

it('keeps nested locations distinct from an equal parent, and finds a human override named in the next request', async () => {
  const { id, model } = await program('<style>#title{color:red}</style><h2 id="title">出发</h2><iframe srcdoc="<h2 id=&quot;title&quot;>出发</h2>"></iframe>')
  const binding = { kind: 'dom' as const, baseline: '出发', path: [{ tag: 'body', index: 1 }, { tag: 'h2', index: 0, attributes: { id: 'title' } }] }
  const target = courseAuthorFieldTarget(id, { instanceId: id, kind: 'text', authorKey: 'title', initialValue: '出发',
    bindingStatus: 'bound', scope: { 'document:path': 'pending:0:frame-id' }, binding })
  const child = programSelectionContext(model, projectEntryDirectory(model)!, [target], '改标题')
  expect(child?.focus[0]).toMatchObject({ preview: '<h2 id="title">出发</h2>' })
  expect(child?.observed).toEqual([])
  expect(child?.styles).toBeUndefined()
  model.project.instances[id]!.authoring = { records: { title: { kind: 'text', binding, overrides: { text: '沿河出发' } } } }
  const named = programSelectionContext(model, projectEntryDirectory(model)!, [], '请把沿河出发改成沿河散步')
  expect(named?.related?.[0]).toMatchObject({ path: expect.stringMatching(/\.authoring\.json$/), text: '"text": "沿河出发"', place: '#title' })
})

it('distinguishes selecting a whole canvas from an internal drawing and locates its drawing context', async () => {
  const { id, model } = await program('<canvas id="path"></canvas><script>const ctx=document.getElementById("path").getContext("2d")</script>')
  const target = courseAuthorFieldTarget(id, { instanceId: id, kind: 'image', authorKey: 'drawing', initialValue: '', bindingStatus: 'bound',
    binding: { kind: 'dom', baseline: '', path: [{ tag: 'body', index: 1 }, { tag: 'canvas', index: 0, attributes: { id: 'path' } }] } })
  const context = programSelectionContext(model, projectEntryDirectory(model)!, [target], '把这张图的折线改成蓝色')
  expect(context?.focus[0]).toMatchObject({ graphic: 'Canvas', editable: expect.stringContaining('整图'),
    element: { path: 'entry.html', text: '<canvas id="path"></canvas>' } })
  expect(context?.related?.[0].text).toContain('getContext')
})
