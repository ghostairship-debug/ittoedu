// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { inspectCourseRemixSlots, inspectCourseTemplateFields, planCourseStyleRemixEdits, planCourseTemplateFieldEdits } from '../../src/core/course/courseProductivityEdits'
import { HTML_PROGRAM_DEFINITION, WEB_DEFINITION } from '../../src/components/web/data'
import { TEXT_DEFINITION, createTextComponentData } from '../../src/components/text'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { applyProductivityPreview, createTextReplacePreview } from '../../src/renderer/authoring/productivity'
import type { DocumentOperation, DocumentSnapshot } from '../../src/shared/workbench/document'

function course(snapshot: DocumentSnapshot) {
  if (snapshot.model.kind !== 'course-v10') throw new Error('Expected a GLX project')
  return snapshot.model
}

it('continues an author-bound edit through its override and leaves hidden source, controls and light edits intact', () => {
  const project = createBlankCourseProjectV10()
  const html = '<title>页面名</title><p id="intro">原字</p><p>实景</p><textarea>输入</textarea>' +
    '<script>let a="程序"</script><canvas>降级</canvas><style>p{color:red}</style><p>  A &amp; B  </p>'
  project.definitions.web = { id: 'web', role: 'content', implementation: { kind: 'builtin', key: 'guoling.web' } }
  project.instances[project.rootIds[0]!]!.childIds = ['pageText']
  project.instances.pageText = { id: 'pageText', definitionId: 'web',
    data: { html, textOverrides: [{ original: '实景', text: '观察实景' }] },
    authoring: { records: { intro: { kind: 'text', overrides: { text: '人工改字', style: { color: 'blue' } },
      binding: { kind: 'dom', path: [{ tag: 'p', index: 0, attributes: { id: 'intro' } }], baseline: '原字' } } } } }
  const fields = inspectCourseTemplateFields(project).filter(field => field.property === '网页正文')
  expect(fields.map(field => field.original)).toEqual(['人工改字', 'A & B'])
  const edits = planCourseTemplateFieldEdits(project, new Map([['title', fields[0]!], ['label', fields[1]!]]),
    { title: '人工和 AI', label: 'A < B' })
  expect(edits).toEqual([
    { type: 'data.set', instanceId: 'pageText', path: ['html'], value: html.replace('A &amp; B', 'A &lt; B') },
    { type: 'authoring.set', instanceId: 'pageText', path: ['records', 'intro', 'overrides', 'text'], value: '人工和 AI' },
  ])
  const page = project.rootIds[0]!, slots = inspectCourseRemixSlots(project, page).slots.filter(slot => slot.property === '网页正文')
  expect(slots.map(slot => slot.original)).toEqual(['人工改字', 'A & B'])
  const plan = planCourseStyleRemixEdits(project, page, { [slots[0]!.id]: '新绑定文字', [slots[1]!.id]: 'A < B' })
  const inserted = plan.edits.find(edit => edit.type === 'instance.insert')
  const copy = inserted?.instances.find(item => item.id === plan.instanceIds.get('pageText'))
  expect(copy?.authoring?.records?.intro).toMatchObject({ overrides: { text: '新绑定文字', style: { color: 'blue' } }, binding: { baseline: '原字' } })
  expect(copy?.data).toEqual({ html: html.replace('A &amp; B', 'A &lt; B'), textOverrides: [{ original: '实景', text: '观察实景' }] })
  expect(project.instances.pageText.authoring?.records?.intro?.overrides.text).toBe('人工改字')

  const authoring = structuredClone(project.instances.pageText.authoring!)
  authoring.records!.intro!.overrides.text = '揭晓后的说明'
  project.instances[page]!.container!.presentation = { states: [
    { id: 'solution', title: '揭晓', overrides: { pageText: { authoring } } },
    { id: 'extra', title: '补充', overrides: { pageText: { data: { html: '<p id="intro">原字</p><p>后记</p>' } } } },
  ] }
  const web = inspectCourseRemixSlots(project, page).slots.filter(slot => slot.property === '网页正文')
  expect(web.map(slot => slot.original)).toEqual(['人工改字', 'A & B', '揭晓后的说明', '后记'])
  expect(inspectCourseTemplateFields(project).filter(field => field.property === '网页正文').map(field => field.original))
    .toEqual(web.map(slot => slot.original))
  const updated = planCourseStyleRemixEdits(project, page, { [web[2]!.id]: '新说明' })
  const items = updated.edits.find(edit => edit.type === 'instance.insert')!.instances
  const copiedPage = items.find(item => item.id === updated.createdSurfaceId)!, object = updated.instanceIds.get('pageText')!
  const state = copiedPage.container!.presentation!.states[0]!.overrides[object]!
  expect(state.data).toBeUndefined()
  expect(state.authoring?.records?.intro?.overrides.text).toBe('新说明')
  expect(items.find(item => item.id === object)!.authoring?.records?.intro?.overrides.text).toBe('人工改字')
  expect(authoring.records!.intro!.overrides.text).toBe('揭晓后的说明')
})

async function human(host: DocumentHostService, snapshot: DocumentSnapshot, mutation: DocumentOperation['mutation']) {
  const { documentId, epoch, revision } = snapshot
  const result = await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(),
    actor: 'human', mutation })
  expect(result).toMatchObject({ status: 'applied' })
  return host.internalAPI.read(documentId)
}

async function replaceOnCanvas(host: DocumentHostService, snapshot: DocumentSnapshot, find: string, replacement: string) {
  const { project, resources } = course(snapshot)
  const context = { document: project, target: { documentId: snapshot.documentId, epoch: snapshot.epoch,
    project, editingProject: project, resources, surfaceId: project.rootIds[0]!, activeStateId: null, instanceIds: [], instanceId: null } }
  const preview = createTextReplacePreview(context, { scope: 'course', find, replacement })
  const matches = preview.items.filter(item => item.property === '网页正文' && item.oldValue === find)
  expect(matches).toHaveLength(1)
  const result = applyProductivityPreview(context, preview, [matches[0]!.id])
  if (!result.ok || !result.step) throw new Error(result.ok ? 'Expected a human edit' : result.reason)
  const { type, edits, expected } = result.step
  return human(host, snapshot, { type: 'command', command: { type, edits, expected } })
}

it('remixes a web-only page via observed short references, including a named state, then undoes and reopens it', async () => {
  const project = createBlankCourseProjectV10(), page = project.rootIds[0]!, root = project.instances[page]!
  project.definitions[HTML_PROGRAM_DEFINITION.id] = HTML_PROGRAM_DEFINITION
  project.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
  const html = '<h1>观察</h1><p>甲</p><i>相同</i><p>乙</p><i>相同</i><script>show("观察")</script>'
  const data = { html, css: 'i{color:navy}', modules: { 'app.js': 'export const label="观察"' } }
  project.instances.web = { id: 'web', name: '实验', definitionId: HTML_PROGRAM_DEFINITION.id, data }
  project.instances.locked = { id: 'locked', locked: true, definitionId: WEB_DEFINITION.id, data: { html: '<p>锁定</p>' } }
  project.instances.decoration = { id: 'decoration', definitionId: WEB_DEFINITION.id, data: { html: '<p>全局</p>' } }
  project.global.overlay = ['decoration']
  root.childIds = ['web', 'locked']
  root.container!.presentation = { initialStateId: 'answer', states: [{ id: 'answer', title: '揭晓',
    overrides: { web: { data: { html: '<p>观察</p><b>答案</b>' } } } }] }
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'guoling-remix-text-'))
  const host = new DocumentHostService(path.join(directory, 'session')), runId = randomUUID()
  try {
    const initial = await host.internalAPI.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, '网页.glx')
    const { documentId } = initial
    await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
    const target = await host.tools.issueTarget(runId, documentId, { kind: 'course-surface', surfaceId: page })
    const reply = await host.tools.execute(runId, randomUUID(), { name: 'surface.remix.inspect', input: { target } })
    if (reply.kind !== 'read') throw new Error(JSON.stringify(reply))
    const view = reply.data as { target: string; slots: { id: string; label: string; original: string; property?: string }[] }
    expect(view.slots.map(slot => slot.original)).toEqual(['观察', '甲', '相同', '乙', '相同', '观察', '答案'])
    expect(view.slots.every(slot => /^s\d+$/.test(slot.id) && slot.property === '网页正文' && !('fieldId' in slot) && !('instanceId' in slot))).toBe(true)
    expect(view.slots[4]!.label).toContain('乙')
    expect(view.slots[5]!.label).toContain('揭晓')
    const replacements = { [view.slots[0]!.id]: '记录 <标记> & 出处', [view.slots[4]!.id]: '不同', [view.slots[5]!.id]: '核实' }
    const applied = await host.tools.execute(runId, randomUUID(), { name: 'surface.remix', input: { target: view.target, replacements, title: '独立实验' } })
    expect(applied).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    const changed = await host.internalAPI.read(documentId), next = course(changed).project
    const copy = next.instances[next.rootIds[1]!]!, program = next.instances[copy.childIds![0]!]!
    const state = copy.container!.presentation!.states[0]!
    expect(copy.name).toBe('独立实验')
    expect(state.id).not.toBe('answer')
    expect(copy.container!.presentation!.initialStateId).toBe(state.id)
    expect(state.overrides).toEqual({ [program.id]: { data: { html: '<p>核实</p><b>答案</b>' } } })
    expect(program.data).toEqual({ ...data, html: '<h1>记录 &lt;标记&gt; &amp; 出处</h1><p>甲</p><i>相同</i><p>乙</p><i>不同</i><script>show("观察")</script>' })
    expect(next.instances.web).toEqual(project.instances.web)
    expect(next.instances[page]).toEqual(root)
    expect(changed.undoDepth).toBe(1)
    const undo = await human(host, changed, { type: 'undo' })
    expect(course(undo).project.instances).toEqual(project.instances)
    await human(host, undo, { type: 'redo' })
    const file = path.join(directory, '网页.glx')
    await host.saveToPath(documentId, file)
    const reopened = await new DocumentHostService(path.join(directory, 'cold')).open(file)
    const restored = course(reopened).project
    expect(restored.instances[program.id]).toEqual(program)
    expect(restored.instances[copy.id]!.container!.presentation).toMatchObject(copy.container!.presentation!)
    expect(inspectCourseRemixSlots(restored, copy.id).slots).toEqual(inspectCourseRemixSlots(next, copy.id).slots)
    expect(inspectCourseRemixSlots(restored, page).slots).toEqual(inspectCourseRemixSlots(project, page).slots)
  } finally {
    await host.tools.stop(runId)
    await host.settleSaveObservations()
    await fs.rm(directory, { recursive: true, force: true })
  }
})

it('resolves a short reference by its observed field even if a previous object gains slots, and keeps legacy paths', () => {
  const project = createBlankCourseProjectV10(), page = project.rootIds[0]!
  project.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
  project.definitions[TEXT_DEFINITION.id] = TEXT_DEFINITION
  project.instances.web = { id: 'web', definitionId: WEB_DEFINITION.id, data: { html: '<p>原文</p>' } }
  project.instances.note = { id: 'note', definitionId: TEXT_DEFINITION.id, data: JSON.parse(JSON.stringify(createTextComponentData('原文'))) }
  project.instances[page]!.childIds = ['web', 'note']
  const observed = inspectCourseRemixSlots(project, page).slots
  project.instances.web.data = { html: '<p>原文</p><p>原文</p>' }
  const check = (key: string) => {
    const plan = planCourseStyleRemixEdits(project, page, { [key]: '改写' }, undefined, { observed })
    const inserted = plan.edits.find(edit => edit.type === 'instance.insert')!
    const data = (id: string) => inserted.instances.find(item => item.id === plan.instanceIds.get(id))!.data
    expect(data('note')).toMatchObject({ content: { inlines: [{ text: '改写' }] } })
    expect(data('web')).toEqual(project.instances.web!.data)
  }
  check(observed[1]!.id)
  check('note:["content"]')
  project.instances.note.data = JSON.parse(JSON.stringify(createTextComponentData('人工改动')))
  expect(() => planCourseStyleRemixEdits(project, page, { [observed[1]!.id]: '改写' }, undefined, { observed })).toThrow('已改变')
})

it('shares the live HTML program between find/replace and a two-field agent edit with one undo and a cold reopen', async () => {
  const source = path.resolve('docs/creative-production/editions/2026-12-02/玻璃里的闪电·精修版.glx')
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'guoling-web-text-'))
  const copy = path.join(directory, path.basename(source))
  const host = new DocumentHostService(path.join(directory, 'session'))
  const runId = randomUUID()
  try {
    await fs.copyFile(source, copy)
    const initial = await host.open(copy)
    const expected = structuredClone(course(initial).project)
    const program = expected.instances[expected.global.overlay[0]!]!
    expect(program.definitionId).toBe('guoling.html-program')
    const data = program.data as { html: string }
    const prior = await replaceOnCanvas(host, initial, '玻璃光导的倒角', '观察光导的倒角')
    data.html = data.html.replace('<p>玻璃光导的倒角</p>', '<p>观察光导的倒角</p>')

    const { documentId } = initial
    await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
    const target = await host.tools.issueTarget(runId, documentId, { kind: 'document' })
    const reply = await host.tools.execute(runId, randomUUID(), { name: 'surface.remix.inspect', input: { target, scope: 'course' } })
    if (reply.kind !== 'read') throw new Error(JSON.stringify(reply))
    const view = reply.data as { target: string; fields: { id: string; label?: string; original: string; property?: string }[] }
    const fields = view.fields.filter(field => field.property === '网页正文')
    expect(fields.some(field => field.original === '观察光导的倒角')).toBe(true)
    expect(fields.some(field => field.original.includes('临界角 · 浸润液'))).toBe(false) // script only
    const button = fields.find(field => field.original === '打开实验台')!
    const angles = fields.filter(field => field.original === '临界角')
    expect(angles).toHaveLength(2)
    const wet = angles.filter(field => field.label?.includes('浸润液界面'))
    expect(wet).toHaveLength(1)
    const replacements = { [button.id]: '开启 <实验> & 记录', [wet[0]!.id]: '浸润临界角' }
    const edit = await host.tools.execute(runId, randomUUID(), { name: 'course.productivity',
      input: { target: view.target, request: { kind: 'fields', scope: 'course', replacements } } })
    expect(edit).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    const changed = await host.internalAPI.read(documentId)
    expect(changed.undoDepth).toBe(prior.undoDepth + 1)
    const undo = await human(host, changed, { type: 'undo' })
    expect(course(undo).project.instances[program.id]!.data).toEqual(data)
    const redo = await human(host, undo, { type: 'redo' })
    data.html = data.html.replace('>打开实验台 <span>', '>开启 &lt;实验&gt; &amp; 记录 <span>')
      .replace('<p>临界角 <strong>78.5°', '<p>浸润临界角 <strong>78.5°')
    expect(course(redo).project.instances[program.id]!.data).toEqual(data)

    const takeover = await replaceOnCanvas(host, redo, '开启 <实验> & 记录', '开始记录')
    data.html = data.html.replace('>开启 &lt;实验&gt; &amp; 记录 <span>', '>开始记录 <span>')
    const saved = await host.saveToPath(documentId)
    expect(saved.undoDepth).toBe(takeover.undoDepth)
    expected.revision = course(saved).project.revision
    const cold = new DocumentHostService(path.join(directory, 'cold'))
    const reopened = await cold.open(copy)
    expect(reopened.dirty).toBe(false)
    // Includes the other angle label, script, styles, resources' references and all unrelated objects.
    expect(course(reopened).project).toEqual(expected)
  } finally {
    await host.tools.stop(runId)
    await host.settleSaveObservations()
    await fs.rm(directory, { recursive: true, force: true })
  }
}, 30_000)
