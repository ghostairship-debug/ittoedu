import type { ComponentAuthorBinding } from '../contracts/component-platform/runtime'

/** Capture the siblings before their first removal or insertion in the middle.
 * Parser appends need no copy. The observer starts before the author's scripts
 * and stops at the first editable scan. Keep self-contained for the sandbox. */
export function observeHtmlSourceOrder(root: Node, classes?: WeakMap<Node, string>) {
  const order = new WeakMap<Node, Node[]>()
  const collect = (records: MutationRecord[]) => {
    const changes = new Map<Node, MutationRecord[]>()
    for (const record of records) {
      if (record.type === 'attributes') {
        if (classes && !classes.has(record.target)) classes.set(record.target, record.oldValue ?? '')
        continue
      }
      if (order.has(record.target)) continue
      const batch = changes.get(record.target)
      if (batch) batch.push(record)
      else if (record.removedNodes.length || record.nextSibling) changes.set(record.target, [record])
    }
    for (const [parent, batch] of changes) {
      const before: Node[] = [...parent.childNodes]
      for (const change of batch.reverse()) {
        const at = change.previousSibling ? before.indexOf(change.previousSibling) + 1 : 0
        before.splice(at, change.addedNodes.length, ...change.removedNodes)
      }
      order.set(parent, before)
    }
  }
  const observer = new MutationObserver(collect)
  observer.observe(root, { childList: true, subtree: true,
    ...(classes && { attributeFilter: ['class'], attributeOldValue: true }) })
  return () => {
    collect(observer.takeRecords())
    observer.disconnect()
    return order
  }
}

/** A fresh static field is written at the parser address, while the layer
 * list still presents the live order. Never reshape a dynamic binding. */
export function bindingAtSource(binding: ComponentAuthorBinding, domPath: readonly { name: string; index: number }[]) {
  const path = binding.path
  const start = domPath.length - path.length
  if (start < 0 || path.some(({ tag }, i) => tag !== domPath[start + i]!.name)
    || path.every(({ index }, i) => index === domPath[start + i]!.index)) return binding
  return { ...binding, path: path.map((step, i) => ({ ...step, index: domPath[start + i]!.index })) }
}
