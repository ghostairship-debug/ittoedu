import type { ComponentEdit } from '../../shared/contracts/component-platform/operations'
import type { ComponentInstance, CourseProjectV10 } from '../../shared/contracts/component-platform/project'
import { scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import { fileResourceMime } from '../../shared/document/fileResourceMime'
import type { DocumentResources } from '../../shared/workbench/document'
import type { EmbeddedProgramRunner } from '../../shared/workbench/embeddedProgramFiles'
import { componentSourceFileText } from '../components/compilation/componentCompilationInput'
import { boundAssets, isLinkableProgram, planProgramAdoption, programAdoptedVersion, programContentVersion } from './embeddedProgram'
import { SourceLinkConflict } from './embeddedSourceLink'

export function programMemberPath(path: string): boolean {
  return fileResourceMime(path).startsWith('text/') || /\.(?:svg|jsonl?|xml|map|webmanifest|[cm]ts|scss|less|vue|svelte|glsl|frag|vert)$/i.test(path)
}

/** A UTF-8 signature belongs to the file. Editors receive the text without it. */
export function programMemberText(path: string, bytes: Uint8Array): string | undefined {
  if (!programMemberPath(path)) return
  const text = componentSourceFileText(bytes)
  if (text !== null && !text.includes('\0')) return text
}

/** The importer rewrites URLs and inlines styles and scripts. Keep source
 * positions for ordinary text (including deleted text) and software anchors.
 * Never copy compiled tags, script bodies or resource references. */
function canvasFields(html: string) {
  const fields: { start: number; end: number; anchor?: string }[] = []
  let start = 0
  for (const token of scanHtmlSource(html).tokens) {
    if (token.kind === 'text') continue
    // An external stylesheet can become one style element. Raw text between
    // its tags is owned by that file, not an editable caption.
    if (token.kind === 'raw-text' || token.kind === 'end-tag' && (token.name === 'style' || token.name === 'script')) {
      start = token.span.end
      continue
    }
    fields.push({ start, end: token.span.start })
    if (token.kind === 'start-tag' && token.name !== 'script' && token.name !== 'style' && token.name !== 'link') {
      const key = token.attributes?.find(item => item.name === 'data-cw-author-key')
      const end = key?.valueSpan ? key.valueSpan.end + (key.quote ? 1 : 0) : token.span.end - (token.selfClosing ? 2 : 1)
      fields.push({ start: key ? key.span.start - 1 : end, end, anchor: token.name })
    }
    start = token.span.end
  }
  fields.push({ start, end: html.length })
  return fields
}

/** Only accept the inverse projection if it recovers the complete adopted
 * revision, including its modules, resource identities and untouched markup. */
export function programCanvasEntry(instance: ComponentInstance, assets: DocumentResources['assets']) {
  const folder = instance.authoring?.programOriginal
  const file = folder?.files.find(item => item.path === folder.entry)
  const adopted = programAdoptedVersion(instance)
  if (!file || !assets[file.assetId] || !adopted) return
  const source = programMemberText(file.path, assets[file.assetId])
  if (source === undefined) return
  const data = instance.data
  if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.html !== 'string') return
  const versions = boundAssets(instance, assets)
  if (programContentVersion(data, versions) === adopted) return { text: source, changed: false }

  const raw = canvasFields(source), live = canvasFields(data.html)
  if (raw.length !== live.length) return
  let text = source, baseline = data.html
  for (let index = raw.length - 1; index >= 0; index--) {
    const from = raw[index]!, to = live[index]!
    if (from.anchor !== to.anchor) return
    if (from.start === from.end && to.start === to.end) continue
    const before = source.slice(from.start, from.end), current = data.html.slice(to.start, to.end)
    if (before === current) continue
    // The canvas only appends its own key to a previously unkeyed element.
    if (from.anchor && (before || !/^ data-cw-author-key="[^"]+"$/.test(current))) return
    baseline = baseline.slice(0, to.start) + before + baseline.slice(to.end)
    text = text.slice(0, from.start) + current + text.slice(from.end)
  }
  if (programContentVersion({ ...data, html: baseline }, versions) === adopted) return { text, changed: true }
}

export function currentProgramMemberText(instance: ComponentInstance, assets: DocumentResources['assets'], path: string, bytes: Uint8Array) {
  if (instance.authoring?.programOriginal?.entry === path) {
    const entry = programCanvasEntry(instance, assets)
    if (entry) return entry.text
  }
  return programMemberText(path, bytes)
}

/** One program revision supplies both the editable folder and the running page. */
export async function planProgramMemberEdit(target: { project: CourseProjectV10; resources: DocumentResources },
  instanceId: string, changes: Record<string, string>, run: EmbeddedProgramRunner):
  Promise<{ edits: ComponentEdit[]; readPaths: string[][]; notices: string[] }> {
  const { project, resources } = target
  const instance = project.instances[instanceId]
  if (!instance || !isLinkableProgram(project, instance)) throw new Error('当前网页程序已移除。')
  if (instance.authoring?.programLink) throw new Error('网页已关联工作空间。请修改来源文件，或先解除关联再改工程内的原稿。')
  const original = instance.authoring?.programOriginal
  if (!original) throw new Error('工程没有保留该网页的原稿。请修改当前网页源码。')

  const files = new Map(original.files.map(file => [file.path, file.assetId]))
  const priorFiles: Record<string, Uint8Array> = Object.create(null)
  for (const { path, assetId } of original.files) {
    const bytes = resources.assets[assetId]
    if (!bytes || !project.assets[assetId]?.programFileVersion) throw new Error(`网页原稿缺少「${path}」，已保留当前稿。`)
    priorFiles[assetId] = bytes
  }
  const updates: Record<string, string> = Object.create(null)
  const canvas = programCanvasEntry(instance, resources.assets)
  const encodedText = (bytes: Uint8Array, text: string) => bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf && !text.startsWith('\uFEFF')
    ? '\uFEFF' + text : text
  for (const [path, text] of Object.entries(changes)) {
    const assetId = files.get(path)
    if (!assetId) throw new Error(`网页原稿中没有「${path}」，只能编辑已有文件。`)
    const bytes = priorFiles[assetId], before = path === original.entry && canvas ? canvas.text : programMemberText(path, bytes)
    if (before === undefined) throw new Error(`「${path}」不能按 UTF-8 文本编辑，可取出网页原稿后处理。`)
    if (text.includes('\0') || /[\uD800-\uDFFF]/u.test(text)) throw new Error(`「${path}」需要有效的 UTF-8 文本。`)
    if (text === before || text === encodedText(bytes, before)) continue
    updates[path] = encodedText(bytes, text)
  }
  if (!Object.keys(updates).length) return { edits: [], readPaths: [], notices: [] }
  // A script-only change must compile with the title already visible on canvas.
  if (canvas?.changed) updates[original.entry] ??= encodedText(priorFiles[files.get(original.entry)!], canvas.text)
  const assetVersions = boundAssets(instance, resources.assets)
  const source = await run({ instance, assetVersions, priorFiles, changes: updates })
  if (source.unavailable) throw new Error(source.unavailable)
  if (!source.original) throw new Error('没有取得修改后的网页原稿，已保留当前稿。')
  const readPaths = ['data', 'authoring', 'implementationOverride'].map(field => ['instances', instanceId, field])
  for (const id of new Set([...Object.keys(priorFiles), ...Object.keys(assetVersions)])) readPaths.push(['assets', id])
  try {
    const { edits } = planProgramAdoption(target, instance, { source, overwrite: canvas?.changed })
    return { edits, readPaths, notices: source.notices }
  } catch (error) {
    if (error instanceof SourceLinkConflict)
      error.message = '工程内的网页源码与采用时的原稿不一致。请直接修改当前网页源码，或先核对两份内容。已保留当前稿。'
    throw error
  }
}
