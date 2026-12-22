import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import type { DocumentModel } from '../../shared/workbench/document'
import { extractHtmlResources } from '../htmlImport/extractHtmlResources'
import { modelToProjectData } from '../v2/glxDocumentModel'
import { pathKey } from '../v2/projectPaths'
import { ToolError } from './ToolError'

const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')

export function glxSourceIssues(entry: string, diagnostics: readonly { level: string; code: string; message: string }[]) {
  return diagnostics.filter(issue => issue.level === 'error' || issue.code === 'resource-read' || issue.code.startsWith('missing-relative-'))
    .map(issue => entry + ' · ' + issue.message)
}

// Production, checking and the edit guard all bind to the same actual page
// and its resources. Unrelated edits on a sibling do not invalidate a review.
export function formalCreationScope(model: DocumentModel, pageId: string, path?: string) {
  return pageScope(model, modelToProjectData(model), pageId, path)
}

function pageDependencies(model: DocumentModel, data: ReturnType<typeof modelToProjectData>, pageId: string, path?: string, pageOnly = false) {
  const page = data.deck.pages.find(p => p.id === pageId && (path === undefined || p.path === path))
  if (!page) throw new ToolError('creation-production-scope', '候选页面与 GLX 原稿不符')
  const local = (item: { pageId: string }) => item.pageId === page.id
  const blocks = data.canvas.blocks.filter(local)
  const paths = new Set([page.path, ...blocks.flatMap(b => b.captions ? [b.path, b.captions] : [b.path])])
  // Rendering checks need the entire closure. A child with a single-page grant
  // must not acquire a sibling (or its private dependencies) via an iframe.
  const excluded = new Set<string>()
  if (pageOnly) {
    for (const other of data.deck.pages) if (other !== page && !paths.has(other.path)) excluded.add(other.path)
    for (const block of data.canvas.blocks) if (!local(block)) {
      if (!paths.has(block.path)) excluded.add(block.path)
      if (block.captions && !paths.has(block.captions)) excluded.add(block.captions)
    }
  }
  const issues = expandGlxDependencies(model, data, paths, excluded)
  return { page, blocks, paths, issues }
}

/** Use the same local resource walk for review and for finding other consumers of a locked source. */
export function expandGlxDependencies(model: DocumentModel, data: ReturnType<typeof modelToProjectData>,
  paths: Set<string>, excluded = new Set<string>()) {
  const assets = model.resources.assets, media = model.resources.glx!.media
  const issues: string[] = []
  const files = Object.keys(data.files).filter(key => !excluded.has(key))
  const names = new Map([...files, ...Object.keys(media).filter(key => !excluded.has(key))].map(key => [pathKey(key), key]))
  for (const name of paths) {
    const html = data.files[name]
    if (typeof html !== 'string' || !/\.html?$/i.test(name)) continue
    const folder = posix.dirname(name)
    const siblingFiles = new Map(files.map(key => [posix.relative(folder, key), assets[key]]))
    const { localReferences, diagnostics } = extractHtmlResources({ html, siblingFiles, portableData: true })
    issues.push(...glxSourceIssues(name, diagnostics.filter(item => !item.reference
      || !media[names.get(pathKey(posix.join(folder, item.reference))) ?? ''])))
    for (const ref of localReferences) {
      const key = names.get(pathKey(posix.join(folder, ref)))
      if (key) paths.add(key)
    }
  }
  return issues
}

export function taskPageSources(model: DocumentModel, pageId: string, path: string) {
  const data = modelToProjectData(model)
  const { paths } = pageDependencies(model, data, pageId, path, true)
  const files = [...paths].filter(key => Object.hasOwn(data.files, key))
    .map(key => ({ path: key, text: typeof data.files[key] === 'string' }))
  const media = [...paths].flatMap(projectPath => {
    const ref = model.resources.glx!.media[projectPath]
    return ref ? [{ projectPath, size: ref.size, mimeType: ref.mime, access: 'metadata-only' }] : []
  })
  return { files, media }
}

function pageScope(model: DocumentModel, data: ReturnType<typeof modelToProjectData>, pageId: string, path?: string) {
  const { page, blocks, paths, issues } = pageDependencies(model, data, pageId, path)
  const local = (item: { pageId: string }) => item.pageId === page.id
  const assets = model.resources.assets, media = model.resources.glx!.media
  const pages = data.deck.pages, index = pages.indexOf(page)
  const rendering = { page, blocks, cameras: data.canvas.cameras.filter(local), states: data.canvas.states.filter(local),
    order: { index, previous: pages[index - 1]?.id, next: pages[index + 1]?.id }, bindings: data.bindings,
    files: [...paths].map(key => [key, assets[key] ? digest(assets[key]) : media[key]?.digest]) }
  const version = 'sha256:' + digest(JSON.stringify(rendering, (_key, entry) =>
    entry !== null && typeof entry === 'object' && !Array.isArray(entry)
      ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b))) : entry))
  const touchesSibling = data.deck.pages.some(other => other !== page && paths.has(other.path))
    || data.canvas.blocks.some(block => !local(block) && (paths.has(block.path) || block.captions && paths.has(block.captions)))
  const visible = touchesSibling ? pageDependencies(model, data, pageId, path, true).paths : paths
  return { page, paths: visible, rendering, version, issues }
}

export function currentGlxSourceIssues(model: DocumentModel) {
  const data = modelToProjectData(model)
  return [...new Set(data.deck.pages.flatMap(page => pageScope(model, data, page.id).issues))]
}

export function formalCreationScopeVersion(model: DocumentModel, pageId: string) {
  return formalCreationScope(model, pageId).version
}

export function formalCreationScopeChanged(before: DocumentModel, after: DocumentModel, pageId: string): boolean {
  try { return formalCreationScopeVersion(before, pageId) !== formalCreationScopeVersion(after, pageId) }
  catch { return true }
}

export function formalCreationReviewContent(model: DocumentModel, pageId: string) {
  const data = modelToProjectData(model)
  const { rendering, paths } = pageScope(model, data, pageId)
  const { files } = data
  return { ...rendering, files: rendering.files.filter(([key]) => paths.has(key)),
    sources: Object.fromEntries([...paths].filter(key => typeof files[key] === 'string').map(key => [key, files[key]])) }
}
