import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { isGlxV2Model } from '../../../core/drivers/GlxV2Driver'
import { parseProject, type ProjectData } from '../../../core/v2/guolingProject'
import { prepareProjectEdit, type ProjectEditInput, type ProjectEditReceipt } from '../../../core/v2/projectEdit'
import type { DocumentModel, DocumentResources } from '../../../shared/workbench/document'

const DECK_PATH = '.guoling/deck.json'
const CANVAS_PATH = '.guoling/canvas.json'
const BINDINGS_PATH = '.guoling/bindings.json'

const textDecoder = new TextDecoder('utf-8', { fatal: true })
const textEncoder = new TextEncoder()

function decodeJson(bytes: Uint8Array | undefined, label: string): unknown {
  if (!bytes) throw new Error(`缺少 GLX v2 工程文件: ${label}`)
  return JSON.parse(textDecoder.decode(bytes))
}

function encodeJson(value: unknown): Uint8Array {
  return textEncoder.encode(JSON.stringify(value))
}

function isBinaryAsset(path: string, bytes: Uint8Array): boolean {
  if (/\.(?:xlsx?|docx?|pptx?|pdf|png|jpe?g|gif|webp|avif|svg|ico|woff2?|otf|ttf|mp4|webm|mp3|wav)$/i.test(path)) return true
  if (bytes.includes(0)) return true
  return false
}

export function modelToProjectData(model: DocumentModel): ProjectData {
  if (!isGlxV2Model(model)) throw new Error('当前文档不是 GLX v2 工程')
  const assets = model.resources.assets
  const manifest = JSON.parse(model.source)
  const deck = decodeJson(assets[DECK_PATH], DECK_PATH)
  const canvas = decodeJson(assets[CANVAS_PATH], CANVAS_PATH)
  const bindings = decodeJson(assets[BINDINGS_PATH], BINDINGS_PATH)
  const files: Record<string, string | Uint8Array> = {}
  for (const [name, bytes] of Object.entries(assets)) {
    if (name === DECK_PATH || name === CANVAS_PATH || name === BINDINGS_PATH) continue
    files[name] = isBinaryAsset(name, bytes) ? bytes : textDecoder.decode(bytes)
  }
  return parseProject({ manifest, deck, canvas, bindings, files })
}

export function projectDataToGlxModel(data: ProjectData, current: DocumentModel): DocumentModel {
  if (!isGlxV2Model(current)) throw new Error('当前文档不是 GLX v2 工程')
  const assets: Record<string, Uint8Array> = {
    [DECK_PATH]: encodeJson(data.deck),
    [CANVAS_PATH]: encodeJson(data.canvas),
    [BINDINGS_PATH]: encodeJson(data.bindings),
  }
  for (const [name, value] of Object.entries(data.files)) {
    assets[name] = typeof value === 'string' ? textEncoder.encode(value) : value
  }
  const resources: DocumentResources = {
    assets,
    components: {},
    glx: current.resources.glx,
  }
  return {
    kind: 'text',
    source: JSON.stringify(data.manifest),
    resources,
  }
}

/** Commit one atomic project.edit directly into the live DocumentSession owner.
 * One successful call produces exactly one undoable revision on DocumentSession. */
export async function applyProjectEditToSession(
  session: Pick<DocumentSession, 'read' | 'execute'>,
  request: ProjectEditInput,
): Promise<ProjectEditReceipt> {
  const snapshot = session.read()
  if (!isGlxV2Model(snapshot.model)) throw new Error('当前文档不是 GLX v2 工程')
  const current = modelToProjectData(snapshot.model)
  const { next, receipt } = prepareProjectEdit(current, snapshot.revision, request)
  const nextModel = projectDataToGlxModel(next, snapshot.model)
  if (nextModel.kind !== 'text') throw new Error('无效的 GLX v2 目标模型')
  await session.execute({
    documentId: snapshot.documentId,
    epoch: snapshot.epoch,
    baseRevision: snapshot.revision,
    actor: 'agent',
    operationId: request.operationId,
    mutation: {
      type: 'command',
      command: { type: 'markdown.replace', source: nextModel.source, resources: nextModel.resources },
    },
  })
  return receipt
}
