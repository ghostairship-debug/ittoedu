import type { ProjectData } from './guolingProject'
import type { ProjectEditInput } from './projectEdit'
import { analyzeProgramRoutes } from '../../shared/html/programRoutes'
import { scripts, syntax } from '../../shared/html/programRouteSyntax'
import { textRecordDeclarations } from '../../shared/html/programDataRows'
import { programReadingKey } from './guolingLinkageTargets'
import { sharedPageSource } from './sharedPageSource'
import { sharedPageTitle } from './sharedPageImport'

type Page = ProjectData['deck']['pages'][number]
type StructureEdit = Extract<ProjectEditInput['operations'][number], { op: 'page.move' | 'page.duplicate' | 'page.remove' }>
type Source = NonNullable<ReturnType<typeof sharedPageSource>>

function mismatch(): never {
  throw new Error('网页的页面结构已经变化，请重新定位后再编辑。')
}

// Resolve the actual object selected by the program or collection editor.
// Different lists in the same script may reuse the same row ID.
function pageRecord(source: string, row: Source['pages'][number]) {
  const range = row.sourceRange
  const plan = range ? undefined : analyzeProgramRoutes(source)
  const page = plan?.pages.find(item => item.id === row.id)
  if (!range && !page) return
  const ast = plan?.ast ?? syntax(scripts(source, 'html').inputs)
  return textRecordDeclarations(ast).find(({ node }) => {
    if (!range) return node === page?.node
    const { offset } = ast.script(node)
    return offset + node.start === range.from && offset + node.end === range.to
  })
}

// Apply a multi-selection as one permutation. Moving a group past an
// independent page without changing its own sequence costs no source parse.
export function updateSharedPageSources(before: ProjectData, draft: ProjectData, edits: ProjectEditInput['operations']) {
  const groups = new Map<string, StructureEdit[]>()
  let owners: Map<string, string> | undefined
  for (const edit of edits) {
    if (edit.op !== 'page.move' && edit.op !== 'page.duplicate' && edit.op !== 'page.remove') continue
    owners ??= new Map(before.deck.pages.flatMap(p => p.view ? [[p.id, p.view.group] as const] : []))
    const owner = owners.get(edit.pageId)
    if (!owner) continue
    if (edit.op === 'page.duplicate') owners.set(edit.newPageId, owner)
    const list = groups.get(owner) ?? []
    list.push(edit)
    groups.set(owner, list)
  }
  for (const [group, ops] of groups) {
    const belongs = (p: Page) => p.view?.group === group
    const prior = before.deck.pages.filter(belongs)
    const pages = draft.deck.pages.filter(belongs)
    // Removing the complete program is a placement removal. Keep its
    // original intact for other uses, like an ordinary page source.
    if (!pages.length || prior.length === pages.length && prior.every((p, i) => p.id === pages[i].id)) continue
    updateGroup(draft, prior, pages, ops)
  }
}

function updateGroup(draft: ProjectData, prior: Page[], pages: Page[], ops: StructureEdit[]) {
  const { path, view } = prior[0]
  let html = draft.files[path]
  if (!view || typeof html !== 'string' || pages.some(p => p.path !== path || p.view?.kind !== view.kind)) mismatch()
  let plan: Source = sharedPageSource(html) ?? mismatch()
  const original = plan
  // Map each current row, including unplaced rows, back to the initial
  // redirect choices. A copy inherits the outgoing links of its source.
  const origins = original.pages.map(page => page.id)
  // Source handles may be offsets, invalidated by just one changed byte.
  // Re-read handles after each structural write. The draft is published
  // once, including layers.
  if (plan.kind !== view.kind) mismatch()
  // A cross-project transfer can place only some rows of the program.
  // Keep unplaced rows in the source when reordering those placements.
  const sequence = new Array<string | undefined>(plan.pages.length).fill(undefined)
  for (const page of prior) {
    const { index, key } = page.view!
    if (!plan.pages[index] || sequence[index] || key !== undefined && key !== plan.pages[index].key) mismatch()
    sequence[index] = page.id
  }
  const expected = pages.map(p => p.id)
  function commit(source: string | undefined) {
    if (!source) throw new Error('无法同步网页中的页面和跳转，已保留原稿。')
    const next = sharedPageSource(source)
    if (!next || next.kind !== plan.kind || next.pages.length !== sequence.length) mismatch()
    plan = next
    html = draft.files[path] = source
  }
  for (const op of ops) {
    if (op.op === 'page.move') continue
    const index = sequence.indexOf(op.pageId)
    const row = plan.pages[index] ?? mismatch()
    if (plan.structureIssue || plan.orderIssue) throw new Error(plan.structureIssue ?? plan.orderIssue)
    const changed = draft.bindings.links.some(link => link.to.path === path) ? new Map<string, string | null>() : undefined
    const record = changed && (row.sourceRange || row.fields?.length) ? pageRecord(html, row) : undefined
    if (op.op === 'page.duplicate') {
      if (row.copyIssue || !row.copyId) throw new Error(row.copyIssue ?? '原网页中的这一页无法独立复制。')
      const copy = pages.find(p => p.id === op.newPageId)
      const title = copy && copy.title !== row.title && copy.title !== row.title + ' 副本' ? copy.title : undefined
      sequence.splice(index + 1, 0, op.newPageId)
      origins.splice(index + 1, 0, origins[index])
      commit(plan.update({ kind: 'duplicate', id: row.id, title }, undefined, changed))
      if (copy && !title) {
        const label = plan.pages[index + 1].title
        copy.title = sharedPageTitle(label === row.title ? row.title + ' 副本' : label, index + 1)
      }
    } else {
      if (row.deleteIssue) throw new Error(row.deleteIssue)
      const redirects: Record<string, string> = Object.create(null)
      const keys = new Map<string | undefined, string[]>()
      for (const link of original.fixed) {
        if (link.target !== origins[index] || link.pageId === link.target) continue
        if (!keys.has(link.pageId)) keys.set(link.pageId, [])
        keys.get(link.pageId)!.push(link.key)
      }
      const owners = new Map(plan.pages.map((page, i) => [page.id, origins[i]]))
      const seen = new Map<string | undefined, number>()
      for (const link of plan.fixed) {
        if (link.target !== row.id || link.pageId === row.id) continue
        const owner = link.pageId === undefined ? undefined : owners.get(link.pageId) ?? mismatch()
        const i = seen.get(link.pageId) ?? 0
        seen.set(link.pageId, i + 1)
        const key = keys.get(owner)?.[i]
        const target = key !== undefined && op.redirect && Object.hasOwn(op.redirect, key) ? op.redirect[key] : undefined
        if (!target || target === op.pageId || !expected.includes(target) || !sequence.includes(target))
          throw new Error('请为「' + link.label + '」选择同一网页中保留的目标页。')
        redirects[link.key] = plan.pages[sequence.indexOf(target)].id
      }
      sequence.splice(index, 1)
      origins.splice(index, 1)
      commit(plan.update({ kind: 'delete', id: row.id }, redirects, changed))
    }
    if (record && changed) {
      const twin = op.op === 'page.duplicate' ? pageRecord(html, plan.pages[index + 1]) : undefined
      for (const [name, field] of record.fields) {
        const key = programReadingKey(record.id, name)
        if (op.op === 'page.remove') changed.set(key, null)
        // A rewritten title belongs to the new page and is no longer the linked text.
        else if (twin && twin.fields.get(name)?.value === field.value) changed.set(key, programReadingKey(twin.id, name))
      }
    }
    // The source path stays the same. Use the identities allocated by this edit.
    if (changed?.size) {
      draft.bindings.links = draft.bindings.links.flatMap(link => {
        const field = link.to.path === path ? changed.get(link.to.field) : undefined
        if (field === undefined) return [link]
        if (field === null) return []
        return [link, { ...structuredClone(link), id: crypto.randomUUID(), to: { ...link.to, field } }]
      })
    }
  }
  let slot = 0
  const wanted = sequence.map(id => id && expected[slot++])
  if (slot !== pages.length) mismatch()
  // Some programs have fixed business order. Their GLX placements can
  // still move without rewriting the program's own ordinal references.
  if (!plan.orderIssue && wanted.some((id, i) => id !== sequence[i])) {
    const ids = wanted.map((id, i) => plan.pages[id ? sequence.indexOf(id) : i]?.id ?? mismatch())
    commit(plan.update({ kind: 'order', ids }))
    sequence.splice(0, sequence.length, ...wanted)
  }
  for (const page of pages) {
    const index = sequence.indexOf(page.id)
    const row = plan.pages[index] ?? mismatch()
    page.view = { group: view.group, kind: view.kind, index, ...(row.key && { key: row.key }), ...(page.view?.partial && { partial: true as const }) }
  }
}
