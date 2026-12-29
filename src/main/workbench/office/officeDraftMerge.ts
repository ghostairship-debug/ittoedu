import { Buffer } from 'node:buffer'
import { XMLSerializer } from '@xmldom/xmldom'
import { strToU8 } from 'fflate'
import { descendants, NS, OfficePackage, replaceTextRange, textOf } from './officePackage'
import { OfficeDraftMergeConflict } from './officeDraftMergeError'
import { inspectPptx, objects, orderedSlides, shapeElements } from './pptxContent'
import { applyDocxRunStyle } from './docxDirectFormatting'
import { inspectPartRelationships, validateOfficePackageChanges } from './officeNativeDependencies'
import { address, recalculateXlsx, sheets, updateDimension } from './xlsxContent'
import { applyXlsxEdits } from './xlsxProductivity'
import { assertXlsxValidationChanges } from './xlsxRuleEngine'
import type { OfficeContentResult } from '../../../shared/workbench/officeFiles'
import { documentSourceEdits, documentSourceReplacement, mergedDocumentSource, planDocumentSourceMerge } from '../../../shared/document/sourceMerge'
import type { OfficeObjectEdit } from '../../../shared/workbench/officeObjectEdit'
import { compareXlsxStyleEdit, editXlsxObject } from './xlsxObjectCompiler'

const xmlns = 'http://www.w3.org/2000/xmlns/'
const xmlSpace = 'http://www.w3.org/XML/1998/namespace'
const equalBytes = (left?: Uint8Array, right?: Uint8Array) => left === right
  || left !== undefined && right !== undefined && Buffer.from(left.buffer, left.byteOffset, left.byteLength).equals(right)
const element = (node: Node): node is Element => node.nodeType === 1
const qualified = (value: Element | Attr) => `{${value.namespaceURI ?? ''}}${value.localName}`
const attributes = (value: Element) => new Map(Array.from(value.attributes)
  .filter(attr => attr.namespaceURI !== xmlns).map(attr => [qualified(attr), attr]))
const childNodes = (value: Element) => {
  const nodes = Array.from(value.childNodes)
  return nodes.some(element) && value.getAttributeNS(xmlSpace, 'space') !== 'preserve'
    ? nodes.filter(node => node.nodeType !== 3 || !!node.nodeValue?.trim()) : nodes
}
const sameOrder = (left: string[], right: string[]) => left.length === right.length && left.every((id, index) => id === right[index])
const conflict = (location: string, reason: string): never => { throw new OfficeDraftMergeConflict(location, reason) }
/** Only matched leaf values can be selected individually. Ambiguous owners
 * and shared indices still take the original structural conflict path. */
export type OfficeValueResolver = (field: { location: string; label?: string; base: string; proposed: string; latest: string }) => 'proposed' | 'latest'

const objectPath = /\/(?:[\w.-]+:)?(?:sp|pic|graphicFrame|grpSp|cxnSp)\[([^\]]+)\]/g
const objectFields: Record<string, string> = {
  x: '横坐标', y: '纵坐标', cx: '宽度', cy: '高度', rot: '旋转', flipH: '水平翻转', flipV: '垂直翻转',
  sz: '字号', b: '粗体', i: '斜体', u: '下划线', typeface: '字体', name: '名称', descr: '描述',
  l: '左裁剪', t: '上裁剪', r: '右裁剪', w: '线宽', val: '颜色或样式',
}
function selectableObjectAttribute(node: Element, attr: Attr) {
  if (attr.namespaceURI || !Object.hasOwn(objectFields, attr.name)) return false
  if (node.namespaceURI === NS.slide) return node.localName === 'cNvPr' || node.localName === 'xfrm'
  return node.namespaceURI === NS.drawing && ['off', 'ext', 'xfrm', 'srcRect', 'rPr', 'defRPr', 'endParaRPr',
    'latin', 'ea', 'cs', 'srgbClr', 'schemeClr', 'alpha', 'ln', 'prstDash'].includes(node.localName)
}

function relationshipUses(xml: Document) {
  const counts = new Map<string, number>()
  for (const node of Array.from(xml.getElementsByTagName('*'))) {
    for (const attribute of Array.from(node.attributes)) if (attribute.namespaceURI === NS.officeRelationship)
      counts.set(attribute.value, (counts.get(attribute.value) ?? 0) + 1)
  }
  return counts
}

function assertNewRelationshipInputs(base: OfficePackage, proposed: OfficePackage, latest: OfficePackage,
  owner: string, latestOwner = owner, baseOwner = owner) {
  if (!/\.xml$/i.test(owner) || !proposed.parts[owner]) return
  const before = base.parts[baseOwner] ? relationshipUses(base.xml(baseOwner)) : new Map<string, number>()
  const added = [...relationshipUses(proposed.xml(owner))].filter(([id, count]) => count > (before.get(id) ?? 0))
  if (!added.length) return
  const expectedLinks = new Map(inspectPartRelationships(base, baseOwner).map(relation => [relation.id, relation]))
  const proposedLinks = new Map(inspectPartRelationships(proposed, owner).map(relation => [relation.id, relation]))
  const currentLinks = new Map(inspectPartRelationships(latest, latestOwner).map(relation => [relation.id, relation]))
  const seen = new Set<string>()
  const contentDependency = (type: string) => !/\/(hyperlink|slide)$/i.test(type)
  const verifyDependency = (part: string, origin: string): void => {
    if (seen.has(part) || !base.parts[part] || !equalBytes(base.parts[part], proposed.parts[part])) return
    seen.add(part)
    if (!equalBytes(base.parts[part], latest.parts[part])) conflict(origin, `新引用的依赖部件已修改：${part}`)
    const expected = inspectPartRelationships(base, part).sort((a, b) => a.id.localeCompare(b.id))
    const current = inspectPartRelationships(latest, part).sort((a, b) => a.id.localeCompare(b.id))
    if (JSON.stringify(expected) !== JSON.stringify(current)) conflict(origin, `新引用的依赖关系已修改：${part}`)
    for (const relation of expected) if (relation.part && contentDependency(relation.type)) verifyDependency(relation.part, origin)
  }
  for (const [id] of added) {
    const expected = expectedLinks.get(id), requested = proposedLinks.get(id), current = currentLinks.get(id)
    const origin = `${owner}#${id}`
    if (expected && JSON.stringify(expected) === JSON.stringify(requested) && JSON.stringify(expected) !== JSON.stringify(current))
      conflict(origin, '新引用的现有关联目标已改变')
    if (requested?.part && contentDependency(requested.type)) verifyDependency(requested.part, origin)
  }
}

const word2010 = 'http://schemas.microsoft.com/office/word/2010/wordml'

function nodeKey(node: Node): { key: string; explicit: boolean; label: string } {
  if (!element(node)) return { key: `#${node.nodeType}`, explicit: false, label: node.nodeName }
  let id: string | null | undefined
  if (node.namespaceURI === NS.slide && shapeElements.has(node.localName)) {
    const nonvisual = Array.from(node.childNodes).filter(element).find(value => value.localName.startsWith('nv'))
    id = nonvisual && Array.from(nonvisual.childNodes).filter(element).find(value => value.localName === 'cNvPr')?.getAttribute('id')
  }
  id ||= node.getAttributeNS(NS.officeRelationship, 'id') || node.getAttributeNS(NS.word, 'id')
    || node.getAttributeNS(word2010, 'paraId')
    || node.getAttribute('id') || node.getAttribute('Id')
  if (!id) {
    if (node.namespaceURI === NS.sheet) id = node.getAttribute('r') || (node.localName === 'numFmt' ? node.getAttribute('numFmtId') : null)
    else if (!node.namespaceURI || node.namespaceURI.endsWith('/content-types')) id = node.getAttribute('PartName') || node.getAttribute('Extension')
  }
  return { key: qualified(node) + (id ? `[${id}]` : ''), explicit: !!id, label: node.nodeName + (id ? `[${id}]` : '') }
}

// Repeated text can't identify a paragraph after Word assigns new IDs.
function paragraphAnchors(nodes: Node[]) {
  const positions = new Map<string, number>()
  nodes.forEach((node, index) => {
    if (!element(node) || node.namespaceURI !== NS.word || node.localName !== 'p') return
    const text = textOf(node, NS.word)
    if (text.trim()) positions.set(text, positions.has(text) ? -1 : index)
  })
  return positions
}

// A date or location can change at the same time as its entire section
// moves. Compare the nearest surviving unique siblings on *both* sides.
function sameParagraphContext(original: Map<string, number>, changed: Map<string, number>, index: number) {
  const neighbors = (from: Map<string, number>, to: Map<string, number>) => {
    let previous: string | undefined
    for (const [text, at] of from) {
      if (at < 0 || (to.get(text) ?? -1) < 0) continue
      if (at > index) return { previous, next: text }
      if (at < index) previous = text
    }
    return { previous, next: undefined }
  }
  const before = neighbors(original, changed), after = neighbors(changed, original)
  return before.previous === after.previous && before.next === after.next
}

// A fresh Word paraId carries no identity from the sent copy. The unchanged
// context of each edit must locate that paragraph in both versions.
function uniqueParagraphEdit(before: string, after: string, index: number, original: Map<string, number>, changed: Map<string, number>) {
  const edit = documentSourceReplacement(before, after)
  if (!edit || original.has(after) || changed.has(before)) return false
  const start = before.slice(0, edit.from), end = before.slice(edit.to)
  if (!(start + end).trim()) return false
  for (const paragraphs of [original, changed]) {
    for (const [text, at] of paragraphs)
      if (at !== index && text.startsWith(start) && text.endsWith(end)) return false
  }
  return true
}

function plainWordChild(node: Node) {
  return element(node) && node.namespaceURI === NS.word && (node.localName === 'pPr'
    || node.localName === 'r' && childNodes(node).every(child =>
      element(child) && child.namespaceURI === NS.word && ['rPr', 't'].includes(child.localName)))
}

function reconcile<T>(base: T, proposed: T, latest: T, location: string): T {
  if (proposed === base || proposed === latest) return latest
  if (latest === base) return proposed
  return conflict(location, '同一内容已被另一项操作修改')
}

class XmlMerge {
  private signatures = new WeakMap<Node, string>()
  private serializer = new XMLSerializer()
  constructor(private readonly recalculate: boolean, private readonly resolve?: OfficeValueResolver) {}

  private signature(node?: Node): string | undefined {
    if (!node) return undefined
    const existing = this.signatures.get(node)
    if (existing !== undefined) return existing
    const value = this.serializer.serializeToString(node)
    this.signatures.set(node, value)
    return value
  }

  // Typing a single character splits an ordinary text run. Compare its format
  // independently of those splits. Don't drop local styling, fields or objects.
  private plainParagraphFormat(paragraph: Node) {
    const copy = paragraph.cloneNode(true) as Element
    const plain = !descendants(copy, NS.word, 'pStyle').length
    let format: string | undefined
    for (const run of childNodes(copy)) {
      if (!element(run) || !plainWordChild(run)) return
      if (run.localName === 'pPr') continue
      // The editor spells out all four inactive marks on a plain insertion.
      // Normalize only the comparison copy, never the document or named styles.
      if (plain && !descendants(run, NS.word, 'rPr').length)
        applyDocxRunStyle(run, { bold: false, italic: false, underline: false, strike: false })
      for (const text of descendants(run, NS.word, 't')) text.textContent = ''
      const key = this.signature(run)
      if (!format) format = key
      else if (key === format) copy.removeChild(run)
      else return
    }
    return this.signature(copy)
  }

  private patchWordText(paragraph: Element, before: string, after: string) {
    const result = paragraph.cloneNode(true) as Element
    let offset = 0
    const ranges = descendants(result, NS.word, 'r').map(run => {
      const from = offset
      offset += textOf(run, NS.word).length
      return { run, from, to: offset, style: this.signature(descendants(run, NS.word, 'rPr')[0]) }
    }).filter(range => range.from < range.to)
    // A replacement starting at a run boundary belongs to the next run.
    // Do not choose between distinct styles for an ambiguous insertion or span.
    for (const edit of documentSourceEdits(before, after).reverse()) {
      const affected = ranges.filter(({ from, to }) => edit.from === edit.to
        ? from <= edit.from && edit.from <= to : from < edit.to && edit.from < to)
      if (!affected.length || affected.some(range => range.style !== affected[0]!.style)) return
      for (const [i, { run, from, to }] of affected.entries()) {
        const start = Math.max(edit.from, from)
        replaceTextRange(run, NS.word, start - from, Math.min(edit.to, to) - start, i ? '' : edit.text)
      }
    }
    return result
  }

  /** Match stable OOXML identifiers first, then exact siblings and positional runs. */
  private align(base: Node[], side: Node[], other: Node[], location: string) {
    const group = (nodes: Node[]) => {
      const result = new Map<string, number[]>()
      nodes.forEach((node, index) => {
        const { key } = nodeKey(node), indexes = result.get(key)
        if (indexes) indexes.push(index)
        else result.set(key, [index])
      })
      return result
    }
    const baseGroups = group(base), sideGroups = group(side), otherGroups = group(other), identities: string[] = []
    const unkeyedParagraph = `{${NS.word}}p`
    let reconciled: Map<string, { peer: Node; paragraph: Element }> | undefined
    if (baseGroups.has(unkeyedParagraph) && !sideGroups.has(unkeyedParagraph)) {
      const original = paragraphAnchors(base), saved = paragraphAnchors(side), working = paragraphAnchors(other)
      for (const [text, index] of original) {
        if (index < 0 || nodeKey(base[index]!).explicit) continue
        const paragraph = side[index]
        if (!paragraph || !element(paragraph) || paragraph.namespaceURI !== NS.word || paragraph.localName !== 'p'
          || !paragraph.getAttributeNS(word2010, 'paraId')) continue
        const { key } = nodeKey(paragraph)
        if (baseGroups.has(key) || sideGroups.get(key)?.length !== 1) continue
        const updated = textOf(paragraph, NS.word)
        if (saved.get(updated) !== index) continue
        const peer = other[index]
        if (peer && this.signature(peer) !== this.signature(base[index]) &&
          (!sameParagraphContext(original, saved, index) || !sameParagraphContext(original, working, index))) continue
        if (text !== updated) {
          if (!peer || !element(peer) || nodeKey(peer).key !== unkeyedParagraph || original.has(updated)) continue
          const local = textOf(peer, NS.word)
          if (working.get(local) !== index || local === text) continue
          const format = this.plainParagraphFormat(base[index]!)
          if (!format || format !== this.plainParagraphFormat(peer)) continue
          let result = paragraph
          if (local !== updated) {
            if (!uniqueParagraphEdit(text, updated, index, original, saved)
              || !uniqueParagraphEdit(text, local, index, original, working)
              || !childNodes(paragraph).every(plainWordChild)) continue
            const plan = planDocumentSourceMerge(text, local, updated)
            if (plan.conflicts.length) continue
            const patched = this.patchWordText(paragraph, updated, mergedDocumentSource(plan))
            if (!patched) continue
            result = patched
          }
          reconciled ??= new Map()
          reconciled.set(`old:${index}`, { peer, paragraph: result })
        }
        baseGroups.set(key, [index])
      }
    }
    // A repeated paragraph has no identity of its own. Its surrounding headings
    // can still prove that ordinal positions changed, even if only the headings
    // have paraIds and therefore belong to different key groups.
    let moved: boolean | undefined
    const siblingMoved = () => {
      const anchors = (nodes: Node[]) => {
        const positions = new Map<string, number>()
        nodes.forEach((node, index) => {
          const { explicit, key } = nodeKey(node)
          const anchor = explicit ? key : this.signature(node)!
          positions.set(anchor, positions.has(anchor) ? -1 : index)
        })
        return positions
      }
      const before = anchors(base)
      for (const [anchor, index] of anchors(side)) {
        const prior = before.get(anchor)
        if (index >= 0 && prior !== undefined && prior >= 0 && prior !== index) return true
      }
      return false
    }
    for (const [key, indexes] of sideGroups) {
      const old = baseGroups.get(key) ?? []
      const matched = new Set<number>()
      const exact = new Map<string, number[]>()
      for (const index of old) {
        const signature = this.signature(base[index])!
        const matches = exact.get(signature)
        if (matches) matches.push(index)
        else exact.set(signature, [index])
      }
      const sideSignatures = indexes.map(index => this.signature(side[index])!)
      const duplicated = new Set(sideSignatures).size !== sideSignatures.length || [...exact.values()].some(matches => matches.length > 1)
      if (duplicated && old.length === indexes.length) {
        const otherIndexes = otherGroups.get(key) ?? []
        if (!sameOrder(old.map(i => this.signature(base[i])!), otherIndexes.map(i => this.signature(other[i])!))
          && (moved ??= siblingMoved()))
          conflict(location + '/' + nodeKey(side[indexes[0]!]!).label, '重复内容所在的顺序已变化，无法确定并发修改的归属')
        // Equal-size unkeyed groups cannot identify a particular copy of
        // repeated content. A value becoming equal to its neighbor is an edit.
        for (const [index, next] of indexes.entries()) identities[next] = `old:${old[index]}`
        continue
      }
      if (duplicated && old.length !== indexes.length) {
        const otherIndexes = otherGroups.get(key) ?? []
        if (!sameOrder(old.map(index => this.signature(base[index])!), otherIndexes.map(index => this.signature(other[index])!)))
          conflict(location + '/' + nodeKey(side[indexes[0]!]!).label, '有重复的无标识节点，无法定位并发增删')
      }
      for (const index of indexes) {
        const id = exact.get(this.signature(side[index])!)?.shift()
        if (id !== undefined) { identities[index] = `old:${id}`; matched.add(id) }
      }
      const oldRest = old.filter(index => !matched.has(index))
      const newRest = indexes.filter(index => identities[index] === undefined)
      if (oldRest.length && newRest.length && old.length === indexes.length
        && indexes.some((index, at) => identities[index] !== undefined && identities[index] !== `old:${old[at]}`)) {
        const otherIndexes = otherGroups.get(key) ?? []
        if (!sameOrder(old.map(index => this.signature(base[index])!), otherIndexes.map(index => this.signature(other[index])!)))
          conflict(location + '/' + nodeKey(side[indexes[0]!]!).label, '无标识节点可能同时重排与改写，无法可靠匹配')
      }
      if (oldRest.length && newRest.length && oldRest.length !== newRest.length)
        conflict(location + '/' + nodeKey(side[indexes[0]!]!).label, '同类节点增删与内容变化同时发生，原位置无法唯一对应')
      if (oldRest.length) {
        for (const [index, next] of newRest.entries()) identities[next] = `old:${oldRest[index]}`
      } else {
        const counts = new Map<string, number>()
        for (const next of newRest) {
          const node = side[next]!, { explicit } = nodeKey(node)
          const fingerprint = explicit ? key : this.signature(node)!
          const number = counts.get(fingerprint) ?? 0
          counts.set(fingerprint, number + 1)
          identities[next] = `new:${fingerprint}:${number}`
        }
      }
    }
    return { order: identities, nodes: new Map(identities.map((id, index) => [id, side[index]!])), reconciled }
  }

  private order(base: string[], proposed: string[], latest: string[], location: string): string[] {
    if (sameOrder(proposed, latest) || sameOrder(base, proposed)) return latest
    if (sameOrder(base, latest)) return proposed
    const baseIds = new Set(base), newIds = new Set(proposed), currentIds = new Set(latest)
    const common = base.filter(id => newIds.has(id) && currentIds.has(id)), commonIds = new Set(common)
    const move = (side: string[]) => side.filter(id => commonIds.has(id))
    const aiMoves = !sameOrder(common, move(proposed)), humanMoves = !sameOrder(common, move(latest))
    if (aiMoves && humanMoves && !sameOrder(move(proposed), move(latest)))
      return conflict(location, '同一组节点的顺序被分别调整')
    const survives = (id: string) => !baseIds.has(id) || commonIds.has(id)
    const primary = (aiMoves ? proposed : latest).filter(survives)
    const secondary = (aiMoves ? latest : proposed).filter(survives)
    const primaryIds = new Set(primary)
    let previous: string | undefined
    for (const [index, id] of secondary.entries()) {
      if (primaryIds.has(id)) { previous = id; continue }
      const next = secondary.slice(index + 1).find(value => primaryIds.has(value))
      const left = previous === undefined ? -1 : primary.indexOf(previous)
      const right = next === undefined ? primary.length : primary.indexOf(next)
      if (left >= right) return conflict(location, '新增节点依赖的相邻位置已改变')
      primary.splice(right, 0, id)
      previous = id
      primaryIds.add(id)
    }
    return primary
  }

  node(base: Node | undefined, proposed: Node | undefined, latest: Node | undefined, target: Document, location: string): Node | undefined {
    const before = this.signature(base), requested = this.signature(proposed), current = this.signature(latest)
    if (requested === before || requested === current) return latest && target.importNode(latest, true)
    if (current === before) return proposed && target.importNode(proposed, true)
    if (this.resolve && base && element(base) && base.namespaceURI === NS.slide && shapeElements.has(base.localName)
      && nodeKey(base).explicit && (!latest || !proposed)) {
      const describe = (node?: Node) => !node ? '已删除' : element(node)
        ? textOf(node, NS.drawing) || descendants(node, NS.slide, 'cNvPr')[0]?.getAttribute('name') || node.nodeName : node.nodeName
      const side = this.resolve({ location, base: describe(base), proposed: describe(proposed), latest: describe(latest) })
      const selected = side === 'proposed' ? proposed : latest
      return selected && target.importNode(selected, true)
    }
    const parent = base?.parentNode
    if (base?.nodeType === 3 && proposed?.nodeType === 3 && latest?.nodeType === 3
      && parent && element(parent)) {
      const field = { location, base: base.nodeValue ?? '', proposed: proposed.nodeValue ?? '', latest: latest.nodeValue ?? '' }
      if (parent.localName === 't' && [NS.drawing, NS.word, NS.sheet].includes(parent.namespaceURI ?? '')) {
        const plan = planDocumentSourceMerge(field.base, field.proposed, field.latest)
        if (!plan.conflicts.length) return target.createTextNode(mergedDocumentSource(plan))
        if (!this.resolve || parent.namespaceURI === NS.sheet && !/[/:]c\[[A-Z]+\d+\]/.test(location))
          return conflict(location, '同一段文字范围被分别修改')
        return target.createTextNode(field[this.resolve(field)])
      }
      if (this.resolve && parent.namespaceURI === NS.sheet && parent.localName === 'v'
        && parent.parentNode && element(parent.parentNode) && parent.parentNode.localName === 'c'
        && parent.parentNode.getAttribute('t') !== 's')
        return target.createTextNode(field[this.resolve(field)])
    }
    if (!base || !proposed || !latest || !element(base) || !element(proposed) || !element(latest)
      || qualified(base) !== qualified(proposed) || qualified(base) !== qualified(latest))
      return conflict(location, '同一节点已修改、替换或删除')
    if (base.namespaceURI === NS.sheet && base.localName === 'dimension') return target.importNode(latest, true)
    const next = target.importNode(latest, false) as Element
    // Prefixes in values such as mc:Ignorable aren't declared by the serializer.
    for (const attr of Array.from(proposed.attributes)) {
      if (attr.prefix === 'xmlns' && !next.hasAttributeNS(xmlns, attr.localName))
        next.setAttributeNS(xmlns, attr.name, attr.value)
    }
    const oldAttrs = attributes(base), aiAttrs = attributes(proposed), humanAttrs = attributes(latest)
    for (const key of new Set([...oldAttrs.keys(), ...aiAttrs.keys(), ...humanAttrs.keys()])) {
      const before = oldAttrs.get(key), edited = aiAttrs.get(key), current = humanAttrs.get(key)
      const attribute = edited ?? current ?? before!
      const field = location + '/@' + attribute.name
      const competing = before?.value !== edited?.value && before?.value !== current?.value && edited?.value !== current?.value
      const value = competing && this.resolve && selectableObjectAttribute(base, attribute) && location.match(objectPath)
        ? (this.resolve({ location: field, base: before?.value ?? '未设置', proposed: edited?.value ?? '未设置',
          latest: current?.value ?? '未设置' }) === 'proposed' ? edited?.value : current?.value)
        : reconcile(before?.value, edited?.value, current?.value, field)
      if (value === current?.value) continue
      if (value === undefined) next.removeAttributeNS(attribute.namespaceURI, attribute.localName)
      else if (attribute.namespaceURI) next.setAttributeNS(attribute.namespaceURI, attribute.name, value)
      else next.setAttribute(attribute.name, value)
    }
    const baseChildren = childNodes(base), proposedChildren = childNodes(proposed), latestChildren = childNodes(latest)
    const oldOrder = baseChildren.map((_, index) => `old:${index}`)
    const ai = this.align(baseChildren, proposedChildren, latestChildren, location), human = this.align(baseChildren, latestChildren, proposedChildren, location)
    // These collections use numeric positions as external references. Two competing
    // insertions can assign the same index to different definitions.
    if (base.namespaceURI === NS.sheet && ['fonts', 'fills', 'borders', 'cellXfs', 'cellStyleXfs', 'dxfs', 'sst'].includes(base.localName)
      && !sameOrder(oldOrder, ai.order) && !sameOrder(oldOrder, human.order) && !sameOrder(ai.order, human.order))
      return conflict(location, '共享索引被同时分配或重排')
    const nodes = new Map<string, Node>()
    for (const id of new Set([...oldOrder, ...ai.order, ...human.order])) {
      const before = id.startsWith('old:') ? baseChildren[Number(id.slice(4))] : undefined
      const edited = ai.nodes.get(id), current = human.nodes.get(id), named = before ?? edited ?? current!
      const label = nodeKey(named).label
      const occurrence = before && !nodeKey(before).explicit ? `#${Number(id.slice(4)) + 1}` : ''
      const left = ai.reconciled?.get(id), right = human.reconciled?.get(id)
      const value = left && left.peer === current ? target.importNode(left.paragraph, true)
        : right && right.peer === edited ? target.importNode(right.paragraph, true)
        : this.node(before, edited, current, target, `${location}/${label}${occurrence}`)
      if (value) nodes.set(id, value)
      // When a user retains a disputed deletion, keep it in the order too.
      if (value && before && (!edited || !current) && element(before) && before.namespaceURI === NS.slide) {
        const side = !edited ? ai : human
        const index = oldOrder.indexOf(id)
        const next = side.order.findIndex(other => oldOrder.indexOf(other) > index)
        side.order.splice(next < 0 ? side.order.length : next, 0, id)
      }
    }
    const ordered = this.order(oldOrder, ai.order, human.order, location).flatMap(id => nodes.get(id) ?? [])
    if (base.namespaceURI === NS.sheet && base.localName === 'sheetData' && ordered.every(node => element(node) && node.localName === 'row'))
      ordered.sort((a, b) => Number((a as Element).getAttribute('r')) - Number((b as Element).getAttribute('r')))
    if (base.namespaceURI === NS.sheet && base.localName === 'row' && ordered.every(node => element(node) && node.localName === 'c'))
      ordered.sort((a, b) => address((a as Element).getAttribute('r') ?? '').column - address((b as Element).getAttribute('r') ?? '').column)
    for (const child of ordered) next.appendChild(child)
    return next
  }

  root(base: Element, proposed: Element, latest: Element, target: Document, part: string) {
    // Formula results are generated, not authored values. Recalculate once on the
    // merged grid instead of treating two independently recalculated caches as edits.
    if (this.recalculate && base.namespaceURI === NS.sheet && base.localName === 'worksheet') {
      for (const root of [base, proposed, latest]) {
        for (const cell of Array.from(root.getElementsByTagNameNS(NS.sheet, 'c'))) {
          if (!cell.getElementsByTagNameNS(NS.sheet, 'f').length) continue
          cell.removeAttribute('t')
          for (const child of Array.from(cell.childNodes).filter(element)) {
            if (child.namespaceURI === NS.sheet && ['v', 'is'].includes(child.localName)) cell.removeChild(child)
          }
        }
      }
    }
    return this.node(base, proposed, latest, target, part)
  }
}

// The receiver may have renumbered slides, notes and chart dependencies on
// save. Only the linked presentation and unique native owners identify parts.
type Slides = ReturnType<typeof inspectPptx>['slides']
function uniqueSlides(pkg: OfficePackage) {
  const slides = inspectPptx(pkg).slides
  const count = new Map<string, number>()
  for (const { slideId } of slides) if (slideId) count.set(slideId, (count.get(slideId) ?? 0) + 1)
  return slides.filter(slide => slide.slideId && count.get(slide.slideId) === 1)
}

function presentationParts(slides: Slides) {
  const parts = new Map<string, string[]>()
  const add = (part: string | undefined, owner: unknown[]) => {
    if (part) parts.set(part, [...parts.get(part) ?? [], JSON.stringify(owner)])
  }
  for (const { slideId, part, notesPart, shapes } of slides) {
    add(part, [slideId, 'slide'])
    add(notesPart, [slideId, 'notes'])
    for (const { chart, shapeId, groupPath } of shapes) if (chart && shapeId) {
      add(chart.part, [slideId, 'chart', groupPath, shapeId])
      add(chart.embeddedWorkbook, [slideId, 'data', groupPath, shapeId])
    }
  }
  return parts
}

// A regenerated file can reuse sequential slide IDs for different pages.
// A unique, unchanged page under a different surviving ID contradicts that
// assignment. Do not use matching content to assign an edit to a new owner.
function uniquePages(slides: Slides) {
  const pages = new Map<string, string | undefined>()
  for (const slide of slides) {
    const content = JSON.stringify([slide.shapes, slide.notes, slide.animations])
    pages.set(content, pages.has(content) ? undefined : slide.slideId)
  }
  return pages
}

// Even if the local file is unchanged, offer individual choices when the
// entire return can be explained by edits to uniquely identified objects.
export function returnedPptxObjects(sent: Uint8Array, incoming: Uint8Array) {
  const base = new OfficePackage(sent), next = new OfficePackage(incoming)
  const slides = orderedSlides(base), serializer = new XMLSerializer()
  const xml = (node: Node) => serializer.serializeToString(node)
  const changes: { field: string; base: string; returned: string }[] = []
  const apply: ((pkg: OfficePackage) => string)[] = []
  const findChanged = new Set([...Object.keys(base.parts), ...Object.keys(next.parts)]
    .filter(path => !path.startsWith('docProps/') && !equalBytes(base.parts[path], next.parts[path])))
  for (const { part, sourceIndex } of slides) {
    if (!findChanged.delete(part)) continue
    if (!next.parts[part]) return
    const oldObjects = objects(base, part), received = objects(next, part)
    const keys = (items: typeof received) => items.map(s => JSON.stringify([s.groupPath, s.shapeId, s.kind]))
    if (!sameOrder(keys(oldObjects), keys(received)) || new Set(keys(received)).size !== received.length) return
    for (const [i, object] of received.entries()) {
      const prior = oldObjects[i]!
      if (object.kind === 'group' || xml(prior.node) === xml(object.node)) continue
      if (!object.shapeId || object.kind === 'unsupported') return
      const describe = (node: Element) => {
        const frame = descendants(node, NS.drawing, 'xfrm')[0]
        const position = frame && descendants(frame, NS.drawing, 'off')[0]
        const extent = frame && descendants(frame, NS.drawing, 'ext')[0]
        const point = (element: Element, axis: string) => Math.round(Number(element.getAttribute(axis)) / 12700)
        const color = descendants(node, NS.drawing, 'srgbClr')[0]?.getAttribute('val')
        return [textOf(node, NS.drawing), position && extent && '位置 ' + point(position, 'x') + ', ' + point(position, 'y') +
          ' 磅 · 尺寸 ' + point(extent, 'cx') + ' × ' + point(extent, 'cy') + ' 磅',
        frame && '旋转 ' + Number(frame.getAttribute('rot') || 0) / 60000 + '°', color && '颜色 #' + color].filter(Boolean).join('\n')
      }
      const before = describe(prior.node), after = describe(object.node)
      if (before === after) return
      changes.push({ field: '第 ' + (sourceIndex + 1) + ' 页 · ' + object.name + ' #' + object.shapeId, base: before, returned: after })
      const replace = (node: Element) => node.parentNode!.replaceChild(node.ownerDocument!.importNode(prior.node, true), node)
      replace(object.node)
      apply.push(pkg => { replace(objects(pkg, part)[i]!.node); return part })
    }
    if (xml(base.xml(part).documentElement) !== xml(next.xml(part).documentElement)) return
  }
  if (findChanged.size || !changes.length) return
  return { changes, choose(local: boolean[]) {
    if (local.every(Boolean)) return sent
    if (!local.some(Boolean)) return incoming
    const pkg = new OfficePackage(incoming)
    const parts = new Set(apply.flatMap((replace, index) => local[index] ? [replace(pkg)] : []))
    for (const part of parts) pkg.write(part)
    const bytes = pkg.save()
    validateOfficePackageChanges(incoming, bytes, [...parts])
    return bytes
  } }
}

export function mergeReturnedPptx(sent: Uint8Array, local: Uint8Array, incoming: Uint8Array, resolve?: OfficeValueResolver) {
  const base = new OfficePackage(sent), proposed = new OfficePackage(local), latest = new OfficePackage(incoming)
  const before = uniqueSlides(base), after = uniqueSlides(latest)
  const originals = uniquePages(before)
  for (const [content, id] of uniquePages(after)) {
    const old = originals.get(content)
    if (id && old && old !== id && before.some(s => s.slideId === id))
      conflict(latest.main(), '回件中的幻灯片内容与原页编号矛盾，无法确认改动所属页')
  }
  const original = presentationParts(before), edited = presentationParts(uniqueSlides(proposed)), returned = presentationParts(after)
  const merged = mergeParts(base, proposed, latest, false, part => {
    const owners = original.get(part)
    if (owners?.length !== 1 || edited.get(part)?.length !== 1 || edited.get(part)?.[0] !== owners[0])
      return conflict(part, '无法确定工程内修改所属的幻灯片或对象')
    const matches = [...returned].filter(([, ids]) => ids.includes(owners[0]))
    if (matches.length !== 1 || matches[0][1].length !== 1)
      return conflict(part, '无法确定回件中对应的幻灯片或对象')
    return matches[0][0]
  }, resolve && (value => {
    const at = after.findIndex(slide => value.location.startsWith(slide.part + '/'))
    const ids = [...value.location.matchAll(objectPath)].map(match => match[1])
    const id = ids.pop()
    if (at < 0 || !id) return resolve(value)
    const slide = after[at]!
    const object = [...slide.shapes, ...before.find(s => s.slideId === slide.slideId)?.shapes ?? []]
      .find(shape => shape.shapeId === id && sameOrder(ids, shape.groupPath))
    const name = object?.name || object?.text.slice(0, 40) || '对象'
    const attr = value.location.match(/\/@(\w+)$/)?.[1]
    const property = attr ? value.location.includes('srcRect') && attr === 'b' ? '下裁剪' : objectFields[attr]
      : value.location.endsWith(']') ? '保留或删除' : '文字'
    return resolve({ ...value, label: '第 ' + (at + 1) + ' 页 · ' + name + ' #' + id + ' · ' + property })
  }))
  validateOfficePackageChanges(incoming, merged.bytes, merged.changedParts)
  return merged.bytes
}

export function mergeOfficeDraft(baseBytes: Uint8Array, proposedBytes: Uint8Array, latestBytes: Uint8Array, recalculate = false, resolve?: OfficeValueResolver) {
  return mergeParts(new OfficePackage(baseBytes), new OfficePackage(proposedBytes), new OfficePackage(latestBytes), recalculate, undefined, resolve)
}

/** Merge only the OPC parts the proposed edit actually changed. */
function mergeParts(base: OfficePackage, proposed: OfficePackage, latest: OfficePackage, recalculate: boolean,
  destination: (part: string) => string = part => part, resolve?: OfficeValueResolver) {
  const changed = [...new Set([...Object.keys(base.parts), ...Object.keys(proposed.parts)])]
    .filter(part => !equalBytes(base.parts[part], proposed.parts[part]))
  const mapped = new Map(changed.map(source => [source, destination(source)]))
  // Use the current graph before introducing any proposed part.
  for (const [source, target] of mapped) if (!equalBytes(proposed.parts[source], latest.parts[target]))
    assertNewRelationshipInputs(base, proposed, latest, source, target)
  const reverse = new Map([...mapped].map(([source, target]) => [target, source]))
  // Conversely, a dependency edit must not silently affect a concurrently
  // introduced user reference to that dependency.
  for (const part of Object.keys(latest.parts)) {
    const source = reverse.get(part) ?? part
    if (!equalBytes(base.parts[source], latest.parts[part]) && !equalBytes(proposed.parts[source], latest.parts[part]))
      assertNewRelationshipInputs(base, latest, proposed, part, source, source)
  }
  for (const source of changed) {
    const part = mapped.get(source)!
    const before = base.parts[source], edited = proposed.parts[source], current = latest.parts[part]
    if (equalBytes(edited, current)) continue
    if (equalBytes(before, current)) {
      if (edited) latest.setBinary(part, edited)
      else latest.remove(part)
      continue
    }
    if (!before || !edited || !current || !/\.(xml|rels)$/i.test(part))
      conflict(part, '同一文件部件被同时替换、增加或删除')
    const xml = latest.xml(part)
    const root = new XmlMerge(recalculate, resolve).root(base.xml(source).documentElement, proposed.xml(source).documentElement, xml.documentElement, xml, part)
    if (!root) conflict(part, '合入后缺少 XML 根节点')
    xml.replaceChild(root!, xml.documentElement)
    const bytes = strToU8(new XMLSerializer().serializeToString(xml))
    latest.setBinary(part, bytes)
  }
  return { bytes: latest.save(), changedParts: [...latest.changed] }
}

export async function mergeOfficeContent(base: Uint8Array, proposed: OfficeContentResult, latest: Uint8Array, objectEdit?: OfficeObjectEdit): Promise<OfficeContentResult> {
  const unchanged = () => ({ ...proposed, bytes: latest, changedParts: [], calculation: undefined })
  if (equalBytes(base, proposed.bytes) || equalBytes(latest, proposed.bytes)) return unchanged()
  if (proposed.xlsxProductivity)
    await applyXlsxEdits(new OfficePackage(base), proposed.xlsxProductivity, new OfficePackage(latest))
  if (objectEdit?.format === 'xlsx' && 'style' in objectEdit) {
    const pkg = new OfficePackage(latest)
    const { changed, conflicts } = compareXlsxStyleEdit(new OfficePackage(base), new OfficePackage(proposed.bytes), pkg, objectEdit)
    if (conflicts.length) conflict(`${objectEdit.target.sheet}!${objectEdit.target.cell}/${conflicts.join('、')}`, '同一单元格样式已修改')
    if (!changed.length) return unchanged()
    editXlsxObject(pkg, objectEdit)
    assertXlsxValidationChanges(new OfficePackage(latest), pkg)
    const bytes = pkg.save(), changedParts = [...pkg.changed]
    validateOfficePackageChanges(latest, bytes, changedParts)
    return { ...proposed, bytes, changedParts }
  }
  const recalculate = proposed.format === 'xlsx' && !!proposed.calculation
  const merged = mergeOfficeDraft(base, proposed.bytes, latest, recalculate)
  if (!merged.changedParts.length) return unchanged()
  try { validateOfficePackageChanges(latest, merged.bytes, merged.changedParts) }
  catch (error) { conflict(merged.changedParts.join('、'), error instanceof Error ? error.message : String(error)) }
  if (proposed.format !== 'xlsx') return { ...proposed, ...merged }
  const pkg = new OfficePackage(merged.bytes)
  for (const sheet of sheets(pkg)) if (merged.changedParts.includes(sheet.part)) {
    updateDimension(sheet)
    pkg.write(sheet.part)
  }
  const calculated = recalculate ? await recalculateXlsx(pkg) : undefined
  assertXlsxValidationChanges(new OfficePackage(latest), pkg)
  return { ...proposed, bytes: pkg.save(), changedParts: [...new Set([...merged.changedParts, ...pkg.changed])],
    // Recalculation supersedes the old formula results. Keep the facts
    // about which source edits were actually accepted.
    ...(calculated && { calculation: calculated.calculation,
      diagnostics: [...proposed.diagnostics.filter(item => !item.code.startsWith('formula-')), ...calculated.diagnostics] }) }
}
