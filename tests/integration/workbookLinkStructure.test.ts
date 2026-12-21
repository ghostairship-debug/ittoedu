// @vitest-environment node
import { expect, it } from 'vitest'
import { authoringAssetIds, rebindAuthoringAssets } from '../../src/core/components/library/references'
import { planWebTextField } from '../../src/core/course/webWorkbookFields'
import type { ComponentAuthorSpot } from '../../src/shared/contracts/component-platform/runtime'
import { patchHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { standaloneProgramHtml } from '../../src/renderer/composition/programOriginal'
import { projectWorkbookRuntime, workbookReadings } from '../../src/shared/workbench/workbookRuntime'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { embeddedOfficeSource, planOfficeInsertion, type OfficeRenderer } from '../../src/core/course/embeddedOffice'
import { planOfficeField } from '../../src/core/course/embeddedOfficeFields'
import { embeddedSource, planEmbeddedWorkbookEdit, planProgramCell, planWorkbookBinding, planWorkbookInsertion, planWorkbookLink, planWorkbookUnbinding } from '../../src/core/course/embeddedWorkbook'
import { WorkspaceViewConflict } from '../../src/core/course/embeddedSourceLink'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { prepareWorkspaceLink } from '../../src/core/projectFiles/componentPlatform/workspaceOriginal'
import { projectEmbeddedOffice as embeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { projectEmbeddedWorkbook as run } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import type { ComponentEdit } from '../../src/shared/contracts/component-platform/operations'
import type { DocumentModel } from '../../src/shared/workbench/document'
import type { WorkbookStructureCommand } from '../../src/shared/workbench/workbookStructure'

type Course = Extract<DocumentModel, { kind: 'course-v10' }>
const renderOffice: OfficeRenderer = async ({ inspection }) => inspection.format === 'docx' ? inspection.paragraphs[0].text : ''
const unused = async () => { throw new Error('unexpected document access') }

async function linkedNotice() {
  const path = '报名.xlsx', sheet = '报名', driver = new CourseV10Driver()
  const [initial, word] = await Promise.all([
    applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
      sheets: [{ name: sheet, rows: [['班级', '计划', '实报'], ['甲', 28, 21], ['乙', 32, 25]] }] }),
    applyOfficeContent(undefined, { operation: 'create', format: 'docx', blocks: [{ type: 'paragraph', text: '乙班 25 人' }] }),
  ])
  const version = resourceContentSha256(initial.bytes)
  const project = createBlankCourseProjectV10(), page = project.rootIds[0]
  let model: Course = { kind: 'course-v10', project, resources: { assets: {}, components: {} } }
  function apply(edits: ComponentEdit[]) {
    model = driver.apply(model, captureComponentOperation(model.project, edits)) as Course
  }
  const view = await planWorkbookInsertion(model, page, { bytes: initial.bytes, range: 'A3:C3',
    workspaceLink: { path, mode: 'manual', version } }, run)
  apply(view.edits)
  const instanceId = view.instanceId, assetId = embeddedSource(model, instanceId).id
  model.project.instances.reader = { id: 'reader', definitionId: WEB_DEFINITION.id, data: { html: '<p>实报</p>' } }
  model.project.instances[page].childIds!.push('reader')
  apply(await planWorkbookBinding(model, instanceId, 'reader', { sheet }, ['C3'], run))
  const notice = await embeddedOffice({ id: 'notice', format: 'docx', bytes: word.bytes })
  const doc = await planOfficeInsertion(model, page, {}, notice, renderOffice)
  apply(doc.edits)
  const office = { embeddedOffice, renderOffice }, wordId = embeddedOfficeSource(model, doc.instanceId).id
  apply(await planOfficeField(model, doc.instanceId, { type: 'bind', assetId, sheet, cell: 'C3',
    paragraphId: notice.fieldInfo!.paragraphs[0].id, start: 3, text: '25' }, notice.binding.fileVersion, version, run, office))

  return { path, sheet, driver, initial, version, model, instanceId, assetId, wordId, doc, office }
}

it('keeps the linked notice and web reading until the author chooses the moved heading or the original address', async () => {
  const { sheet, driver, model, instanceId, assetId, wordId, doc, office } = await linkedNotice()
  const book = async (value: number) => (await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: sheet, rows: [['班级', '实报', '计划'], ['甲', 21, 28], ['乙', value, 32]] }] })).bytes
  const refresh = (bytes: Uint8Array, confirmView?: string, base = model) => planWorkbookLink(base, instanceId,
    { action: 'refresh', bytes, version: resourceContentSha256(bytes), confirmView }, run, office)
  const read = (base: Course, edits: ComponentEdit[]) => driver.apply(base, captureComponentOperation(base.project, edits)) as Course
  const check = (base: Course, cell: string, value: number) => {
    const { assets, instances } = base.project
    expect(Object.values(assets[wordId].officeCells!)).toEqual([{ assetId, sheet, cell }])
    expect(instances[doc.instanceId].data).toMatchObject({ html: '乙班 ' + value + ' 人' })
    const reader = instances.reader.authoring!.workbookProgram!
    expect(reader.read).toEqual([cell])
    expect(JSON.parse(reader.values).cells).toEqual({ C3: value })
    expect(instances[instanceId].authoring?.workbook?.range).toBe('A3:C3')
  }
  const swapped = await book(25), later = await book(26)
  const review = await refresh(swapped).catch((error: unknown) => error)
  if (!(review instanceof WorkspaceViewConflict)) throw new Error('换列后未指出受影响的引用')
  expect(review.message).toMatch(/C3.*实报.*B3.*计划/)
  check(model, 'C3', 25)
  await expect(refresh(later, review.version)).rejects.toThrow(WorkspaceViewConflict)
  const fixed = read(model, await refresh(swapped, 'address:' + review.version))
  check(fixed, 'C3', 32)
  expect(fixed.project.assets[assetId].workbookMoves).toBeUndefined()
  const moved = read(model, await refresh(swapped, review.version))
  const cold = driver.load(driver.serialize(moved)) as Course
  check(cold, 'B3', 25)
  const current = { sheet, cell: 'B3', assetId }
  const fromMoved = await planProgramCell(cold, 'reader', current, resourceContentSha256(swapped), run)
  expect(fromMoved.reading).toEqual({ sheet, cell: 'C3' })
  expect(fromMoved.value).toBe(25)
  check(read(cold, await refresh(later, undefined, cold)), 'B3', 26)
})

it('moves GLX readers once across saved workbook edits, even when the old sheet name and cell are reused', async () => {
  const { path, sheet, driver, initial, version, model, instanceId, assetId, wordId, doc, office } = await linkedNotice()
  const structure: WorkbookStructureCommand[] = [
    { type: 'insertRows', sheet, index: 2, count: 1 }, { type: 'sheetRename', sheet, name: '本期' }, { type: 'sheetAdd', name: sheet },
  ]
  const { bytes } = await applyOfficeContent(initial.bytes, { operation: 'edit', format: 'xlsx', edits: [
    ...structure, { sheet: '本期', cell: 'C4', value: 27 }, { sheet, cell: 'C3', value: 99 },
  ] })
  const saved = { bytes, version: resourceContentSha256(bytes), path, name: path }
  const plan = await prepareWorkspaceLink(model, { kind: 'asset', path, binding: { kind: 'asset', assetId },
    original: { kind: 'workbook', instanceId } }, { action: 'refresh' }, async request => {
    expect(request).toEqual({ action: 'read', path, workbookFrom: [version] })
    return { ...saved, workbookChanges: { [version]: structure } }
  }, { ...office, document: unused, apply: unused, source: unused,
    embeddedWorkbook: request => { expect(request.content).toBeUndefined(); return run(request) } })
  const identity = { documentId: 'spring', epoch: 'one' }
  const session = await DocumentSession.create({ ...identity, model, binding: { kind: 'untitled', suggestedName: '活动.glx' } },
    driver, { async append() {}, async save() { throw new Error('unused') } })
  await session.execute({ ...identity, actor: 'human', operationId: 'link', baseRevision: 0,
    mutation: { type: 'command', command: captureComponentOperation(model.project, plan.edits) } })
  const { assets, instances } = (session.read().model as Course).project
  expect(assets[assetId].workspaceLink?.version).toBe(saved.version)
  expect(instances[instanceId].authoring?.workbook).toMatchObject({ sheet: '本期', range: 'A4:C4' })
  expect(instances[instanceId].data).toMatchObject({ html: expect.stringContaining('data-cell="C4">27') })
  const reader = instances.reader.authoring!.workbookProgram!
  expect(reader).toMatchObject({ sheet: '本期', read: ['C4'], aliases: { C4: 'C3' } })
  expect(JSON.parse(reader.values)).toEqual({ name: '本期', originalName: sheet, cells: { C3: 27 } })
  expect(Object.values(assets[wordId].officeCells!)).toEqual([{ assetId, sheet: '本期', cell: 'C4' }])
  expect(instances[doc.instanceId].data).toMatchObject({ html: '乙班 27 人' })
  await session.execute({ ...identity, actor: 'human', operationId: 'undo', baseRevision: 1, mutation: { type: 'undo' } })
  const restored = (session.read().model as Course).project
  expect(restored.assets[assetId].workspaceLink?.version).toBe(version)
  expect(restored.instances[instanceId].authoring?.workbook?.range).toBe('A3:C3')
  expect(restored.instances[doc.instanceId].data).toMatchObject({ html: '乙班 25 人' })
  expect(JSON.parse(restored.instances.reader.authoring!.workbookProgram!.values).cells).toEqual({ C3: 25 })

  const refresh = (changes: WorkbookStructureCommand[] | null) => planWorkbookLink(model, instanceId, {
    action: 'refresh', ...saved, workbookChanges: { [version]: changes },
  }, run, office)
  await expect(refresh(null)).rejects.toThrow('结构修改记录不完整')
  await expect(refresh([{ type: 'sheetDelete', sheet }, { type: 'sheetAdd', name: sheet }])).rejects.toThrow('C3')
  await expect(refresh([{ type: 'deleteRows', sheet, index: 3, count: 1 }])).rejects.toThrow('C3')
})

it('keeps capacity with its named row even when the old addresses happen to keep both numbers', async () => {
  const sheet = '场次', path = '活动.xlsx', driver = new CourseV10Driver()
  const book = (rows: (string | number)[][]) => applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: sheet, rows: [['入口', '容量', '实报', '同行人数'], ...rows] }] })
  const old = await book([['东', 19, 17, 2], ['西', 16, 13]])
  const incoming = await book([['西', 19, 15, 2], ['东', 16, 15]])
  const project = createBlankCourseProjectV10(), page = project.rootIds[0]
  let model: Course = { kind: 'course-v10', project, resources: { assets: {}, components: {} } }
  const apply = (edits: ComponentEdit[]) => driver.apply(model, captureComponentOperation(model.project, edits)) as Course
  const view = await planWorkbookInsertion(model, page, { bytes: old.bytes, range: 'A1:D3',
    workspaceLink: { path, mode: 'manual', version: resourceContentSha256(old.bytes) } }, run)
  model = apply(view.edits)
  model.project.instances.reader = { id: 'reader', definitionId: WEB_DEFINITION.id, data: { html: '<p>容量</p>' } }
  model.project.instances[page].childIds!.push('reader')
  model = apply(await planWorkbookBinding(model, view.instanceId, 'reader', { sheet }, ['B2', 'B3', 'D2'], run))
  const refresh = (confirmView?: string) => planWorkbookLink(model, view.instanceId,
    { action: 'refresh', bytes: incoming.bytes, version: resourceContentSha256(incoming.bytes), confirmView }, run)
  const review = await refresh().then(() => undefined, (error: unknown) => error)
  if (!(review instanceof WorkspaceViewConflict)) throw new Error('缺少调序确认')
  const program = async (choice: string) => apply(await refresh(choice)).project.instances.reader.authoring!.workbookProgram!
  const moved = await program(review.version)
  expect(moved.read).toEqual(['B3', 'B2', 'D2'])
  expect(JSON.parse(moved.values).cells).toEqual({ B2: 16, B3: 19, D2: 2 })
  expect(JSON.parse((await program('address:' + review.version)).values).cells).toEqual({ B2: 19, B3: 16, D2: 2 })
})

it('checks row identity on the other sheet read by a program, keeping the primary sheet independent', async () => {
  const book = (rows: (string | number)[][]) => applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: '概况', rows: [['票价', 20]] }, { name: '分场', rows }] })
  const old = await book([['早场', 18], ['晚场', 12]])
  const incoming = await book([['晚场', 13], ['早场', 19]])
  const driver = new CourseV10Driver(), project = createBlankCourseProjectV10(), page = project.rootIds[0]
  let model: Course = { kind: 'course-v10', project, resources: { assets: {}, components: {} } }
  const apply = (edits: ComponentEdit[]) => driver.apply(model, captureComponentOperation(model.project, edits)) as Course
  const view = await planWorkbookInsertion(model, page, { bytes: old.bytes, range: 'A1:B1' }, run)
  model = apply(view.edits)
  model.project.instances.reader = { id: 'reader', definitionId: WEB_DEFINITION.id, data: { html: '<p>早场</p>' } }
  model.project.instances[page].childIds!.push('reader')
  model = apply(await planWorkbookBinding(model, view.instanceId, 'reader', { sheet: '概况' }, ['B1', '分场!B1'], run))
  const link = (confirmView?: string) => planWorkbookLink(model, view.instanceId,
    { action: 'link', path: '场次.xlsx', mode: 'live', bytes: incoming.bytes, confirmView }, run)
  const review = await link().then(() => undefined, (error: unknown) => error)
  if (!(review instanceof WorkspaceViewConflict)) throw new Error('跨表读取未识别分场换行')
  const moved = apply(await link(review.version)).project.instances.reader.authoring!.workbookProgram!
  expect(moved.read).toEqual(['B1', '分场!B2'])
  expect(JSON.parse(moved.values)).toMatchObject({ cells: { B1: 20 }, additional: [{ name: '分场', cells: { B1: 19 } }] })
})

it('keeps the linked version on a newly ambiguous record unless this exact revision is read by address', async () => {
  const sheet = '入口', driver = new CourseV10Driver()
  const book = (rows: (string | number)[][]) => applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: sheet, rows }] })
  const old = await book([['东门', 19], ['西门', 16]])
  const back = await book([['西门', 16], ['西门', 19]])
  const changed = await book([['西门', 15], ['西门', 19]])
  const project = createBlankCourseProjectV10(), page = project.rootIds[0]
  let model: Course = { kind: 'course-v10', project, resources: { assets: {}, components: {} } }
  const apply = (edits: ComponentEdit[]) => driver.apply(model, captureComponentOperation(model.project, edits)) as Course
  const view = await planWorkbookInsertion(model, page, { bytes: old.bytes, range: 'A1:B2',
    workspaceLink: { path: '日程.xlsx', mode: 'live', version: resourceContentSha256(old.bytes) } }, run)
  model = apply(view.edits)
  const refresh = (bytes: Uint8Array, confirmView?: string) => planWorkbookLink(model, view.instanceId,
    { action: 'refresh', bytes, version: resourceContentSha256(bytes), confirmView }, run)
  // A plain table is intentionally positional.
  expect((await refresh(back.bytes)).some(edit => edit.type === 'asset.replace')).toBe(true)
  model.project.instances.reader = { id: 'reader', definitionId: WEB_DEFINITION.id, data: { html: '<p>东门</p>' } }
  model.project.instances[page].childIds!.push('reader')
  model = apply(await planWorkbookBinding(model, view.instanceId, 'reader', { sheet }, ['B1'], run))
  const capacity = (draft: Course) => JSON.parse(draft.project.instances.reader.authoring!.workbookProgram!.values).cells.B1
  const oneLeft = await book([['西门', 16]])
  await expect(refresh(oneLeft.bytes)).rejects.toThrow(/东门.*B1.*换行/)
  const renameOnly = await book([['西门', 19], ['西门', 16]])
  await expect(refresh(renameOnly.bytes)).rejects.toThrow(/东门.*B1.*重名/)
  model = driver.load(driver.serialize(model)) as Course
  const renamedMove = await book([['西门', 16], ['东门新址', 19]])
  await expect(refresh(renamedMove.bytes)).rejects.toThrow(/东门.*B1.*换行/)
  const review = await refresh(back.bytes).catch((error: unknown) => error)
  if (!(review instanceof WorkspaceViewConflict)) throw new Error('应当保留原稿并指出重名读数')
  expect(review.message).toContain('东门')
  expect(review.message).toContain('B1')
  expect(review.version).toMatch(/^address:rows:/)
  expect(capacity(model)).toBe(19)
  await expect(refresh(changed.bytes, review.version)).rejects.toThrow(WorkspaceViewConflict)
  expect(capacity(apply(await refresh(back.bytes, review.version)))).toBe(16)
})

it('keeps a chosen caption separate from the program, the source HTML and a second identical value', async () => {
  const { sheet, driver, model, instanceId, assetId, version, office } = await linkedNotice()
  const name = 'caption', baseline = '乙班实报 25 人'
  const html = '<p id="current">' + baseline + '</p><p>上期实报 25 人</p>'
  model.project.instances[name] = { id: name, definitionId: WEB_DEFINITION.id, data: { html } }
  model.project.instances[model.project.rootIds[0]].childIds!.push(name)
  const spot: ComponentAuthorSpot = { kind: 'text', instanceId: name, id: 'current', authorKey: 'current', mountGeneration: 1,
    localBounds: { width: 300, height: 40, transform: [1, 0, 0, 1, 0, 0] }, bindingStatus: 'bound', initialValue: baseline,
    binding: { kind: 'dom', path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0, attributes: { id: 'current' } }],
      baseline, textIndex: 0 } }
  const bind = { type: 'bind' as const, start: 5, text: '25', assetId, sheet, cell: 'C3' }
  await expect(planWebTextField(model, spot, bind, run, 'old')).rejects.toThrow('工作簿已改变')
  const apply = (base: Course, edits: ComponentEdit[]) => driver.apply(base, captureComponentOperation(base.project, edits)) as Course
  const bound = apply(model, await planWebTextField(model, spot, bind, run, version))
  const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: sheet, rows: [['班级', '实报', '计划'], ['甲', 21, 28], ['乙', 27, 32]] }] })
  const refresh = async (base: Course, report?: (message: string) => void) => {
    const input = { action: 'refresh' as const, bytes, version: resourceContentSha256(bytes) }
    const review = await planWorkbookLink(base, instanceId, input, run, office).catch((error: unknown) => error)
    if (!(review instanceof WorkspaceViewConflict)) throw new Error('应先说明实报列的位置变化')
    return planWorkbookLink(base, instanceId, { ...input, confirmView: review.version }, run, office, report)
  }
  const cold = driver.load(driver.serialize(apply(bound, await refresh(bound)))) as Course
  const caption = cold.project.instances[name], authoring = caption.authoring!
  expect(caption.data).toEqual({ html })
  expect(authoring.workbookProgram).toBeUndefined()
  expect(authoring.records!.current).toMatchObject({ overrides: { text: '乙班实报 27 人' }, workbookField: { sheet, cell: 'B3' } })
  expect(authoringAssetIds(authoring)).toEqual([assetId])
  const copy = rebindAuthoringAssets(authoring, { assets: new Map([[assetId, 'copy']]), instances: new Map(),
    definitions: new Map(), components: new Map(), surfaces: new Map() })
  expect(authoringAssetIds(copy)).toEqual(['copy'])
  expect(projectWorkbookRuntime(caption).authoring?.records?.current.workbookField).toBeUndefined()
  expect(patchHtmlAuthoringRecords(html, authoring.records!)).not.toContain(assetId)
  expect(authoring.records!.current.workbookField?.assetId).toBe(assetId)
  const detached = apply(cold, await planWebTextField(cold, { ...spot, initialValue: '乙班实报 27 人' }, { type: 'unlink' }, run))
  const local = detached.project.instances[name].authoring!
  expect(authoringAssetIds(local)).toEqual([])
  expect(local.records!.current.overrides.text).toBe('乙班实报 27 人')

  const text = '乙班实报 31 人，计划 25 人'
  const manual = apply(bound, [{ type: 'authoring.set', instanceId: name, path: ['records', 'current', 'overrides', 'text'], value: text }])
  const messages: string[] = []
  const latest = apply(manual, await refresh(manual, message => messages.push(message))).project.instances
  expect(messages.join()).toMatch(/B3.*已手改/)
  expect(latest.caption.authoring?.records?.current).toMatchObject({ workbookField: { cell: 'B3' }, overrides: { text } })
  expect(latest.reader.authoring?.workbookProgram?.read).toEqual(['B3'])
})

it('adds one reading without replacing other live cells or a frozen sheet with the same name', async () => {
  const { sheet, driver, model, assetId, version } = await linkedNotice()
  const cell = { sheet, cell: 'B3', assetId }
  const apply = (edits: ComponentEdit[]) => driver.apply(model, captureComponentOperation(model.project, edits)) as Course
  await expect(planProgramCell(model, 'reader', cell, 'stale', run)).rejects.toThrow('工作簿已改变')
  const extra = await planProgramCell(model, 'reader', cell, version, run)
  const live = apply(extra.edits).project.instances.reader.authoring!.workbookProgram!
  expect(live.read).toEqual(['C3', 'B3'])
  expect(JSON.parse(live.values).cells).toEqual({ C3: 25, B3: 32 })
  const frozen = apply(planWorkbookUnbinding(model, { assetId }, 'reader'))
  expect(JSON.parse(frozen.project.instances.reader.authoring!.workbookSnapshot!).cells).toEqual({ C3: 25 })
  await expect(planProgramCell(frozen, 'reader', cell, version, run)).rejects.toThrow(/快照/)
})

it('saves a partially filled batch, distinguishes a linked number from a nullable API read, and resumes at zero', async () => {
  const { model, driver, sheet, doc, instanceId, assetId, office } = await linkedNotice()
  const apply = (base: Course, edits: ComponentEdit[]) => driver.apply(base, captureComponentOperation(base.project, edits)) as Course
  const update = (base: Course, value: number | null) => planEmbeddedWorkbookEdit(base, instanceId,
    { format: 'xlsx', edits: [{ sheet, cell: 'C2', value: 22 }, { sheet, cell: 'C3', value }] }, run, undefined, office)
  const initial = await update(model, null)
  const raw = apply(model, initial.edits).project.instances.reader
  expect(JSON.parse(workbookReadings(raw.authoring)!)).toEqual({ name: sheet, cells: { C3: null } })
  const html = '<script>const count = window.workbook ? window.workbook.sheet("报名").cell("$c$3") : 25; show(32-count)</script>'
  model.project.instances.reader.data = { html }
  const blank = await update(model, null)
  expect(blank.snapshot.inspection.sheets[0].cells.find(item => item.cell === 'C2')?.value).toBe(22)
  expect(blank.notices).toContainEqual(expect.stringMatching(/报名!C3.*待填/))
  const cold = driver.load(driver.serialize(apply(model, blank.edits))) as Course
  expect(cold.project.instances[doc.instanceId].data).toEqual({ html: '乙班 待填 人' })
  const page = cold.project.instances.reader
  expect(page.data).toEqual({ html })
  expect(JSON.parse(page.authoring!.workbookProgram!.values)).toMatchObject({ pending: { C3: 25 } })
  expect(projectWorkbookRuntime(page).data).toMatchObject({ html: expect.stringContaining('数字待填') })
  const manual = { ...page, data: { html: '<script>show(window.workbook.sheet("报名").cell("C3") ?? "待核")</script>' } }
  const revised = projectWorkbookRuntime(manual).data
  expect(revised).toMatchObject({ html: expect.stringContaining('?? "待核"') })
  expect(JSON.stringify(revised)).not.toContain('pending')
  const single = await standaloneProgramHtml(cold, 'reader')
  expect(single.html).toContain('数字待填')
  expect(single.html).not.toContain('show(32-count)')
  await expect(planProgramCell(cold, 'reader', { sheet, cell: 'C3', assetId },
    cold.project.assets[assetId].workbookVersion!, run)).rejects.toThrow('有内容')
  const filled = apply(cold, (await update(cold, 0)).edits)
  expect(filled.project.instances[doc.instanceId].data).toEqual({ html: '乙班 0 人' })
  expect(JSON.parse(filled.project.instances.reader.authoring!.workbookProgram!.values)).toEqual({ name: sheet, cells: { C3: 0 } })
  expect((await standaloneProgramHtml(filled, 'reader')).html).toContain('show(32-count)')
})
