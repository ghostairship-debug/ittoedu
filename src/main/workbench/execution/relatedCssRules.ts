import type { DefaultTreeAdapterTypes } from 'parse5'
import { parseHtmlSourceDocument } from '../../../shared/html/htmlSourceParser'
import { styleRules } from '../../../shared/html/htmlSourceStructure'

type Element = DefaultTreeAdapterTypes.Element
const simpleName = /^-?[_a-z\u0080-\uffff][\w\u0080-\uffff-]*$/iu
const stateClass = /^(?:(?:is|has)-)?(?:active|selected|playing|paused|hidden|open|closed|focused|hovered|disabled|current|done)$/
const keyAttribute = /^(?:id|data-(?:(?:item|record|entity|author|cw-author)-)?(?:id|key)|aria-controls)$/
const attribute = (name: string, value: string) => '[' + name + '=' + JSON.stringify(value) + ']'
interface StyleNode {
  parent?: StyleNode
  children: StyleNode[]
  terms: Set<string>
  /** Selectors backed by one literal attribute. Never rely on sibling order. */
  keys: string[]
  tag: string
}

function *ancestors(node: StyleNode) {
  for (let parent = node.parent; parent; parent = parent.parent) yield parent
}

/** Index the author's parsed DOM. A selector unique in the source is not a
 * claim about the number of runtime instances generated later by scripts. */
export function indexStyleTargets(source: string | DefaultTreeAdapterTypes.Document) {
  const offsets = new Map<number, StyleNode>()
  const matches = new Map<string, Set<StyleNode>>()
  const targets = new Set<StyleNode>()
  function visit(element: Element, parent?: StyleNode) {
    const tag = element.tagName
    const terms = new Set([tag]), keys: string[] = []
    const node: StyleNode = { parent, children: [], tag, terms, keys }
    const classes: string[] = []
    for (const { name, value } of element.attrs) {
      terms.add('[' + name)
      if (name === 'class') {
        for (const c of value.split(/\s+/)) if (c) {
          terms.add('.' + c)
          if (simpleName.test(c) && !stateClass.test(c)) classes.push('.' + c)
        }
      } else if (name === 'id' && simpleName.test(value)) {
        keys.unshift('#' + value)
      } else if (value && !/[\u0000-\u001f<]/.test(value) &&
        (keyAttribute.test(name) || tag === 'button' && name === 'value')) {
        keys.push((name === 'value' ? 'button' : '') + attribute(name, value))
      }
      if (name === 'id' || name === 'value') terms.add(attribute(name, value))
    }
    keys.push(...classes)
    for (const key of keys) terms.add(key)
    for (const term of terms) {
      const group = matches.get(term) ?? new Set<StyleNode>()
      group.add(node)
      matches.set(term, group)
    }
    if (element.sourceCodeLocation?.startTag) offsets.set(element.sourceCodeLocation.startOffset, node)
    parent?.children.push(node)
    for (const child of element.childNodes) if ('tagName' in child) visit(child, node)
  }
  const document = typeof source === 'string' ? parseHtmlSourceDocument(source) : source
  for (const child of document.childNodes) if ('tagName' in child) visit(child)

  function unique(node: StyleNode) {
    const direct = node.keys.find(key => matches.get(key)?.size === 1)
    if (direct) return direct
    for (const parent of ancestors(node)) for (const key of parent.keys) {
      if (matches.get(key)?.size !== 1) continue
      for (const leaf of [...node.keys, ...(simpleName.test(node.tag) ? [node.tag] : [])]) {
        const others = [...matches.get(leaf)!].some(other => other !== node && [...ancestors(other)].includes(parent))
        if (!others) return key + ' ' + leaf
      }
    }
  }
  return { targets, select(offset: number) {
    const node = offsets.get(offset)
    if (!node) return
    targets.add(node)
    const sharedClasses = node.keys.flatMap(key => {
      const group = matches.get(key)!
      if (!key.startsWith('.') || group.size < 2) return []
      const others = [...group].filter(other => other !== node).slice(0, 3).map(other => {
        const selector = unique(other)
        if (!selector) return other.tag
        return other.keys.includes(selector) && !selector.startsWith(other.tag) ? other.tag + selector : selector
      })
      return [{ selector: key, sourceCount: group.size, others }]
    })
    return { selector: unique(node), ...(sharedClasses.length && { sharedClasses }) }
  } }
}

// Keep state variants even if inactive. Match plain descendant selectors
// against their actual branch, e.g. a sibling card's ".other .action" must
// not displace the selected action's focus or hover declarations.
function selectorBranches(selector: string) {
  const attrs: string[] = []
  const parts = selector.replace(/:(?:not|has|nth-[\w-]+)\([^()]*\)/gi, '')
    .replace(/\[\s*([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+)))?[^\]]*]/g,
      (_, name, dq, sq, bare) => {
        const value = dq ?? sq ?? bare
        const term = value != null && (keyAttribute.test(name) || name === 'value') ? attribute(name, value) : '[' + name
        return '[' + (attrs.push(term) - 1) + ']'
      })
    .replace(/([^,()]*):(?:is|where)\(([^()]*)\)([^,()]*)/gi, (_, prefix, choices: string, suffix) =>
      choices.split(',').map(choice => prefix + choice.trim() + suffix).join(','))
  return parts.split(',').map(branch => branch.trim().split(/[\s>+~]+/).map(part =>
    (part.match(/[.#][\w\-\u0080-\uffff]+|\[\d+\]|^[a-z][\w-]*/giu) ?? [])
      .map(t => t.startsWith('[') ? attrs[Number(t.slice(1, -1))]! : t)))
}

function references(node: StyleNode, branch: string[][]) {
  const has = (current: StyleNode, terms: string[]) => terms.some(term => current.terms.has(term))
    && terms.every(term => current.terms.has(term)
      || term.startsWith('.') && stateClass.test(term.slice(1))
      || /^\[(?:aria-(?!controls)|disabled|hidden|checked|open)/.test(term))
  if (!has(node, branch.at(-1)!)) return false
  let i = branch.length - 2
  for (const parent of ancestors(node)) {
    if (i < 0) break
    if (has(parent, branch[i]!)) i--
  }
  return i < 0
}

const variablesOf = (text: string) => Array.from(text.matchAll(/var\(\s*(--[\w-]+)/g), match => match[1]!)

/** Scope the result across the whole program, including CSS variables
 * declared in one file and consumed in another. Keep offsets file-local. */
export function relatedStyleBlocks<T extends { text: string }>(blocks: readonly T[], dynamic: readonly string[],
  targets: ReadonlySet<StyleNode> = new Set()) {
  const rules = blocks.flatMap(block => styleRules(block.text).map(rule => ({ ...rule, block })))
  const children = new Set<StyleNode>(), parents = new Set<StyleNode>()
  for (const node of targets) {
    for (const child of node.children) children.add(child)
    if (node.parent) parents.add(node.parent)
  }
  for (const child of children) for (const nested of child.children) children.add(nested)
  const local = [...targets, ...children], containers = [...parents]
  const selected = new Set<typeof rules[number]>()
  const terms = new Set(dynamic)
  for (const rule of rules) {
    if (rule.selector === ':root' || rule.selector === 'html') continue
    for (const branch of selectorBranches(rule.selector)) {
      const leaf = branch.at(-1)!
      // Runtime-only targets have source hints but no proven DOM ancestry.
      const tokens = branch.flat()
      const hint = dynamic.length && (tokens.some(t => /^[.#\[]/.test(t) && terms.has(t.split('=')[0]!))
        || !tokens.some(t => /^[.#]/.test(t)) && leaf.some(t => terms.has(t)))
      const layout = leaf.some(t => /^[.#]/.test(t)) && /(?:display|width|grid|flex|gap|padding|overflow|align-|justify-|--[\w-]+:)/.test(rule.declarations)
      if (hint || local.some(node => references(node, branch)) || layout && containers.some(node => references(node, branch))) {
        selected.add(rule)
        break
      }
    }
  }
  const variables = new Set([...selected].flatMap(rule => variablesOf(rule.declarations)))
  const roots = new Map<typeof rules[number], RegExpMatchArray[]>()
  const dependencies = new Map<string, string[]>()
  for (const rule of rules) if (rule.selector === ':root' || rule.selector === 'html') {
    const declarations = [...rule.declarations.matchAll(/(?:^|;)\s*(--[\w-]+)\s*:[^;]*/g)]
    roots.set(rule, declarations)
    for (const match of declarations) {
      const name = match[1]!
      dependencies.set(name, [...dependencies.get(name) ?? [], ...variablesOf(match[0])])
    }
  }
  for (const name of variables) for (const value of dependencies.get(name) ?? []) variables.add(value)
  const excerpts: { block: T; offset: number; selector: string; text: string; conditions?: string[] }[] = []
  for (const rule of rules) {
    const { block } = rule
    const declarations = roots.get(rule)
    if (declarations) {
      const used = declarations.filter(match => variables.has(match[1]!))
      if (!used.length) continue
      if (used.length < declarations.length || rule.declarations.length > 500) {
        for (const match of used) {
          const start = match[0].indexOf(match[1]!)
          excerpts.push({ block, selector: rule.selector, offset: rule.address.from + match.index! + start, text: match[0].slice(start, start + 500),
            conditions: [...rule.context, rule.selector] })
        }
        continue
      }
    } else if (!selected.has(rule)) continue
    excerpts.push({ block, selector: rule.selector, offset: rule.selectorFrom, text: block.text.slice(rule.selectorFrom, rule.address.to + 1),
      ...(rule.context.length && { conditions: rule.context }) })
  }
  return excerpts
}

export function relatedCssRules(css: string, selectors: readonly string[]) {
  return relatedStyleBlocks([{ text: css }], selectors).map(({ block, selector, ...rule }) => rule)
}
