import { strFromU8, unzipSync } from 'fflate'
import { deskSchema, newDesign, type DesignDesk, type DesignBoard, type DesignLayer } from './designBoard'
import { exportDesignSvg } from './designSvg'
import {
  loadStudioMedia, publishStudio, readLegacyStudio, storeStudioMedia, withStudioWorkspace,
  writeStudioText, type StudioWorkspace,
} from './storyboardStorage'

type DesignRecord = { revision: number; desk: DesignDesk }
type Change = { owner: { revision: number }; desk: DesignDesk }
type StoredLayer = Omit<DesignLayer, 'image'> & { image?: string }
type StoredBoard = Omit<DesignBoard, 'layers'> & { layers: StoredLayer[]; svg: string }
interface DesignManifest {
  revision: number
  active: string
  boards: StoredBoard[]
}

async function readManifest(files: StudioWorkspace): Promise<DesignManifest | undefined> {
  const file = await files.read('design.json')
  if (!file) return
  const data: DesignManifest = JSON.parse(await file.text())
  if (!Number.isSafeInteger(data?.revision) || data.revision < 1 || !Array.isArray(data.boards))
    throw new Error('设计记录损坏，已保留原数据。')
  return data
}

/** Reuse the editor's SVG layout and escaping. Give the packer only inert slots
 * so moving a layer never reads, re-encodes or rewrites its image bytes. */
async function drawing(board: DesignBoard, images: Map<Blob, string>) {
  const slots = new Map<Blob, Blob>()
  for (const image of images.keys()) slots.set(image, new Blob([], { type: 'image/png' }))
  const archive = await exportDesignSvg({ ...board, layers: board.layers.map(layer => layer.image
    ? { ...layer, image: slots.get(layer.image)! } : layer) })
  const svg = strFromU8(unzipSync(archive)['drawing.svg'])
  const paths = [...images.values()]
  return svg.replace(/href="images\/(\d+)\.png"/g, (_, index) => 'href="' + paths[Number(index) - 1] + '"')
}

async function writeDesign(workspace: string, files: StudioWorkspace, data: DesignRecord, prior?: DesignManifest) {
  const boards: StoredBoard[] = []
  for (const board of data.desk.boards) {
    const images = new Map<Blob, string>()
    for (const { image } of board.layers) {
      if (image && !images.has(image)) images.set(image, await storeStudioMedia(workspace, files, image))
    }
    const svg = await writeStudioText(files, await drawing(board, images), 'svg')
    const layers = board.layers.map(({ image, ...layer }) => image ? { ...layer, image: images.get(image)! } : layer)
    boards.push({ ...board, layers, svg })
  }
  // JSON preserves editor-only properties such as lock state and exact text
  // wrapping inputs. Every drawing is usable as plain SVG beside its assets.
  const manifest = { revision: data.revision, active: data.desk.active, boards }
  await publishStudio(files, 'design.json', manifest, prior)
  return manifest
}

async function importLegacy(workspace: string, files: StudioWorkspace) {
  const prior = await readLegacyStudio('guoling-studio-design-v1', ['desks'], tx => {
    const request = tx.objectStore('desks').get(workspace)
    return () => request.result as DesignRecord | undefined
  })
  if (prior === undefined) return
  if (!Number.isSafeInteger(prior?.revision) || prior.revision < 1) throw new Error('旧设计版本损坏，原记录已保留。')
  return writeDesign(workspace, files, { revision: prior.revision, desk: deskSchema.parse(prior.desk) })
}

export function migrateLegacyDesign(workspace: string, files?: StudioWorkspace) {
  return withStudioWorkspace(workspace, files, async dir => !(await readManifest(dir)) && !!(await importLegacy(workspace, dir)))
}

async function transact(workspace: string, dir: StudioWorkspace, change?: Change): Promise<DesignRecord> {
  const prior = await readManifest(dir) ?? await importLegacy(workspace, dir)
  if (change) {
    if ((prior?.revision ?? 0) !== change.owner.revision) throw new Error('此画布已在其他窗口更新，未覆盖。请先导出当前设计。')
    const next = { revision: change.owner.revision + 1, desk: deskSchema.parse(change.desk) }
    await writeDesign(workspace, dir, next, prior)
    change.owner.revision = next.revision
    return next
  }
  if (!prior) {
    const board = newDesign(true)
    return { revision: 0, desk: { active: board.id, boards: [board] } }
  }
  const images = new Map<string, Blob>()
  const boards: DesignBoard[] = []
  for (const { svg: _svg, layers, ...board } of prior.boards) {
    const hydrated: DesignLayer[] = []
    for (const { image, ...layer } of layers) {
      if (image !== undefined && !images.has(image)) images.set(image, await loadStudioMedia(workspace, dir, image))
      hydrated.push(image === undefined ? layer : { ...layer, image: images.get(image)! })
    }
    boards.push({ ...board, layers: hydrated })
  }
  return { revision: prior.revision, desk: deskSchema.parse({ active: prior.active, boards }) }
}

const pending = new Map<string, { change: Change; files?: StudioWorkspace; run: Promise<DesignRecord> }>()

// Coalesce slider changes only until the next read or a write from another editor.
export function loadDesign(workspace: string, files?: StudioWorkspace) {
  pending.delete(workspace)
  return withStudioWorkspace(workspace, files, dir => transact(workspace, dir))
}

export function saveDesign(workspace: string, owner: { revision: number }, desk: DesignDesk, files?: StudioWorkspace) {
  const queued = pending.get(workspace)
  if (queued && queued.change.owner === owner && queued.files === files) {
    queued.change.desk = desk
    return queued.run
  }
  const change = { owner, desk }
  const release = () => { if (pending.get(workspace)?.change === change) pending.delete(workspace) }
  const run = withStudioWorkspace(workspace, files, dir => {
    release()
    return transact(workspace, dir, change)
  })
  pending.set(workspace, { change, files, run })
  void run.then(release, release)
  return run
}
