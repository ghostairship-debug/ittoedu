// Also serialized into the editor frame. Compare the same leaf sections on
// both sides, accounting for stacks and the slides Reveal removes on startup.
export function revealSlides(root: ParentNode) {
  const containers = root.querySelectorAll('.reveal > .slides')
  if (containers.length !== 1) return []
  const pages = containers[0].querySelectorAll(':scope > section, :scope > section > section')
  return Array.from(pages).filter(page => !page.closest('[data-visibility="hidden"]') && !page.querySelector(':scope > section'))
    .map(page => {
      const heading = page.querySelector('h1,h2,h3,h4,h5,h6')
      const text = (heading ?? page).textContent?.trim() ?? ''
      const caption = !heading && page.hasAttribute('data-markdown') ? text.split(/\r?\n/)[0].replace(/^#{1,6}\s+/, '') : text
      const title = caption.replace(/\s+/g, ' ').slice(0, 80) || page.querySelector('img[alt]')?.getAttribute('alt') || page.id
      return { page, title }
    })
}
