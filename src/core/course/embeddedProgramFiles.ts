import type { WebData } from '../../components/web/data'
import { tokenizer } from 'acorn'
import type { ComponentEdit } from '../../shared/contracts/component-platform/operations'
import type { ComponentInstance, CourseProjectV10, JsonValue } from '../../shared/contracts/component-platform/project'
import { localModulePath } from '../../components/web/moduleGraph'
import { cssUrlReferences } from '../../shared/composition/projectReferences'
import { analyzeHtmlAuthoringRecords, patchHtmlAuthoringRecords, type HtmlAuthoringRecords } from '../../shared/html/htmlAuthoringRecords'
import { scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import { resourceContentSha256 } from '../../shared/resourceContent'
import { fileResourceMime } from '../../shared/document/fileResourceMime'
import { documentRelativePathSchema } from '../../shared/document/resources'
import type { DocumentResources } from '../../shared/workbench/document'
import type { EmbeddedProgramRunner } from '../../shared/workbench/embeddedProgramFiles'
import { componentSourceFileText } from '../components/compilation/componentCompilationInput'
import { mapHtmlSourceResources } from '../projectFiles/componentPlatform/sourceResources'
import { adoptOriginal, preparedProgramVersion, resolveProgramOriginal, boundAssets, isLinkableProgram, planProgramAdoption, programAdoptedVersion, programContentVersion } from './embeddedProgram'
import { SourceLinkConflict } from './embeddedSourceLink'

export function programMemberPath(path: string): boolean {
  return fileResourceMime(path).startsWith('text/') || /\.(?:svg|jsonl?|xml|map|webmanifest|[cm]ts|scss|less|vue|svelte|glsl|frag|vert)$/i.test(path)
}

export function newProgramMemberIssue(path: string, existing: Iterable<string>) {
  if (!documentRelativePathSchema.safeParse(path).success || !programMemberPath(path))
    return '请输入可编辑的文本文件相对路径，例如 lib/rules.js。'
  const name = path.toLowerCase()
  for (const file of existing) {
    const other = file.toLowerCase()
    if (name === other || name.startsWith(other + '/') || other.startsWith(name + '/'))
      return `「${path}」与已有文件「${file}」路径冲突，请换一个路径。`
  }
}

/** A UTF-8 signature belongs to the file. Editors receive the text without it. */
export function programMemberText(path: string, bytes: Uint8Array): string | undefined {
  if (!programMemberPath(path)) return
  const text = componentSourceFileText(bytes)
  if (text !== null && !text.includes('\0')) return text
}
export function programMemberWithBom(bytes: Uint8Array, text: string) {
  return bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf && !text.startsWith('\uFEFF') ? '\uFEFF' + text : text
}

/** Keep source positions for ordinary text (including deleted text),
 * local presentation and software anchors. The importer owns other markup. */
function canvasFields(html: string, styled?: ReadonlySet<string>) {
  const fields: { start: number; end: number; tag?: string; attribute?: string }[] = []
  let start = 0
  const { tokens } = scanHtmlSource(html)
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if (token.kind === 'text') continue
    // Formatting one run in a mixed paragraph wraps only the exact text.
    // Project that software span with the run, keeping its neighbours intact.
    if (styled && token.kind === 'start-tag' && (token.name === 'span' || token.name === 'tspan')
      && token.attributes?.length === 1 && token.attributes[0]!.name === 'data-cw-author-key'
      && styled.has(token.attributes[0]!.decodedValue ?? '') && tokens[i + 1]?.kind === 'text'
      && tokens[i + 2]?.kind === 'end-tag' && tokens[i + 2]?.name === token.name) {
      i += 2
      continue
    }
    // An external stylesheet can become one style element. Raw text between
    // its tags is owned by that file, not an editable caption.
    if (token.kind === 'raw-text' || token.kind === 'end-tag' && (token.name === 'style' || token.name === 'script')) {
      start = token.span.end
      continue
    }
    fields.push({ start, end: token.span.start })
    if (token.kind === 'start-tag' && token.name !== 'script' && token.name !== 'style' && token.name !== 'link') {
      const at = token.span.end - (token.selfClosing ? 2 : 1)
      for (const attribute of ['style', 'class', 'data-cw-author-key']) {
        const attr = token.attributes?.find(item => item.name === attribute)
        const end = attr?.valueSpan ? attr.valueSpan.end + (attr.quote ? 1 : 0) : attr?.span.end ?? at
        fields.push({ start: attr ? attr.span.start - 1 : at, end, tag: token.name, attribute })
      }
    }
    start = token.span.end
  }
  fields.push({ start, end: html.length })
  return fields
}

type Replacement = { start: number; end: number; value: string }
function replaceFields(text: string, edits: Replacement[]) {
  for (const edit of edits.sort((a, b) => b.start - a.start || b.end - a.end))
    text = text.slice(0, edit.start) + edit.value + text.slice(edit.end)
  return text
}

/** A link becomes a style element and a classic script loses its src. Match
 * these slots in document order, keeping paths on the original side only. */
function codeSlots(html: string) {
  const { tokens } = scanHtmlSource(html)
  return tokens.flatMap((tag, index) => {
    if (tag.kind !== 'start-tag') return []
    const attribute = (key: string) => tag.attributes?.find(item => item.name === key)?.decodedValue
    const linked = tag.name === 'link' && attribute('rel')?.toLowerCase().split(/\s+/).includes('stylesheet')
    if (!linked && tag.name !== 'style' && tag.name !== 'script') return []
    const reference = linked ? attribute('href') : tag.name === 'script' ? attribute('src') : undefined
    const start = tag.span.end, next = tokens[index + 1]
    return [{ css: tag.name !== 'script', reference, start, end: next?.kind === 'raw-text' ? next.span.end : start }]
  })
}

type CodeReference = ReturnType<typeof cssUrlReferences>[number] & { documentRelative?: boolean }
function codeReferences(text: string, css: boolean): CodeReference[] {
  if (css) return cssUrlReferences(text)
  const refs: CodeReference[] = []
  let fetch = false, argument = false
  try {
    for (const token of tokenizer(text, { ecmaVersion: 'latest', sourceType: 'module' })) {
      const value = 'value' in token ? token.value : undefined
      if (token.type.label === 'string' && typeof value === 'string')
        refs.push({ start: token.start, end: token.end, reference: value, documentRelative: argument })
      // fetch("data.json") starts at the document. The literal inside
      // fetch(new URL("data.json", import.meta.url)) starts at the module.
      argument = token.type.label === '(' && (fetch || argument)
      fetch = token.type.label === 'name' && value === 'fetch'
    }
  } catch { return [] }
  return refs
}

/** Reverse literal substitutions only when the captured path identifies
 * the very same resource. Preserve authored quotes, queries and fragments.
 * The caller verifies the reconstructed baseline against the adopted page. */
function projectCode(prior: string, current: string, path: string, css: boolean,
  resource: (ref: CodeReference, path: string) => string | undefined) {
  if (current.includes('guoling-module-url:')) return
  // An expanded @import can belong to several files. Keep its existing
  // projection and edit the actual imported member in the source folder.
  if (css && /@import\b/i.test(prior)) return
  if (!current.includes('cw-resource:')) return { baseline: prior, text: current }
  const live = codeReferences(current, css).filter(ref => ref.reference.startsWith('cw-resource:'))
  if (!live.length) return
  const byResource = new Map(live.map(ref => [ref.reference, current.slice(ref.start, ref.end)]))
  const originals = new Map<string, string>()
  let baseline = prior, text = current
  for (const ref of codeReferences(prior, css).reverse()) {
    const url = resource(ref, path)
    if (!url) continue
    const replacement = byResource.get(url)
    if (!replacement) continue
    const original = prior.slice(ref.start, ref.end)
    if (originals.has(url) && originals.get(url) !== original) return
    originals.set(url, original)
    baseline = baseline.slice(0, ref.start) + replacement + baseline.slice(ref.end)
  }
  for (const ref of live.reverse()) {
    const original = originals.get(ref.reference)
    if (!original) return
    text = text.slice(0, ref.start) + original + text.slice(ref.end)
  }
  if (!text.includes('cw-resource:')) return { baseline, text }
}

/** Only accept the inverse projection if it recovers the complete adopted
 * revision, including its modules, resource identities and untouched markup. */
export function programCanvasEntry(instance: ComponentInstance, assets: DocumentResources['assets'], intent: 'inspect' | 'materialize' = 'inspect') {
  const folder = instance.authoring?.programOriginal
  const file = folder?.files.find(item => item.path === folder.entry)
  const adopted = programAdoptedVersion(instance)
  if (!folder || !file || !assets[file.assetId] || !adopted) return
  const entry = programMemberText(file.path, assets[file.assetId])
  if (entry === undefined) return
  const data = instance.data
  if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.html !== 'string') return
  const versions = boundAssets(instance, assets)
  const changed = new Map<string, string>()
  if (programContentVersion(data, versions) === adopted) return { text: entry, changed, baseline: data.html }

  // Software-owned records are removed before import, not ordinary script slots.
  const original = analyzeHtmlAuthoringRecords(entry), source = original.source
  const files = new Map(folder.files.map(item => [item.path, assets[item.assetId]]))
  const urls = new Map<string, string>()
  const resource = ({ reference, documentRelative }: CodeReference, path: string) => {
    const name = reference.split(/[?#]/, 1)[0]
    const local = documentRelative ? localModulePath(name.replace(/^\/(?!\/)/, ''), folder.entry, true)
      : localModulePath(name, path, true)
    const bytes = local && files.get(local)
    if (!local || !bytes) return
    if (!urls.has(local)) urls.set(local, 'cw-resource:' + resourceContentSha256(bytes))
    return urls.get(local)! + (reference.match(/#.*$/)?.[0] ?? '')
  }
  // When import only substituted local URLs, the whole HTML is still the
  // author's entry. It may have acquired new sections since adoption. Invert
  // those same URLs in the current document, independent of DOM positions.
  if (!data.modules && data.resourceBindings && typeof data.resourceBindings === 'object' && !Array.isArray(data.resourceBindings)) {
    const bindings = data.resourceBindings, used: Record<string, string> = {}
    const paths = new Map<string, string | undefined>()
    const baseline = mapHtmlSourceResources(source, reference => {
      const url = resource({ reference, start: 0, end: 0 }, folder.entry)
      if (!url) return
      const id = bindings[url]
      if (typeof id !== 'string' || url !== 'cw-resource:' + versions[id]) return
      used[url] = id
      paths.set(id, paths.has(id) && paths.get(id) !== reference ? undefined : reference)
      return url
    })
    if (paths.size && programContentVersion({ html: baseline, resourceBindings: used }, versions) === adopted) {
      const current = mapHtmlSourceResources(data.html, reference => {
        const id = bindings[reference]
        if (typeof id === 'string' && reference.startsWith('cw-resource:')) return paths.get(id)
      })
      if (!current.includes('cw-resource:') && !current.includes('guoling-module-url:')) {
        const text = current === source ? entry : source === entry ? current
          : patchHtmlAuthoringRecords(current, original.authoringRecords, { sources: original.frameSources })
        if (text !== entry) changed.set(folder.entry, text)
        return { text, changed, baseline }
      }
    }
  }
  const raw = canvasFields(source)
  let live = canvasFields(data.html)
  if (raw.length !== live.length) {
    const styled = Object.entries(instance.authoring?.records ?? {}).flatMap(([key, record]) =>
      record.kind === 'text' && record.overrides.style && !source.includes('data-cw-author-key="' + key + '"') ? [key] : [])
    if (styled.length) live = canvasFields(data.html, new Set(styled))
  }
  if (raw.length !== live.length) return
  const apply: Replacement[] = [], undo: Replacement[] = []
  for (let index = raw.length - 1; index >= 0; index--) {
    const from = raw[index]!, to = live[index]!
    if (from.tag !== to.tag || from.attribute !== to.attribute) return
    if (from.start === from.end && to.start === to.end) continue
    const before = source.slice(from.start, from.end), current = data.html.slice(to.start, to.end)
    if (before === current) continue
    // The canvas only appends its own key to a previously unkeyed element.
    if (from.attribute === 'data-cw-author-key' && (before || !/^ data-cw-author-key="[^"]+"$/.test(current))) return
    if (from.attribute === 'style' && current.includes('cw-resource:')) continue
    undo.push({ ...to, value: before })
    apply.push({ ...from, value: current })
  }
  let text = replaceFields(source, apply), baseline = replaceFields(data.html, undo)
  const result = () => {
    if (text === source) return { text: entry, changed, baseline }
    const edited = entry === source ? text : patchHtmlAuthoringRecords(text, original.authoringRecords, { sources: original.frameSources })
    changed.set(folder.entry, edited)
    return { text: edited, changed, baseline }
  }
  if (programContentVersion({ ...data, html: baseline }, versions) === adopted) return result()

  const seen = new Map<string, string | undefined>()
  const project = (path: string, current: string, css: boolean) => {
    const bytes = files.get(path), prior = bytes && programMemberText(path, bytes)
    if (prior === undefined || path === folder.entry) return
    const edit = projectCode(prior, current, path, css, resource)
    // Two consumers of one file cannot be made different by changing that file.
    if (seen.has(path) && seen.get(path) !== edit?.text) {
      if (intent === 'materialize') throw new Error('「' + path + '」在同一网页的多处引用有不同修改。请先在当前网页源码中核对这些引用。已保留当前稿。')
      return false
    }
    seen.set(path, edit?.text)
    if (edit && edit.text !== prior) changed.set(path, edit.text)
    return edit?.baseline
  }
  const bodies = codeSlots(text), inlined = codeSlots(baseline)
  if (bodies.length !== inlined.length) return
  for (let i = bodies.length - 1; i >= 0; i--) {
    const from = bodies[i]!, to = inlined[i]!
    if (from.css !== to.css) return
    if (to.reference !== undefined) continue
    const current = baseline.slice(to.start, to.end)
    if (from.reference !== undefined) {
      const path = localModulePath(from.reference.split(/[?#]/, 1)[0], folder.entry, true)
      if (!path) continue
      const prior = project(path, current, from.css)
      if (prior === false) return
      if (prior !== undefined) baseline = baseline.slice(0, to.start) + prior + baseline.slice(to.end)
    } else {
      const prior = text.slice(from.start, from.end)
      if (prior === current) continue
      const edit = projectCode(prior, current, folder.entry, from.css, resource)
      if (!edit) continue
      text = text.slice(0, from.start) + edit.text + text.slice(from.end)
      baseline = baseline.slice(0, to.start) + edit.baseline + baseline.slice(to.end)
    }
  }
  const modules = data.modules && typeof data.modules === 'object' && !Array.isArray(data.modules) ? { ...data.modules } : {}
  for (const [name, current] of Object.entries(modules)) {
    if (typeof current !== 'string') continue
    const path = localModulePath(name, folder.entry, true)
    if (!path) continue
    const prior = project(path, current, /\.css$/i.test(path))
    if (prior === false) return
    if (prior !== undefined) modules[name] = prior
  }
  if (programContentVersion({ ...data, html: baseline, modules }, versions) === adopted) return result()
}

/** Only carry local field edits when the same markup still identifies the field.
 * A different script body does not move a field. Structural conflicts keep the draft intact. */
function reapplyViewFields(base: string, local: string, incoming: string) {
  if (base === local || local === incoming) return incoming
  if (base === incoming) return local
  const conflict = () => { throw new Error('共享源码和展示中的手改无法合并，请核对相同位置。已保留当前稿。') }
  const tags = (html: string) => scanHtmlSource(html).tokens
    .filter(token => token.kind === 'start-tag' || token.kind === 'end-tag')
    .map(token => html.slice(token.span.start, token.span.end))
  if (JSON.stringify(tags(base)) !== JSON.stringify(tags(incoming))) return conflict()
  const before = canvasFields(base), current = canvasFields(local), after = canvasFields(incoming)
  if (before.length !== current.length || before.length !== after.length) return conflict()
  const undo: Replacement[] = [], apply: Replacement[] = []
  for (const [i, field] of before.entries()) {
    const from = current[i], to = after[i]
    const old = base.slice(field.start, field.end), value = local.slice(from.start, from.end)
    if (value === old) continue
    const next = incoming.slice(to.start, to.end)
    if (field.tag !== to.tag || field.attribute !== to.attribute || next !== old && next !== value) return conflict()
    undo.push({ ...from, value: old })
    apply.push({ ...to, value })
  }
  if (replaceFields(local, undo) !== base) return conflict()
  return replaceFields(incoming, apply)
}

type ProgramFilesTarget = { project: CourseProjectV10; resources: DocumentResources }

export async function planProgramMemberEdit(target: ProgramFilesTarget, instanceId: string,
  changes: Record<string, string | null>, run: EmbeddedProgramRunner, newFiles?: Record<string, string>,
  adoptedTextKeys?: readonly string[]) {
  const plan = await planProgramRevision(target, instanceId, changes, run, newFiles)
  if (!adoptedTextKeys?.length || !plan.edits.length) return plan
  // Use the records after reconciliation. Only this view's explicitly authored
  // text has moved into source; its styling still follows the new baseline.
  editProgramRecords(plan.edits, target.project.instances[instanceId]!, records => {
    for (const key of adoptedTextKeys) {
      const record = records[key]
      if (record?.kind !== 'text' || record.overrides.text === undefined) continue
      const { text, ...overrides } = record.overrides
      if (Object.keys(overrides).length) records[key] = { ...record, binding: { ...record.binding, baseline: text }, overrides }
      else delete records[key]
    }
  })
  return plan
}

export function editProgramRecords(edits: ComponentEdit[], instance: ComponentInstance,
  change: (records: HtmlAuthoringRecords) => void) {
  const instanceId = instance.id, previous = instance.authoring?.records
  const update = edits.find((edit): edit is Extract<ComponentEdit, { type: 'authoring.set' }> =>
    edit.type === 'authoring.set' && edit.instanceId === instanceId && edit.path.length === 1 && edit.path[0] === 'records')
  const records = { ...(update ? update.value as unknown as typeof previous : previous) }
  change(records)
  const value = records as unknown as JsonValue
  if (update) update.value = value
  else edits.push({ type: 'authoring.set', instanceId, path: ['records'], value })
}

/** Replace the common folder from one captured entry and its dependencies. No live link. */
export function planSharedProgramImport(target: ProgramFilesTarget, instanceId: string, read: EmbeddedProgramRunner) {
  return planProgramRevision(target, instanceId, null, read)
}

/** One program revision supplies both the editable folder and the running page. */
async function planProgramRevision(target: ProgramFilesTarget,
  instanceId: string, changes: Record<string, string | null> | null, run: EmbeddedProgramRunner, newFiles?: Record<string, string>):
  Promise<{ edits: ComponentEdit[]; readPaths: string[][]; notices: string[]
    diagnostics?: Awaited<ReturnType<EmbeddedProgramRunner>>['diagnostics'] }> {
  const { project, resources } = target
  const view = project.instances[instanceId]
  if (!view || !isLinkableProgram(project, view)) throw new Error('当前网页程序已移除。')
  const shared = view.authoring?.programView?.assetId
  if (!changes && !shared) throw new Error('此网页已不再共享，请刷新原件列表。')
  const instance = resolveProgramOriginal(project, view)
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
  const updates: Record<string, string | null> = Object.create(null)
  const canvas = shared ? undefined : programCanvasEntry(instance, resources.assets, 'materialize')
  for (const [path, text] of Object.entries(newFiles ?? {})) {
    const issue = newProgramMemberIssue(path, [...files.keys(), ...Object.keys(updates)])
    if (issue) throw new Error(issue)
    updates[path] = text
  }
  for (const [path, text] of Object.entries(changes ?? {})) {
    const assetId = files.get(path)
    if (!assetId) throw new Error(`网页原稿中没有「${path}」，只能编辑已有文件。`)
    const bytes = priorFiles[assetId], before = canvas?.changed.get(path) ?? programMemberText(path, bytes)
    if (before === undefined) throw new Error(`「${path}」不能按 UTF-8 文本编辑，可取出网页原稿后处理。`)
    if (text === null) {
      if (path === original.entry) throw new Error('不能移除网页入口。')
      updates[path] = null
      continue
    }
    if (text === before || text === programMemberWithBom(bytes, before)) continue
    updates[path] = programMemberWithBom(bytes, text)
  }
  for (const [path, text] of Object.entries(updates)) {
    if (text === null) continue
    if (text.includes('\0') || /[\uD800-\uDFFF]/u.test(text)) throw new Error(`「${path}」需要有效的 UTF-8 文本。`)
  }
  if (changes && !Object.keys(updates).length) return { edits: [], readPaths: [], notices: [] }
  for (const [path, text] of canvas?.changed ?? []) if (!(path in updates))
    updates[path] = programMemberWithBom(priorFiles[files.get(path)!], text)
  const assetVersions = boundAssets(instance, resources.assets)
  const baseline = shared ? new TextDecoder().decode(resources.assets[shared]) : undefined
  const input = baseline === undefined ? instance : { ...instance, data: { ...instance.data as WebData, html: baseline } }
  const source = await run({ instance: input, assetVersions, priorFiles, changes: updates })
  if (source.unavailable) throw new Error(source.unavailable)
  if (!source.original) throw new Error('没有取得修改后的网页原稿，已保留当前稿。')
  const readPaths = ['data', 'authoring', 'implementationOverride'].map(field => ['instances', instanceId, field])
  for (const id of new Set([...Object.keys(priorFiles), ...Object.keys(assetVersions)])) readPaths.push(['assets', id])
  if (shared && baseline !== undefined) {
    const edits: ComponentEdit[] = []
    const previous = project.assets[shared]
    const next = source.data as WebData
    if (!next || !source.edits) throw new Error('无法更新共享网页。')
    const directory = adoptOriginal(target, original, source, edits, preparedProgramVersion(source, assetVersions))
    const bytes = new TextEncoder().encode(next.html)
    edits.push({ type: 'asset.replace', expectedBytes: resources.assets[shared], bytes,
      asset: { ...previous, programDirectory: directory, byteLength: bytes.length } })
    for (const edit of source.edits) if (edit.type === 'asset.add') edits.push(edit)
    // A concurrent placement must also receive this same revision.
    readPaths.push(['@sourceReaders', shared], ['assets', shared])
    for (const item of Object.values(project.instances)) {
      if (item.authoring?.programView?.assetId !== shared) continue
      readPaths.push(['instances', item.id, 'authoring'], ['instances', item.id, 'data'])
      const data = item.data as WebData
      if (programContentVersion({ ...data, html: baseline }, boundAssets(item, resources.assets)) !== original.adopted)
        throw new Error('有展示单独修改过模块或资源，请先核对。已保留当前稿。')
      const html = reapplyViewFields(baseline, data.html, next.html)
      edits.push({ type: 'data.set', instanceId: item.id, path: [], value: { ...data, html,
        modules: next.modules ?? {}, resourceBindings: next.resourceBindings ?? {}, resourceSources: next.resourceSources ?? [] } })
    }
    return { edits, readPaths, notices: source.notices, diagnostics: source.diagnostics }
  }
  try {
    const { edits } = planProgramAdoption(target, instance, { source, overwrite: !!canvas?.changed.size })
    return { edits, readPaths, notices: source.notices, diagnostics: source.diagnostics }
  } catch (error) {
    if (error instanceof SourceLinkConflict)
      error.message = '工程内的网页源码与采用时的原稿不一致。请直接修改当前网页源码，或先核对两份内容。已保留当前稿。'
    throw error
  }
}
