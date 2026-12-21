import { children, descendants, NS } from './officePackage'

const val = (node: Element | undefined, key = 'val') => node?.hasAttributeNS(NS.word, key) ? node.getAttributeNS(NS.word, key)! : undefined
const first = (node: Element | undefined, name: string) => node && children(node, NS.word, name)[0]

type Numbering = { numId: string; ordered: boolean; level: string; start: number; format?: string; restartAfter?: number }
const index = (doc: Document | undefined, item: string, key: string) =>
  new Map(doc ? descendants(doc, NS.word, item).map(node => [val(node, key)!, node]) : [])

/** Resolve the concrete list instance before applying numbering overrides at this level. */
export function docxNumbering(numbering: Document | undefined) {
  const nums = index(numbering, 'num', 'numId'), abstractNums = index(numbering, 'abstractNum', 'abstractNumId')
  const listCache = new Map<string, Numbering>()
  return (numId: string, level: string): Numbering => {
    const key = numId + ':' + level
    if (listCache.has(key)) return listCache.get(key)!
    const num = nums.get(numId), abstract = abstractNums.get(val(first(num, 'abstractNumId')) ?? '')
    const matches = (node: Element) => (val(node, 'ilvl') ?? '0') === level
    const override = num && children(num, NS.word, 'lvlOverride').find(matches)
    const overridden = first(override, 'lvl'), defined = abstract && children(abstract, NS.word, 'lvl').find(matches)
    const format = val(first(overridden, 'numFmt')) ?? val(first(defined, 'numFmt'))
    const start = Number(val(first(override, 'startOverride')) ?? val(first(overridden, 'start')) ?? val(first(defined, 'start')) ?? 1)
    const restart = val(first(overridden, 'lvlRestart')) ?? val(first(defined, 'lvlRestart'))
    const restartAfter = Number(restart?.trim() || undefined)
    const value: Numbering = { numId, level, format, ordered: format !== 'bullet', start: Number.isSafeInteger(start) && start >= 0 ? start : 1 }
    if (Number.isInteger(restartAfter) && restartAfter >= 0 && restartAfter <= Number(level)) value.restartAfter = restartAfter
    listCache.set(key, value)
    return value
  }
}
