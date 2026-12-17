import { afterEach, expect, it, vi } from 'vitest'
import { fireEvent, waitFor } from '@testing-library/dom'
import { chartRuntimeImplementation } from '../../src/components/chart/runtime'
import { parseTableData } from '../../src/components/table/data'
import { editTableData } from '../../src/components/table/edit'
import { tableRuntimeImplementation } from '../../src/components/table/runtime'
import { textRuntimeImplementation } from '../../src/components/text/runtime'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { planCourseElementInsertion } from '../../src/core/course/courseElementInsertPlan'
import { componentTableDataEdits } from '../../src/core/course/componentDataEdits'
import { createCourseProjectV10Archive, openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { planTableLinkInsertion } from '../../src/core/course/insertTableLink'
import { applyValidatedComponentOperation, captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { buildPublishedCourseV4 } from '../../src/core/publish/componentPlatform/buildPublishedCourseV3'
import { compileCoursePlayback } from '../../src/core/publish/componentPlatform/compileCoursePlayback'
import { mountCompiledCourse } from '../../src/player/componentPlatform/compiledPlayer'
import { ComponentRuntimeWorld } from '../../src/player/components/ComponentRuntimeWorld'
import type { ComponentEdit } from '../../src/shared/contracts/component-platform'

afterEach(() => { vi.restoreAllMocks() })

function trialProject(readerLabel?: string) {
  let project = createBlankCourseProjectV10()
  const surfaceId = project.rootIds[0]
  const insert = (plan: { edits: ComponentEdit[]; instanceIds: string[] }) => {
    project = applyValidatedComponentOperation(project, captureComponentOperation(project, plan.edits))
    return plan.instanceIds[0]
  }
  const tableId = insert(planCourseElementInsertion(project, { surfaceId, kind: 'table', options: {
    table: { headerRowCount: 1, rows: [['班级', '暂缓'], ['甲班', '90.0%'], ['乙班', '57.5%'], ['合计', '68.3%']] },
    tableTrial: { readerLabel, coordinates: { rows: [1, 2, 3, 4], columns: [8, 9] },
      series: { input: 'C3', original: 23, minimum: 23, maximum: 24, cells: [
        { cell: 'I1', values: ['暂缓', '成行'] }, { cell: 'I2', values: ['90.0%', '90.0%'] },
        { cell: 'I3', values: ['57.5%', '60.0%'] }, { cell: 'I4', values: ['68.3%', '70.0%'] },
        { cell: 'J1', values: ['未选中', '外部内容'] },
      ] } },
  } }))
  const table = parseTableData(project.instances[tableId].data)
  const chart = insert(planTableLinkInsertion(project, surfaceId, tableId, { kind: 'chart',
    categoryColumnId: table.columns[0].id, valueColumnId: table.columns[1].id }))
  const readout = (index: number) => insert(planTableLinkInsertion(project, surfaceId, tableId, {
    kind: 'readout', cellId: table.rows[index].cells[1].id,
  }))
  const decision = readout(0), percent = readout(3)
  return { project, tableId, chart, decision, percent }
}

function read(root: HTMLElement, ids: ReturnType<typeof trialProject>) {
  const box = (id: string) => root.querySelector<HTMLElement>('[data-component-instance-id="' + id + '"]')!
  return {
    select: () => box(ids.tableId).querySelector('select')!,
    reset: () => box(ids.tableId).querySelector('button')!,
    async check(next: boolean) {
      await waitFor(() => {
        const summary = next ? '70.0%' : '68.3%', decision = next ? '成行' : '暂缓'
        expect(box(ids.tableId)).toHaveTextContent(summary)
        expect(box(ids.tableId)).toHaveTextContent(decision)
        expect(box(ids.decision)).toHaveTextContent(decision)
        expect(box(ids.percent)).toHaveTextContent(summary)
        expect(box(ids.chart).querySelectorAll('[data-chart-data-label]')[2]).toHaveTextContent(next ? '70' : '68.3')
      })
    },
  }
}

it('keeps reader inputs out of the author model and resets the whole linked set together', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  const ids = trialProject('乙班报名人数'), before = structuredClone(ids.project)
  const world = new ComponentRuntimeWorld('trial', { mode: 'edit', authoring: false, builtins: new Map([
    ['guoling.table', tableRuntimeImplementation], ['guoling.chart', chartRuntimeImplementation], ['guoling.text', textRuntimeImplementation],
  ]) })
  const root = document.createElement('main')
  document.body.append(root)
  try {
    for (const id of [ids.tableId, ids.chart, ids.percent, ids.decision]) {
      const host = document.createElement('div')
      root.append(host); world.bind(id, host)
    }
    await world.sync(ids.project, { assets: {}, components: {} })
    const view = read(root, ids)
    expect(view.select()).toBeDisabled()
    world.setPlaying(true)
    await view.check(false)
    const control = view.select()
    fireEvent.change(control, { target: { value: '24' } })
    await view.check(true)
    expect(view.select()).toBe(control)
    expect(ids.project).toEqual(before)
    world.setPlaying(false)
    await view.check(false)
    world.setPlaying(true)
    await view.check(true)
    await world.resetPlayback(true)
    await view.check(false)
    expect(ids.project).toEqual(before)
  } finally { await world.dispose(); root.remove() }
})

it('keeps unshared trial scenarios private and publishes only opted-in visible cell series', async () => {
  for (const label of [undefined, '读者输入']) {
    const { project, tableId } = trialProject(label)
    const { payload } = await buildPublishedCourseV4({ project, assetBytes: {} })
    const trial = parseTableData(payload.instances[tableId].data).trial
    if (label) expect(trial?.readerLabel).toBe(label)
    else expect(trial).toBeUndefined()
    expect(JSON.stringify(payload)).not.toMatch(/未选中|外部内容/)
  }
})

it('keeps an opted-in blank with its cell identity and reader response with this playback only', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  const { project, tableId } = trialProject('乙班报名人数')
  const surfaceId = project.rootIds[0], target = { surfaceId, instanceId: tableId }
  let current = project
  const table = () => parseTableData(current.instances[tableId].data)
  const change = (edit: Parameters<typeof editTableData>[1]) => {
    const edits = componentTableDataEdits(current, target, edit)
    current = applyValidatedComponentOperation(current, captureComponentOperation(current, edits))
  }
  expect(() => change({ kind: 'reader-fill', cellId: table().rows[1].cells[1].id, enabled: true })).toThrow('空白正文格')
  change({ kind: 'insert-row', referenceRowId: table().rows[3].id, position: 'after' })
  const cellId = table().rows[4].cells[1].id
  const merged = editTableData(table(), { kind: 'merge', region: {
    rowIds: [table().rows[4].id], columnIds: table().columns.map(column => column.id),
  } })
  expect(() => editTableData(merged, { kind: 'reader-fill', cellId, enabled: true })).toThrow('左上角')
  change({ kind: 'reader-fill', cellId, enabled: true })
  change({ kind: 'insert-row', referenceRowId: table().rows[4].id, position: 'before' })
  expect(table().rows[5].cells[1]).toMatchObject({ id: cellId, readerFill: true })
  const reopened = openCourseProjectV10Archive(createCourseProjectV10Archive({
    project: current, resources: { assets: {}, components: {} },
  }))
  change({ kind: 'reader-fill', cellId, enabled: false })
  expect(table().rows[5].cells[1].readerFill).toBeUndefined()
  const root = document.createElement('main')
  document.body.append(root)
  const world = new ComponentRuntimeWorld('fill', { mode: 'edit', authoring: false, builtins: new Map([
    ['guoling.table', tableRuntimeImplementation], ['guoling.chart', chartRuntimeImplementation], ['guoling.text', textRuntimeImplementation],
  ]) })
  const input = () => root.querySelector('textarea')!
  try {
    world.bind(tableId, root)
    await world.sync(reopened.project, reopened.resources)
    expect(root.querySelectorAll('textarea')).toHaveLength(1)
    expect(input()).not.toBeVisible()
    world.setPlaying(true)
    expect(input()).toBeVisible()
    fireEvent.input(input(), { target: { value: '可以成行\n说明原因' } })
    fireEvent.change(root.querySelector('select')!, { target: { value: '24' } })
    await waitFor(() => expect(root).toHaveTextContent('70.0%'))
    expect(input()).toHaveValue('可以成行\n说明原因')
    expect(JSON.stringify(reopened.project)).not.toContain('可以成行')
    await world.resetPlayback(true)
    expect(input()).toHaveValue('')
  } finally { await world.dispose(); root.remove() }
})

it('retains live linked text and chart in a compiled player with reader reset', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  const ids = trialProject('乙班报名人数')
  const { payload } = await buildPublishedCourseV4({ project: ids.project, assetBytes: {} })
  const artifact = await compileCoursePlayback(payload, { document, renderBuiltin: async () => '' })
  expect(artifact.staticViews[ids.decision]).toBeUndefined()
  const root = document.createElement('main')
  document.body.append(root)
  const player = await mountCompiledCourse(artifact, root, { keyboardNavigation: false })
  try {
    const view = read(root, ids)
    await view.check(false)
    expect(view.select()).toBeEnabled()
    fireEvent.change(view.select(), { target: { value: '24' } })
    await view.check(true)
    fireEvent.click(view.reset())
    await view.check(false)
    expect(parseTableData(payload.instances[ids.tableId].data).trial?.value).toBe(23)
  } finally { await player.dispose(); root.remove() }
}, 20000)
