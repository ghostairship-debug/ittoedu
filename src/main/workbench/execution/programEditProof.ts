import { equalComponentValue } from '../../../shared/componentValue'
import { programCanvasEntry, programMemberText } from '../../../core/course/embeddedProgramFiles'
import { createHtmlSourceLocator, hasHtmlItemAddress } from '../../../shared/html/htmlSourceLocator'
import { indexHtmlElements, scanHtmlSource, type HtmlSpan } from '../../../shared/html/htmlSourceScanner'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { ToolTarget } from '../../../shared/workbench/tools'

/** Source facts only. The renderer owns computed layout, live data and interactions. */
export interface ProgramEditProof {
  beforeRevision: number
  revision: number
  stylesChanged: boolean
  changed: string[]
  unchanged: string[]
  selectedText?: string[]
  unverified?: string[]
  members?: { changed: string[]; totalChanged: number; unchanged: number }
}

function page(snapshot: DocumentSnapshot) {
  if (snapshot.model.kind !== 'course-v10') return
  const { project } = snapshot.model
  const id = project.entry?.rootInstanceId
  if (!id || project.rootIds.length !== 1) return
  const instance = project.instances[id], data = instance?.data
  if (!instance || !data || typeof data !== 'object' || Array.isArray(data) || typeof data.html !== 'string'
    || instance.authoring?.programLink) return
  const source = data.html, { tokens } = scanHtmlSource(source)
  const read = (span: HtmlSpan) => source.slice(span.start, span.end)
  const { elements } = indexHtmlElements(source, tokens)
  const markup = (match: RegExp) => elements.filter(el => match.test(el.name)).map(el => read(el.full))
  const handlers = tokens.flatMap(t => (t.attributes ?? []).filter(a => /^on[a-z]/.test(a.name))
    .map(a => [t.name, t.attributes?.find(attr => attr.name === 'id')?.decodedValue, a.name, a.decodedValue]))
  const records = instance.authoring?.records ?? {}
  const files = instance.authoring?.programOriginal?.files
  // A pending canvas edit can first be materialized into the author files by
  // this very transaction. Compare the same effective files project.read saw.
  const assets = snapshot.model.resources.assets
  const pending = files && files.length > 1 ? programCanvasEntry(instance, assets)?.changed : undefined
  const members = new Map(files?.map(({ path, assetId }) =>
    [path, { version: project.assets[assetId]?.programFileVersion, pending: pending?.get(path),
      text: () => assets[assetId] && programMemberText(path, assets[assetId]) }] as const))
  const cssFile = /\.(?:css|less|s[ac]ss)(?:[?#]|$)/i
  const styles = {
    css: data.css, blocks: markup(/^style$/),
    attributes: tokens.flatMap(t => {
      if (t.kind !== 'start-tag') return []
      if (t.name === 'link' && t.attributes?.some(a => a.name === 'rel' && /\bstylesheet\b/i.test(a.decodedValue ?? '')))
        return [read(t.span)]
      const values = t.attributes?.filter(a => a.name === 'style' || a.name === 'class' || a.name === 'id')
      return values?.length ? [JSON.stringify([t.name, ...values.map(a => [a.name, a.decodedValue])])] : []
    }),
    files: Object.fromEntries((instance.authoring?.programOriginal?.files ?? [])
      .filter(file => cssFile.test(file.path)).map(file => [file.path, project.assets[file.assetId]?.programFileVersion ?? file.assetId])),
    modules: data.modules && typeof data.modules === 'object' && !Array.isArray(data.modules)
      ? Object.fromEntries(Object.entries(data.modules).filter(([path]) => cssFile.test(path))) : {},
    overrides: Object.fromEntries(Object.entries(records).filter(([, record]) => record.overrides.style)
      .map(([key, record]) => [key, record.overrides.style])),
  }
  return { id, locator: createHtmlSourceLocator(source), records, elements, read, members,
    headings: markup(/^(?:title|h[1-6])$/), scripts: markup(/^script$/), handlers, modules: data.modules,
    styles }
}

/** Whether a style or its source selector inputs changed. This decides when
 * to measure, not whether the new cascade looks right. */
export function programStylesChanged(before: DocumentSnapshot, after: DocumentSnapshot): boolean {
  if (before.documentId !== after.documentId || before.epoch !== after.epoch) return false
  const a = page(before), b = page(after)
  return !!a && !!b && a.id === b.id && !equalComponentValue(a.styles, b.styles)
}

/** Compare the actual two revisions. Never use the last saved file as a
 * proxy for a user's pending changes, or assume identical text is an address. */
export function programEditProof(before: DocumentSnapshot, after: DocumentSnapshot,
  selection: readonly ToolTarget[]): ProgramEditProof | undefined {
  if (before.documentId !== after.documentId || before.epoch !== after.epoch || before.revision > after.revision) return
  const a = page(before), b = page(after)
  if (!a || !b || a.id !== b.id) return
  const changed: string[] = [], unchanged: string[] = [], selectedText: string[] = []
  const unverified = new Set<string>()
  const compare = (name: string, left: unknown, right: unknown) =>
    (equalComponentValue(left, right) ? unchanged : changed).push(name)
  const parts = (name: string, left: unknown[], right: unknown[]) => {
    if (left.length || right.length) compare(name, left, right)
  }
  parts('标题源码', a.headings, b.headings)
  parts('脚本源码', a.scripts, b.scripts)
  parts('事件属性', a.handlers, b.handlers)
  if (a.modules || b.modules) compare('程序模块', a.modules, b.modules)
  const stylesChanged = !equalComponentValue(a.styles, b.styles)
  if (stylesChanged) changed.push('样式或选择器属性')
  // Prepared entry HTML can inline a changed dependency. Use the adopted
  // author files to distinguish the actual edit from that rebuilt projection.
  const names = new Set([...a.members.keys(), ...b.members.keys()])
  const changedFiles: string[] = []
  let unchangedFiles = 0
  if (names.size > 1) for (const name of names) {
    const left = a.members.get(name), right = b.members.get(name)
    if (!left || !right) { changedFiles.push(name); continue }
    const compareText = left.pending !== undefined || right.pending !== undefined
    const oldValue = compareText ? left.pending ?? left.text() : left.version
    const newValue = compareText ? right.pending ?? right.text() : right.version
    if (oldValue === undefined || newValue === undefined) unverified.add('部分作者文件版本')
    else if (oldValue === newValue) unchangedFiles++
    else changedFiles.push(name)
  }

  const prior = Object.entries(a.records)
  const positions = prior.filter(([, record]) => record.overrides.geometry)
  if (positions.length) {
    compare('已有位置覆盖', positions.map(([, record]) => record.overrides.geometry),
      positions.map(([key]) => b.records[key]?.overrides.geometry))
    for (const [key] of positions) {
      const current = b.records[key]
      if (!current || current.scope?.['document:path'] || !b.locator.locateAuthorRecord(current, key)) {
        unverified.add('位置覆盖与页面元素的对应')
        break
      }
    }
  }
  if (prior.length || Object.keys(b.records).length) compare('作者覆盖记录', a.records, b.records)

  const tags = new Set<string>(), oldTargets = new Set<number>(), newTargets = new Set<number>()
  let allLocated = true, textChanged = false
  for (const target of selection) {
    if (target.kind !== 'course-instance' || target.instanceId !== a.id || !target.authorField) continue
    const { kind, authorKey, binding, scope } = target.authorField
    const tag = binding?.path.at(-1)?.tag
    if (!authorKey || !binding || !tag || scope?.['document:path'] || target.stateId
      || binding.context?.length || binding.textSlot) {
      unverified.add('动态或嵌套选区')
      allLocated = false
      continue
    }
    const record = { kind, binding, scope, overrides: a.records[authorKey]?.overrides ?? {} }
    const from = a.locator.locateAuthorRecord(record, authorKey)
    const to = b.locator.locateAuthorRecord(record, authorKey, true)
    if (!from || !to || to.path.at(-1)?.tag !== tag) {
      unverified.add('选区源码')
      allLocated = false
      continue
    }
    tags.add(tag)
    oldTargets.add(from.elementSpan.start)
    newTargets.add(to.elementSpan.start)
    if (kind !== 'text') continue
    const attrs = binding.path.at(-1)?.attributes
    const stable = attrs?.id || attrs?.['data-cw-author-key'] || hasHtmlItemAddress(record)
    if (!stable && from.value !== to.value) {
      unverified.add('无稳定标识的选区文字')
      allLocated = false
      continue
    }
    const current = b.records[authorKey]
    if (current && (current.binding.context?.length || current.binding.textSlot ||
      b.locator.locateAuthorRecord(current, authorKey)?.valueSpan?.start !== to.valueSpan?.start)) {
      unverified.add('选区文字覆盖')
      continue
    }
    const text = current?.overrides.text ?? to.value
    if (text !== (a.records[authorKey]?.overrides.text ?? from.value)) textChanged = true
    if (selectedText.length < 6 && text.length <= 140) selectedText.push(text)
  }
  if (textChanged) changed.push('选区文字')
  // A peer's exact markup can be unchanged even when shared CSS changed.
  // Report only what was compared, never infer visible color or behavior.
  if (tags.size && allLocated) {
    const peers = (doc: typeof a, targets: Set<number>) => doc.elements.filter(el =>
      tags.has(el.name) && !targets.has(el.full.start)).map(el => doc.read(el.full))
    parts('未选同标签元素源码', peers(a, oldTargets), peers(b, newTargets))
  }
  return { beforeRevision: before.revision, revision: after.revision, stylesChanged, changed, unchanged,
    ...(names.size > 1 && { members: { changed: changedFiles.slice(0, 6), totalChanged: changedFiles.length, unchanged: unchangedFiles } }),
    ...(selectedText.length && { selectedText }), ...(unverified.size && { unverified: [...unverified] }) }
}
