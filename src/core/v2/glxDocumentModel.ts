import type { DocumentModel } from '../../shared/workbench/document'
import { parseProject, type ProjectData } from './guolingProject'

const DECK_PATH = '.guoling/deck.json'
const CANVAS_PATH = '.guoling/canvas.json'
const BINDINGS_PATH = '.guoling/bindings.json'

const textDecoder = new TextDecoder('utf-8', { fatal: true })
const fileDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const textEncoder = new TextEncoder()

function decodeJson(bytes: Uint8Array | undefined, label: string): unknown {
  if (!bytes) throw new Error(`缺少 GLX v2 工程文件: ${label}`)
  return JSON.parse(textDecoder.decode(bytes))
}

function encodeJson(value: unknown): Uint8Array {
  return textEncoder.encode(JSON.stringify(value))
}

export function isBinaryAsset(path: string, bytes: Uint8Array): boolean {
  if (/\.(?:xlsx?|docx?|pptx?|pdf|png|jpe?g|gif|webp|avif|ico|woff2?|otf|ttf|mp4|webm|mp3|wav)$/i.test(path)) return true
  if (bytes.includes(0)) return true
  return false
}

export function modelToProjectData(model: DocumentModel): ProjectData {
  if (model.kind !== 'text' || !model.resources.glx) throw new Error('当前文档不是 GLX v2 工程')
  const assets = model.resources.assets
  const manifest = JSON.parse(model.source)
  const names = Object.keys(model.resources.glx.media)
  if (names.length || manifest.media) manifest.media = names
  const deck = decodeJson(assets[DECK_PATH], DECK_PATH)
  const canvas = decodeJson(assets[CANVAS_PATH], CANVAS_PATH)
  const bindings = decodeJson(assets[BINDINGS_PATH], BINDINGS_PATH)
  const files: Record<string, string | Uint8Array> = Object.create(null)
  for (const [name, bytes] of Object.entries(assets)) {
    if (name === DECK_PATH || name === CANVAS_PATH || name === BINDINGS_PATH) continue
    if (isBinaryAsset(name, bytes)) files[name] = bytes
    else {
      try { files[name] = fileDecoder.decode(bytes) }
      catch { files[name] = bytes }
    }
  }
  return parseProject({ manifest, deck, canvas, bindings, files })
}

export function projectDataToGlxModel(data: ProjectData, current: DocumentModel): Extract<DocumentModel, { kind: 'text' }> {
  if (current.kind !== 'text' || !current.resources.glx) throw new Error('当前文档不是 GLX v2 工程')
  const assets: Record<string, Uint8Array> = {
    [DECK_PATH]: encodeJson(data.deck),
    [CANVAS_PATH]: encodeJson(data.canvas),
    [BINDINGS_PATH]: encodeJson(data.bindings),
  }
  for (const [name, value] of Object.entries(data.files)) {
    assets[name] = typeof value === 'string' ? textEncoder.encode(value) : value
  }
  const resources = { assets, components: {}, glx: current.resources.glx }
  return {
    kind: 'text',
    source: JSON.stringify(data.manifest),
    resources,
  }
}
