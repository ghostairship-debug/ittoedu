// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { extractHtmlResources } from '../../src/core/htmlImport/extractHtmlResources'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'

async function offline(text: string) {
  const closure = extractHtmlResources({ html: text, portableData: true })
  const bytes = await preparePortableHtml({ filename: 'index.html', text, closure })
  return new TextDecoder().decode(bytes)
}

it('preserves business JSON and metadata while stripping marked author data from a standalone reader', async () => {
  const data = { path: 'guide/.guoling/notes', domTextOverrides: { key: 'source-guoling.web' } }
  const html = await offline(`<meta name="description" content="${data.path}"><meta data-guoling-project content="private">
    <script id="data" type="application/json">${JSON.stringify(data)}</script>
    <script data-guoling-project type="application/json">{"domTextOverrides":"private"}</script>
    <script id="cw-html-authoring-consumer">window.private = true</script>
    <p data-guoling-editor="private">Ready</p>`)
  const { document } = new JSDOM(html).window
  expect(JSON.parse(document.getElementById('data')?.textContent ?? 'null')).toEqual(data)
  expect(document.querySelector('meta[name="description"]')?.getAttribute('content')).toBe(data.path)
  expect(html).not.toMatch(/private|data-guoling-|cw-html-authoring-consumer/)
})

it('keeps authored text, styles and scripts executable when they mention editor terms', async () => {
  const html = await offline(`<style>p::after{content:"source-guoling.web"}</style><p>domTextOverrides</p>
    <button>Read</button><output></output>
    <script>document.querySelector('button').onclick = () => document.querySelector('output').value = 'guide/.guoling/notes'</script>
    <script type="module" data-guoling-module-base="lesson">window.example = "source-guoling.web"</script>`)
  const { window } = new JSDOM(html, { runScripts: 'dangerously' })
  try {
    const { document } = window
    document.querySelector('button')!.click()
    expect(document.querySelector('output')!.value).toBe('guide/.guoling/notes')
    expect(document.querySelector('p')!.textContent).toBe('domTextOverrides')
    expect(document.querySelector('style')!.textContent).toContain('source-guoling.web')
    expect(document.querySelector('script[type=module]')?.textContent).toContain('source-guoling.web')
    expect(html).not.toContain('data-guoling-module-base')
  } finally { window.close() }
})
