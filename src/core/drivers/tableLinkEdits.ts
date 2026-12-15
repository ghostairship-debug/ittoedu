import { equalComponentValue } from '../../shared/componentValue'
import type { ComponentEdit } from '../../shared/contracts/component-platform/operations'
import { componentContainerForInstance, componentDefinitionBuiltinKey, type ComponentInstance, type ComponentPresentation,
  type ComponentTableLink, type CourseProjectV10, type JsonValue } from '../../shared/contracts/component-platform/project'
import { resolveTableLinkData } from '../course/tableLinks'

/** Plan against the final data of this batch. The normal component writer owns all
 * resulting edits, including locks, history, conflict checks and state overrides. */
export function planTableLinkEdits(project: CourseProjectV10, structure: CourseProjectV10, edits: ComponentEdit[], paths: string[][],
  writeField: (root: unknown, path: string[], value: JsonValue) => void): ComponentEdit[] {
  const links = new Map<string, ComponentTableLink | null>()
  const dataEdits = new Map<string, Extract<ComponentEdit, { type: 'data.set' }>[]>()
  const presentations = new Map<string, ComponentPresentation | null>()
  const definitions = new Map<string, string | undefined>()
  for (const edit of edits) {
    if (edit.type === 'data.set') {
      const list = dataEdits.get(edit.instanceId) ?? []
      list.push(edit)
      dataEdits.set(edit.instanceId, list)
    } else if (edit.type === 'instance.patch' && edit.patch.tableLink !== undefined) links.set(edit.instanceId, edit.patch.tableLink)
    else if (edit.type === 'surface.presentation.set') presentations.set(edit.surfaceId, edit.presentation)
    else if (edit.type === 'container.patch' && edit.patch.presentation !== undefined) presentations.set(edit.instanceId, edit.patch.presentation)
    else if (edit.type === 'definition.set') definitions.set(edit.definition.id, componentDefinitionBuiltinKey(edit.definition))
  }
  if (structure === project && !links.size && !dataEdits.size && !presentations.size && !definitions.size) return []
  const key = (instance: ComponentInstance) => definitions.has(instance.definitionId)
    ? definitions.get(instance.definitionId) : componentDefinitionBuiltinKey(structure.definitions[instance.definitionId])
  const updated = new Map<string, JsonValue>()
  const dataOf = (instance: ComponentInstance) => {
    const changes = dataEdits.get(instance.id)
    if (!changes) return instance.data
    if (updated.has(instance.id)) return updated.get(instance.id)!
    let data = instance.data
    for (const edit of changes) {
      if (!edit.path.length) data = structuredClone(edit.value)
      else {
        if (data === instance.data) data = structuredClone(data)
        writeField(data, edit.path, edit.value)
      }
    }
    updated.set(instance.id, data)
    return data
  }

  const extra: ComponentEdit[] = []
  const changedStates = new Map<string, ComponentPresentation>()
  for (const instance of Object.values(structure.instances)) {
    const id = instance.id, link = links.has(id) ? links.get(id) : instance.tableLink
    if (!link) continue
    const source = structure.instances[link.tableId]
    if (!source) throw new Error('此表格仍有关联的图表或读数。请先解除关联，或一起删除。')
    const previous = project.instances[id], oldTable = project.instances[source.id]
    const owner = componentContainerForInstance(structure, id)?.id
    const tableOwner = componentContainerForInstance(structure, source.id)?.id
    const oldPresentation = owner ? project.instances[owner]?.container?.presentation : undefined
    const structural = structure !== project && (previous?.definitionId !== instance.definitionId || oldTable?.definitionId !== source.definitionId
      || owner !== tableOwner || componentContainerForInstance(project, id)?.id !== owner)
    if (!structural && !links.has(id) && !dataEdits.has(id) && !dataEdits.has(source.id)
      && !definitions.has(source.definitionId) && !definitions.has(instance.definitionId)) {
      // Appending a state edit for one chart must not extend the read set
      // to every other linked object when the command is checked again.
      if (!owner || !presentations.get(owner)?.states.some(state => {
        const before = oldPresentation?.states.find(value => value.id === state.id)
        return [source.id, id].some(key => !equalComponentValue(before?.overrides[key]?.data, state.overrides[key]?.data))
      })) continue
    }
    if (key(source) !== 'guoling.table' || key(instance) !== (link.kind === 'chart' ? 'guoling.chart' : 'guoling.text'))
      throw new Error('表格关联需要原生表格和对应的图表或文字对象。请先解除关联再更换类型。')
    if (tableOwner !== owner)
      throw new Error('关联的表格和图表或读数必须在同一布局中。请一起移动或先解除关联。')

    for (const item of [instance, source]) paths.push(['instances', item.id, 'id'], ['instances', item.id, 'definitionId'],
      ['@owner', item.id], ['instances', item.id, 'data'])
    paths.push(['instances', id, 'tableLink'])
    const table = { ...source, data: dataOf(source) }
    const target = { ...instance, tableLink: link, data: dataOf(instance) }
    const continuing = previous && oldTable && equalComponentValue(previous.tableLink, link)
    // A title/style edit may carry an unchanged old value alongside the new table.
    // A direct edit of the value itself requires an explicit unlink.
    const resolve = (data: JsonValue, cells: JsonValue, edited: boolean, oldCells?: JsonValue) => {
      const next = resolveTableLinkData({ ...target, data }, { ...table, data: cells })
      if (edited && continuing && !equalComponentValue(next, data)
        && !equalComponentValue(resolveTableLinkData({ ...target, data }, { ...oldTable, data: oldCells ?? oldTable.data }), data))
        throw new Error('此数值关联了表格。请修改原表中的单元格，或先解除关联。')
      return next
    }
    const base = resolve(target.data, table.data, dataEdits.has(id))
    if (!equalComponentValue(base, target.data)) extra.push({ type: 'data.set', instanceId: id, path: [], value: base })
    if (!owner) continue
    const presentation = presentations.has(owner) ? presentations.get(owner) : structure.instances[owner].container?.presentation
    if (!presentation) continue
    for (const [index, state] of presentation.states.entries()) {
      const own = state.overrides[id]?.data, cells = state.overrides[source.id]?.data
      if (own === undefined && cells === undefined) continue
      const before = oldPresentation?.states.find(value => value.id === state.id)
      const old = before?.overrides[id]?.data, oldCells = before?.overrides[source.id]?.data
      const edited = own !== undefined && !equalComponentValue(own, old)
      // Full state data created solely for a different table value still follows
      // base title/style edits. Preserve a genuinely customized state.
      const inherited = continuing && !edited && own !== undefined && equalComponentValue(own,
        resolveTableLinkData(previous, { ...oldTable, data: oldCells ?? oldTable.data }))
      const next = resolve(inherited ? base : own ?? base, cells ?? table.data, edited, oldCells)
      if (equalComponentValue(next, own ?? base)) continue
      let changed = changedStates.get(owner)
      if (!changed) {
        paths.push(['@surface', owner, 'id'], ['@surface', owner, 'presentation'])
        changedStates.set(owner, changed = structuredClone(presentation))
      }
      const overrides = changed.states[index].overrides
      if (inherited && equalComponentValue(base, next)) {
        delete overrides[id].data
        if (!Object.keys(overrides[id]).length) delete overrides[id]
      } else (overrides[id] ??= {}).data = next
    }
  }
  for (const [surfaceId, presentation] of changedStates) extra.push({ type: 'surface.presentation.set', surfaceId, presentation })
  return extra
}
