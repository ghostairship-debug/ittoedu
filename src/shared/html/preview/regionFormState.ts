/** Also injected into the GLX frame. Form properties can switch CSS panels
 * without events or DOM mutations. Keep only matching elements, never values. */
export function observeRegionFormState(doc: Document) {
  const selectors = [':checked', ':invalid', ':out-of-range', ':placeholder-shown', ':indeterminate']
  const initial = selectors.map(selector => [...doc.querySelectorAll(selector)])
  return () => selectors.every((selector, i) => {
    const nodes = doc.querySelectorAll(selector)
    return nodes.length === initial[i].length && initial[i].every((node, j) => node === nodes[j])
  })
}
