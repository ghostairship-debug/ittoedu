import { nanoid } from 'nanoid'
import { WEB_DEFINITION } from '../../components/web/data'
import type { ComponentEdit } from '../../shared/contracts/component-platform/operations'
import { componentSurface, type ComponentAsset, type ComponentInstance, type CourseProjectV10 } from '../../shared/contracts/component-platform/project'
import { resourceContentSha256Async } from '../../shared/resourceContent'
import { readDesignArchive } from '../../shared/workbench/designArchive'
import type { DocumentResources } from '../../shared/workbench/document'
import { courseInsertionFrame, hasExplicitCourseInsertionPosition, placeCourseInsertionFrames } from './courseInsertionGeometry'
import { definitionInsertionEdits, resolveCourseInsertionPlacement, type CourseInsertionOptions } from './courseElementInsertion'
import { adoptSource, insertedSourceLink, planSourceLink, WorkspaceViewConflict, type SourceLinkInput } from './embeddedSourceLink'
import { projectDesignLayerJumps, type JumpLayer } from './designLayerJumps'

export type DesignModel = { project: CourseProjectV10; resources: DocumentResources }
export type DesignInsertOptions = Pick<CourseInsertionOptions,
  'x' | 'y' | 'width' | 'height' | 'center' | 'container' | 'destination'> & {
    name?: string; assetId?: string; copyOf?: string
    workspaceLink?: NonNullable<ComponentAsset['workspaceLink']>
  }
export type DesignLinkInput = SourceLinkInput
export interface DesignRevision {
  bytes: Uint8Array
  version: string
  width: number
  height: number
  html: string
  layers?: readonly JumpLayer[]
}

export function embeddedDesignSource(model: DesignModel, instanceId: string) {
  const id = model.project.instances[instanceId]?.authoring?.designView?.assetId
  if (!id) throw new Error('当前位置的设计画板已移除。')
  const asset = model.project.assets[id], bytes = model.resources.assets[id]
  if (!asset?.designVersion || !bytes) throw new Error('工程缺少设计原件。')
  return { id, bytes, version: asset.designVersion, name: asset.filename ?? '画布.design.json' }
}

export function designArchive(bytes: Uint8Array) {
  return readDesignArchive(new TextDecoder().decode(bytes))
}

export function designJumpPages(project: CourseProjectV10) {
  return project.rootIds.flatMap((id, index) => {
    const page = componentSurface(project, id)
    return page?.kind === 'slide' ? [{ id, title: page.title, number: index + 1 }] : []
  })
}

function jumpEdit(instanceId: string, assetId: string, layerJumps: Record<string, string>): ComponentEdit {
  return { type: 'authoring.set', instanceId, path: ['designView'],
    value: Object.keys(layerJumps).length ? { assetId, layerJumps } : { assetId } }
}

/** Jumps belong to this placement. A second view of the same board may tell a
 * different story. Neither the layer bytes nor other placements are changed. */
export function planDesignLayerJump(model: DesignModel, instanceId: string, layerId: string, sceneId: string | null,
  expectedVersion: string): ComponentEdit[] {
  const source = embeddedDesignSource(model, instanceId)
  if (source.version !== expectedVersion) throw new Error('设计稿已改变，请重新选择图层。')
  const { board } = designArchive(source.bytes)
  const item = model.project.instances[instanceId], data = item.data
  if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.html !== 'string')
    throw new Error('找不到设计画板的展示内容。')
  if (sceneId !== null) {
    if (!board.layers.some(layer => layer.id === layerId)) throw new Error('所选图层已移除。')
    if (!designJumpPages(model.project).some(page => page.id === sceneId)) throw new Error('目标演示页不存在，请重新选择。')
  }
  const links = new Map(Object.entries(item.authoring?.designView?.layerJumps ?? {}))
  if ((links.get(layerId) ?? null) === sceneId) return []
  if (sceneId === null) links.delete(layerId)
  else links.set(layerId, sceneId)
  const next = Object.fromEntries(links)
  return [jumpEdit(instanceId, source.id, next),
    { type: 'data.set', instanceId, path: ['html'], value: projectDesignLayerJumps(data.html, board, next) }]
}

function textLayers(revision: DesignRevision) {
  return (revision.layers ?? designArchive(revision.bytes).board.layers).filter(l => l.type === 'text')
}

// Studio clones the board in stack order and assigns fresh identities. Only
// this explicit copy operation can transfer links by position.
function copiedFields(model: DesignModel, sourceId: string, revision: DesignRevision) {
  const cells = model.project.assets[sourceId]?.officeCells
  if (!cells) return
  const before = designArchive(model.resources.assets[sourceId]).board.layers.filter(l => l.type === 'text')
  return Object.fromEntries(textLayers(revision).flatMap((layer, i) => {
    const old = before[i]?.id
    return old && Object.hasOwn(cells, old) ? [[layer.id, structuredClone(cells[old])]] : []
  }))
}

export function planDesignInsertion(model: DesignModel, surfaceId: string, options: DesignInsertOptions, revision: DesignRevision) {
  const { project } = model
  if (project.instances[surfaceId]?.container?.kind === 'flow') throw new Error('请在演示页或空间画布插入设计画板。')
  const id = options.assetId ?? 'design_' + nanoid()
  const existing = project.assets[id]
  if (options.assetId && existing?.designVersion !== revision.version)
    throw new Error('设计原件已变化，请重新选择。')
  const target = { project, surfaceId }, instanceId = 'instance_' + nanoid()
  const { width, height, version, bytes, html } = revision
  const scale = Math.min(640 / width, 540 / height, 1)
  const frame = courseInsertionFrame(target, Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)), options)
  const placement = resolveCourseInsertionPlacement(target, options, [instanceId])
  const name = existing?.filename ?? options.name ?? '画布.design.json'
  const instance: ComponentInstance = {
    id: instanceId, name, definitionId: WEB_DEFINITION.id,
    authoring: { designView: { assetId: id } }, data: { html },
    frame: placeCourseInsertionFrames(project, placement.container, [
      { frame, automatic: !hasExplicitCourseInsertionPosition(options) },
    ]).frames[0],
  }
  const edits = definitionInsertionEdits(target, WEB_DEFINITION)
  const cells = options.copyOf && copiedFields(model, options.copyOf, revision)
  if (!existing) edits.push({ type: 'asset.add', bytes, asset: {
    ...insertedSourceLink(options, version, 'design.json'),
    ...(cells && Object.keys(cells).length && { officeCells: cells }),
    id, filename: name, designVersion: version, path: 'designs/' + id + '.design.json',
    byteLength: bytes.byteLength, mimeType: 'application/json', width, height,
  } })
  edits.push({ type: 'instance.insert', instances: [instance], rootIds: [instanceId], container: placement.container,
    index: placement.index }, ...placement.edits)
  return { instanceId, edits }
}

export async function planDesignLink(model: DesignModel, instanceId: string, input: DesignLinkInput,
  render: (bytes: Uint8Array, version: string) => Promise<DesignRevision>): Promise<ComponentEdit[]> {
  const { id, bytes } = embeddedDesignSource(model, instanceId)
  const asset = model.project.assets[id]
  const change = planSourceLink(asset, bytes, input)
  if ('edits' in change) return change.edits
  if (!/\.design\.json$/i.test(change.link.path)) throw new Error('请选择果铃设计原件（.design.json）。')
  const version = await resourceContentSha256Async(change.bytes)
  if (change.version !== undefined && version !== change.version) throw new Error('设计来源已改变，请重新读取。')
  const adopted = adoptSource(asset, bytes, change, version)
  if ('edits' in adopted) return adopted.edits
  const revision = await render(change.bytes, version)
  return planDesignRevision(model, { ...asset, workspaceLink: adopted.link }, revision, asset.officeCells,
    { confirmView: change.confirmView })
}

export function planEmbeddedDesignEdit(model: DesignModel, instanceId: string, expectedVersion: string, revision: DesignRevision) {
  const source = embeddedDesignSource(model, instanceId)
  if (source.version !== expectedVersion) throw new Error('设计原件已改变，请重新读取后再修改。')
  if (source.version === revision.version) return []
  return planDesignRevision(model, model.project.assets[source.id], revision)
}

/** Field-only changes such as a new source with the same displayed value
 * preserve the original bytes. A new board also drops references owned by
 * removed text layers, including those removed in an external design file. */
export function planDesignRevision(model: DesignModel, asset: ComponentAsset, revision?: DesignRevision,
  cells = asset.officeCells, external?: { confirmView?: string }): ComponentEdit[] {
  const expectedBytes = model.resources.assets[asset.id]
  const { officeCells: previous, ...rest } = asset
  if (!revision && JSON.stringify(cells ?? {}) === JSON.stringify(previous ?? {})) return []
  // Layer IDs are local to the board. A workspace replacement can reuse IDs
  // for unrelated objects. Never transfer by stack order, name or image bytes.
  const incoming = external && revision ? designArchive(revision.bytes).board : undefined
  const differentBoard = incoming && incoming.id !== designArchive(expectedBytes).board.id
  if (differentBoard) cells = undefined
  else if (cells && revision) {
    const ids = new Set(textLayers(revision).map(layer => layer.id))
    cells = Object.fromEntries(Object.entries(cells).filter(([id]) => ids.has(id)))
  }
  const updated = cells && Object.keys(cells).length ? { ...rest, officeCells: cells } : rest
  if (!revision) return [{ type: 'asset.replace', asset: updated, bytes: expectedBytes, expectedBytes }]
  const { width, height, version, bytes, html } = revision
  const edits: ComponentEdit[] = [{ type: 'asset.replace', expectedBytes, bytes, asset: {
    ...updated, designVersion: version, byteLength: bytes.byteLength, width, height,
  } }]
  let layers = revision.layers, ids: Set<string> | undefined
  const dropped: [string, string, string][] = []
  for (const item of Object.values(model.project.instances)) {
    const view = item.authoring?.designView
    if (view?.assetId !== asset.id) continue
    let display = html
    if (view.layerJumps) {
      layers ??= designArchive(bytes).board.layers
      ids ??= new Set(layers.map(layer => layer.id))
      const before = Object.entries(view.layerJumps), kept = before.filter(([id, page]) => {
        if (!differentBoard && ids!.has(id)) return true
        dropped.push([item.id, id, page])
        return false
      })
      const jumps = Object.fromEntries(kept)
      if (kept.length !== before.length) edits.push(jumpEdit(item.id, asset.id, jumps))
      display = projectDesignLayerJumps(html, { width, height, layers }, jumps)
    }
    edits.push({ type: 'data.set', instanceId: item.id, path: ['html'], value: display })
  }
  if (external) {
    const removed = Object.keys(previous ?? {}).filter(id => !cells || !Object.hasOwn(cells, id))
    if (differentBoard || removed.length || dropped.length) {
      const token = JSON.stringify([asset.id, asset.designVersion, asset.workspaceLink, previous, dropped])
      if (external.confirmView !== token) {
        const loss = [removed.length && removed.length + ' 处表格关联', dropped.length && dropped.length + ' 处图层跳转'].filter(Boolean)
        throw new WorkspaceViewConflict((differentBoard ? '来源是另一张画板。' : '来源已移除或重建原来的图层。')
          + (loss.length ? '采用后将解除' + loss.join('和') + '。' : '')
          + '如需保留原图层身份，请用「打开设计原件」编辑并导出。', token)
      }
    }
  }
  return edits
}
