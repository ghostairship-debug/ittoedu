import type { DocumentModel } from '../../shared/workbench/document'
import { parseProject, type ProjectData } from './guolingProject'
import { rebindSharedPages } from './sharedPageRebind'

const DECK_PATH = '.guoling/deck.json'
const CANVAS_PATH = '.guoling/canvas.json'
const BINDINGS_PATH = '.guoling/bindings.json'

const textDecoder = new TextDecoder('utf-8', { fatal: true })
const fileDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const textEncoder = new TextEncoder()

// modelToProjectData and projectDataToGlxModel bracket one native edit.
// Reuse its decoded HTML while the session's original byte view is alive,
// without pinning another copy of embedded media in the undo history.
const decodedHtml = new WeakMap<Uint8Array, WeakRef<{ text: string }>>()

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
      try {
        const text = fileDecoder.decode(bytes)
        files[name] = text
        if (/\.html?$/i.test(name)) decodedHtml.set(bytes, new WeakRef({ text }))
      }
      catch { files[name] = bytes }
    }
  }
  return parseProject({ manifest, deck, canvas, bindings, files })
}

export function projectDataToGlxModel(data: ProjectData, current: DocumentModel): Extract<DocumentModel, { kind: 'text' }> {
  if (current.kind !== 'text' || !current.resources.glx) throw new Error('当前文档不是 GLX v2 工程')
  // Direct source edits, agent commits and undo all pass this boundary.
  // Derive placements before publishing the new revision, without touching
  // the caller's project or decoding unrelated files in the old model.
  if ((data.deck.pages.length === 1 || data.deck.pages.some(page => page.view)) && current.resources.assets[DECK_PATH]) {
    const assets = current.resources.assets
    const deck = decodeJson(assets[DECK_PATH], DECK_PATH) as ProjectData['deck']
    const files: ProjectData['files'] = Object.create(null)
    for (const { path } of deck.pages) {
      const bytes = assets[path]
      if (bytes) files[path] = decodedHtml.get(bytes)?.deref()?.text ?? bytes
    }
    const draft = { ...data, deck: { ...data.deck } }
    if (rebindSharedPages({ deck, files }, draft)) data = parseProject(draft)
  }
  const assets: Record<string, Uint8Array> = {
    [DECK_PATH]: encodeJson(data.deck),
    [CANVAS_PATH]: encodeJson(data.canvas),
    [BINDINGS_PATH]: encodeJson(data.bindings),
  }
  for (const [name, value] of Object.entries(data.files)) {
    const previous = current.resources.assets[name]
    assets[name] = typeof value !== 'string' ? value
      : previous && decodedHtml.get(previous)?.deref()?.text === value
        ? new Uint8Array(previous) : textEncoder.encode(value)
  }
  const resources = { assets, components: {}, glx: current.resources.glx }
  return {
    kind: 'text',
    source: JSON.stringify(data.manifest),
    resources,
  }
}
