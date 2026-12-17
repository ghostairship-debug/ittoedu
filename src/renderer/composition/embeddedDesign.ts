import { embeddedDesignSource, planDesignInsertion, planDesignLayerJump, planDesignLink, planEmbeddedDesignEdit,
  type DesignInsertOptions, type DesignLinkInput, type DesignRevision } from '../../core/course/embeddedDesign'
import { planDesignField, type DesignFieldChange } from '../../core/course/embeddedDesignFields'
import { resourceContentSha256Async } from '../../shared/resourceContent'
import { capturedCourseViewIsCurrent, type CapturedCourseTarget } from '../documents/CourseV10DocumentBridge'
import type { EditorStoreKernel } from '../store/editorStoreKernel'
import { flushPropertiesDrafts } from '../ui/properties/PropertyControls'
import { designImageUrl, packDesign, unpackDesign } from '../workbench/studio/designArchive'
import { boardSchema, newDesign, type DesignBoard } from '../workbench/studio/designBoard'
import { designPng } from '../workbench/studio/designRender'
import { commitEmbeddedEdits, fieldWorkbook, type EmbeddedOfficeOwner } from './embeddedOffice'

export type EmbeddedDesignInsertOptions = DesignInsertOptions & {
  board?: DesignBoard
  bytes?: Uint8Array
}
export interface EmbeddedDesignSnapshot { board: DesignBoard; version: string }

function capture(kernel: EditorStoreKernel, instanceId: string, owner?: EmbeddedOfficeOwner) {
  const target = kernel.captureOwnedTarget?.(owner?.documentId) ?? kernel.captureTarget(owner?.documentId)
  const source = embeddedDesignSource(target, instanceId)
  if (owner && (owner.epoch !== target.epoch || owner.assetId !== source.id))
    throw new Error('设计原件已切换，请回到原件重新编辑。')
  return { target, source }
}

const archive = (bytes: Uint8Array) => new Blob([Uint8Array.from(bytes)], { type: 'application/json' })
const openOriginal = (bytes: Uint8Array) => unpackDesign(archive(bytes), { preserveIds: true })
// The editor can append optional fields such as flipY in gesture order. Use
// the same field order as unpackDesign so reopening alone creates no history.
const encode = (board: DesignBoard) => packDesign(boardSchema.parse(board))
const filename = (name: string) => (name.trim().replace(/(?:\.design)?\.json$/i, '').replace(/[\\/:*?"<>|]/g, '_') || '画布') + '.design.json'

// Workspace revisions identify exact files, including JSON formatting. Even after
// unlinking, compare the board in the editor's field order. Remember the latest
// encoding so a drag or typing sequence won't decode the prior images on each edit.
const lastEncoding = new WeakMap<EditorStoreKernel, { version: string; normalized: string }>()
async function editorVersion(kernel: EditorStoreKernel, source: ReturnType<typeof embeddedDesignSource>) {
  const cached = lastEncoding.get(kernel)
  if (cached?.version === source.version) return cached.normalized
  const prior = await openOriginal(source.bytes)
  const normalized = await resourceContentSha256Async(await encode(prior))
  lastEncoding.set(kernel, { version: source.version, normalized })
  return normalized
}

async function renderBoard(board: DesignBoard) {
  // Use the same full-resolution, visible layers as Studio's own export.
  // The JSON stays with the GLX owner; no hidden source goes to the page.
  const url = await designImageUrl(await designPng(board))
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>' +
    'html,body,img{width:100%;height:100%;margin:0;overflow:hidden;background:transparent}img{display:block;object-fit:contain}' +
    '</style></head><body><img alt="设计画板" draggable="false" src="' + url + '"></body></html>'
}

async function projection(board: DesignBoard, bytes: Uint8Array, version: string): Promise<DesignRevision> {
  return { width: board.width, height: board.height, layers: board.layers, bytes, version, html: await renderBoard(board) }
}

export async function renderEmbeddedDesign(bytes: Uint8Array) {
  return renderBoard(await openOriginal(bytes))
}

export async function setDesignLayerJump(kernel: EditorStoreKernel, target: CapturedCourseTarget, instanceId: string,
  layerId: string, sceneId: string | null, expectedVersion: string): Promise<void> {
  if (target.activeStateId) throw new Error('请回到母版设置图层跳转。')
  const { id } = embeddedDesignSource(target, instanceId)
  const edits = planDesignLayerJump(target, instanceId, layerId, sceneId, expectedVersion)
  const reads = [['assets', id]]
  if (sceneId) reads.push(['instances', sceneId, 'container', 'kind'], ['rootIds'])
  await commitEmbeddedEdits(kernel, target, edits, reads)
}

export async function editDesignField(kernel: EditorStoreKernel, target: CapturedCourseTarget, instanceId: string,
  input: DesignFieldChange, expectedVersion: string, workbookVersion?: string) {
  if (target.activeStateId) throw new Error('请回到母版修改设计稿的关联。')
  const { id } = embeddedDesignSource(target, instanceId)
  const edits = await planDesignField(target, instanceId, input, expectedVersion, workbookVersion, fieldWorkbook, renderEmbeddedDesign)
  const reads = [['assets', id]]
  if (input.type === 'bind') reads.push(['assets', input.assetId])
  await commitEmbeddedEdits(kernel, target, edits, reads)
}

export async function insertEmbeddedDesign(kernel: EditorStoreKernel, target: CapturedCourseTarget,
  { board: initial, bytes: imported, copyOf, ...options }: EmbeddedDesignInsertOptions) {
  if (!target.surfaceId || target.activeStateId) throw new Error('请在画布母版中插入设计画板。')
  const existing = copyOf ?? options.assetId
  const asset = existing ? target.project.assets[existing] : undefined
  const bytes = existing ? target.resources.assets[existing] : imported
  if (existing && (!asset?.designVersion || !bytes)) throw new Error('设计原件已被移除。')
  const shared = !!existing && !copyOf
  // A linked import is an adopted original, including its layer identities and
  // JSON formatting. Ordinary imports and explicit copies still clone the board.
  const preserve = shared || (!existing && !!options.workspaceLink)
  if (preserve && !bytes) throw new Error('请从工作空间选择设计原件。')
  const board = bytes ? await unpackDesign(archive(bytes), { preserveIds: preserve }) : initial ?? newDesign()
  const packed = preserve ? bytes! : await encode(board)
  const version = shared ? asset!.designVersion! : await resourceContentSha256Async(packed)
  const revision = await projection(board, packed, version)
  const { edits, instanceId } = planDesignInsertion(target, target.surfaceId, {
    ...options, copyOf, name: filename(options.name ?? asset?.filename ?? board.name), assetId: shared ? existing : undefined,
  }, revision)
  await commitEmbeddedEdits(kernel, target, edits, existing ? [['assets', existing]] : [])
  if (capturedCourseViewIsCurrent(kernel.readView(), target)) kernel.selectInstances([instanceId], target.surfaceId, target.documentId)
  return instanceId
}

export async function readEmbeddedDesign(kernel: EditorStoreKernel, instanceId: string,
  owner?: EmbeddedOfficeOwner): Promise<EmbeddedDesignSnapshot> {
  const { source } = capture(kernel, instanceId, owner)
  return { board: await openOriginal(source.bytes), version: source.version }
}

export async function changeDesignLink(kernel: EditorStoreKernel, target: CapturedCourseTarget, instanceId: string,
  input: DesignLinkInput, applicable: () => boolean, historyGroup?: string) {
  const { id } = embeddedDesignSource(target, instanceId)
  const edits = await planDesignLink(target, instanceId, input, async (bytes, version) =>
    projection(await openOriginal(bytes), bytes, version))
  if (!applicable()) throw new Error('设计稿或来源已切换，当前稿已保留。')
  if (!edits.length) return false
  await commitEmbeddedEdits(kernel, { ...target, activeStateId: null }, edits, [['assets', id]], historyGroup)
  return true
}

export async function commitEmbeddedDesign(kernel: EditorStoreKernel, instanceId: string, expectedVersion: string,
  board: DesignBoard, owner?: EmbeddedOfficeOwner, historyGroup?: string): Promise<EmbeddedDesignSnapshot> {
  const { target, source } = capture(kernel, instanceId, owner)
  if (target.activeStateId && !owner) throw new Error('请回到母版编辑设计原件。')
  if (source.version !== expectedVersion) throw new Error('设计原件已改变，请重新读取后再修改。')
  const bytes = await encode(board)
  const version = await resourceContentSha256Async(bytes)
  if (version !== expectedVersion) {
    if (version === await editorVersion(kernel, source)) return { board, version: expectedVersion }
    const edits = planEmbeddedDesignEdit(target, instanceId, expectedVersion, await projection(board, bytes, version))
    await commitEmbeddedEdits(kernel, { ...target, activeStateId: null }, edits, [], historyGroup)
    lastEncoding.set(kernel, { version, normalized: version })
  }
  return { board, version }
}

export async function extractEmbeddedDesign(kernel: EditorStoreKernel, instanceId: string, owner?: EmbeddedOfficeOwner) {
  const { target, source } = capture(kernel, instanceId, owner)
  if (!await flushPropertiesDrafts(target.documentId)) throw new Error('请先完成设计画板中的输入。')
  const current = capture(kernel, instanceId, { documentId: target.documentId, epoch: target.epoch, assetId: source.id })
  return extractDesignAsset(current.source.name, current.source.bytes)
}

export async function extractDesignAsset(name: string, bytes: Uint8Array) {
  return Boolean(await window.desktopAPI.exportBinary({ extension: 'json', suggestedName: filename(name), bytes }))
}
