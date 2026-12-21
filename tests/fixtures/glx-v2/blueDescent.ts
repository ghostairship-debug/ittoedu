import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { buildToc, type ProjectData } from '../../../src/core/v2/guolingProject'
import { ProjectEditSession } from '../../../src/core/v2/projectEdit'

// Use the author's deck, illustrations and programs, without loading a slide
// player, historical container or generated delivery. Original files stay read-only.
interface Appearance {
  fontFamily: string; fontSize: number; bold?: boolean; color: string; lineHeight: number
  align?: string; letterSpacing?: number; verticalAlign?: string; padding?: number
  backgroundColor?: string; backgroundOpacity?: number; borderColor?: string; borderWidth?: number
  borderOpacity?: number; shadows?: { x: number; y: number; blur: number; color: string }[]
}
type Item = { x: number; y: number; width: number; height: number } & (
  { type: 'text'; text: string; appearance: Appearance; to?: string; entrance?: boolean } |
  { type: 'shape'; fill: string; opacity: number } |
  { type: 'graphic' | 'image'; key: string; fit: string } |
  { type: 'program'; key: string; label: string }
)
interface Scene {
  key: string; name: string; chapter: string; objects: Item[]; initial?: string
  states?: { key: string; objects: Item[] }[]
  depth: number; depthLabel: string; nextLabel: string
}
const root = join(process.cwd(), 'docs/creative-production/works/blue-descent')
const load = createRequire(join(root, 'src/deck.mjs'))
const { canvas, scenes, projectTitle, files: images, graphics }: {
  canvas: { width: number; height: number }; scenes: Scene[]; projectTitle: string
  files: Record<string, string>; graphics: Record<string, string>
} = load('./deck.mjs')
type Renderer = (sceneId: string) => string
const programs: Record<string, Renderer> = load('./programs.mjs')
const diagrams: Record<string, Renderer> = load('./diagrams.mjs')
const renderers: Record<string, Renderer> = {
  ...diagrams, ...programs, surfaceHTML: programs.surfaceLightHTML, colourHTML: programs.coloursHTML,
}
const pages = scenes.map(({ key, name, chapter }, i) => ({
  id: key, title: name, chapter, path: 'pages/page-' + (i + 1) + '.html', ...canvas,
  nextPageId: key === 'opening' ? 'pressure' : key === 'pressure' ? 'evidence' : undefined,
}))
const lab = 'modules/pressure.html'
const evidence = pages[17].path
const byOrder = scenes.map(s => s.key)
byOrder.splice(4, 0, ...byOrder.splice(7, 1))

const movie = 'modules/jellyfish-crossota-loop.mp4'
const movieSource = join(root, 'media/jellyfish-crossota-loop.mp4')
const poster = 'jellyfish-crossota-poster.jpg'
const fonts = ['noto-sans-sc-500.ttf', 'noto-sans-sc-700.ttf', 'noto-serif-sc-500.ttf']
const fontFace = (family: string, weight: number, file: string) =>
  `@font-face{font-family:"${family}";font-weight:${weight};src:url("../media/${file}") format("truetype")}`
const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;')
const box = (o: Item, z: number) =>
  `position:absolute;left:${o.x}px;top:${o.y}px;width:${o.width}px;height:${o.height}px;z-index:${z}`

function textStyle(a: Appearance) {
  const tint = (color: string, alpha = 1) => `color-mix(in srgb,${color} ${alpha * 100}%,transparent)`
  return [
    `font-family:"${a.fontFamily}",sans-serif;font-size:${a.fontSize}px;font-weight:${a.bold ? 700 : 500}`,
    `line-height:${a.lineHeight};color:${a.color};letter-spacing:${a.letterSpacing ?? 0}px`,
    `text-align:${a.align ?? 'left'};padding:${a.padding ?? 0}px`,
    a.verticalAlign === 'middle' && 'display:flex;align-items:center',
    a.backgroundColor && 'background:' + tint(a.backgroundColor, a.backgroundOpacity),
    a.borderColor && `border:${a.borderWidth}px solid ${tint(a.borderColor, a.borderOpacity)}`,
    a.shadows && 'text-shadow:' + a.shadows.map(s => `${s.x}px ${s.y}px ${s.blur}px ${s.color}`).join(','),
  ].filter(Boolean).join(';')
}

function assets() {
  const files: ProjectData['files'] = {}
  const media = (file: string) => new Uint8Array(readFileSync(join(root, 'media', file)))
  for (const name of [...Object.values(images), ...fonts]) files['media/' + name] = media(name)
  files['modules/' + poster] = media(poster)
  files['media/Noto-OFL.txt'] = readFileSync(join(root, 'media/Noto-OFL.txt'), 'utf8')
  for (const [key, svg] of Object.entries(graphics)) files['media/' + key + '.svg'] = svg
  return files
}

// The route program originally bound page numbers to the old presentation
// host. Bind them once to stable page IDs via the standard reader instead.
function route(html: string) {
  return html.replace(/data-scene="(\d+)"/g, (_, index) => 'data-scene="' + pages[Number(index)].id + '"')
    .replace(/<script>[\s\S]*?<\/script>/, `<script>
      for (const button of document.querySelectorAll('[data-scene]')) {
        button.onclick = () => parent.postMessage({ destination: button.dataset.scene }, '*')
      }
    </script>`)
}

function program(key: string, scene: Scene) {
  const html = renderers[key + 'HTML'](scene.key)
  let source = key === 'route' ? route(html) : html
  // The author starts a muted clip on entry and pauses it on exit. The
  // reader preloads every frame, so use actual visibility for both events.
  if (key === 'movie') source = source.replace(/<script>([\s\S]*?)<\/script>/, (_, init) => `<script>
    const clip = document.querySelector('video')
    let started = false
    new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) { clip.pause(); return }
      if (started) return
      started = true;
      ${init}
    }).observe(clip)
  </script>`)
  return source.replace('<style>', '<style>' + fontFace('Blue Descent Sans', 500, fonts[0]))
}

const originalLab = program('pressure', scenes[7])

function pageSource(scene: Scene, files: ProjectData['files']) {
  function object(o: Item, z: number) {
    const style = box(o, z)
    switch (o.type) {
      case 'shape': return `<i aria-hidden="true" style="${style};background:${o.fill};opacity:${o.opacity}"></i>`
      case 'image':
      case 'graphic': {
        const name = o.type === 'image' ? images[o.key] : o.key + '.svg'
        return `<img alt="" src="../media/${name}" style="${style};object-fit:${o.fit === 'stretch' ? 'fill' : o.fit}">`
      }
      case 'text': {
        const attr = `style="${style};${escape(textStyle(o.appearance))}"` + (o.entrance ? ' class="entrance"' : '')
        return o.to ? `<button ${attr} data-answer="${o.to.slice(1)}">${escape(o.text)}</button>`
          : `<p ${attr}>${escape(o.text)}</p>`
      }
      case 'program': {
        if (o.key === 'pressure') return '' // The live experiment is a separate canvas block.
        const path = 'modules/' + scene.key + '-' + o.key + '.html'
        files[path] = program(o.key, scene)
        const passive = o.key === 'surface' || o.key === 'floor' ? ';pointer-events:none' : ''
        return `<iframe title="${escape(o.label)}" src="../${path}" style="${style}${passive}"></iframe>`
      }
    }
  }
  const common = scene.objects.map(object).join('')
  const choices = scene.states?.map(state => {
    // Keep feedback text first in reading order while preserving visual stacking.
    const content = state.objects.map((item, i) => object(item, scene.objects.length + i))
    return `<aside id="${state.key}"${scene.initial === state.key ? '' : ' hidden'}>${content.slice(1).join('')}${content[0]}</aside>`
  }).join('') ?? ''
  const actions = scene.states ? `<script>for (const button of document.querySelectorAll('[data-answer]')) {
    button.onclick = () => {
      for (const reply of document.querySelectorAll('aside')) reply.hidden = reply.id !== button.dataset.answer
    }
  }</script>` : scene.key === 'route' ? `<script>
    addEventListener('message', event => {
      if (event.source === document.querySelector('main iframe').contentWindow) window.reader.go(event.data.destination)
    })
  </script>` : ''
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>${escape(scene.name)}</title>
    <style>
      ${fontFace('Noto Sans SC', 500, fonts[0])}
      ${fontFace('Noto Sans SC', 700, fonts[1])}
      ${scene.objects.some(o => o.type === 'text' && o.appearance.fontFamily === 'Noto Serif SC') ? fontFace('Noto Serif SC', 500, fonts[2]) : ''}
      *{box-sizing:border-box}body{margin:0;background:#04111d;color:#f2eee4;font:500 21px "Noto Sans SC",sans-serif}
      iframe{display:block;border:0}p,button{margin:0;white-space:pre-wrap}button{cursor:pointer;color:inherit}
      button:is(:focus-visible,:hover){outline:2px solid #efc187}
      @media(prefers-reduced-motion:no-preference){.entrance{animation:enter .65s ease-out .06s backwards}}
      @keyframes enter{from{opacity:0}}
      footer{position:absolute;top:812px;left:5%;right:5%;height:88px;border-top:1px solid #a9ccd250;
        display:flex;align-items:center;gap:28px;color:#b7cbd6}
      footer button{border:0;background:transparent;font:inherit;padding:9px}
      footer button:last-child{margin-left:auto;color:#8bd9d1}
    </style><body>
    <iframe aria-hidden="true" src="../water/${scene.key}.html" style="position:absolute;width:100%;height:100%;pointer-events:none"></iframe>
    <main>${common}${choices}${actions}</main>
    <footer><button data-jump="route">◎ 航线</button><span>${escape(scene.chapter)}</span><span>${escape(scene.depthLabel)}</span>
      <button onclick="window.reader.previous()" aria-label="上一幕">←</button>
      <button ${scene.key === 'sources' ? 'data-jump="opening"' : 'onclick="window.reader.next()"'}>${escape(scene.nextLabel)}</button></footer></body></html>`
}

// Author the two global layers with the same ocean animation and per-scene
// depth metadata. The footer above uses native HTML and the current reader.
function water(scene: Scene, index: number) {
  return programs.oceanHTML('').replace(/let depth\s*=\s*0,\s*target\s*=\s*0,\s*chapter\s*=\s*0/,
    `let depth=${scene.depth},target=${scene.depth},chapter=${index}`)
}

const originalChoices = pageSource(scenes[17], {})
function blueDescent() {
  const files = assets()
  for (const [i, scene] of scenes.entries()) {
    files[pages[i].path] = pageSource(scene, files)
    files['water/' + scene.key + '.html'] = water(scene, i)
  }
  files[lab] = originalLab
  files['extra.html'] = '<p>临时过渡页</p>'
  const z = scenes[7].objects.findIndex(o => o.type === 'program' && o.key === 'pressure')
  const { x, y, width: w, height: h } = scenes[7].objects[z]
  return new ProjectEditSession({
    manifest: { schemaVersion: 2, projectId: 'blue-descent', title: projectTitle, entry: pages[0].path, media: [movie] },
    deck: { pages, toc: buildToc(pages) }, bindings: { links: [] },
    canvas: { blocks: [{ id: 'lab', pageId: 'pressure', path: lab, frame: { x, y, w, h, z } }], cameras: [], states: [] },
    files,
  })
}

export { blueDescent, byOrder, canvas, evidence, lab, movie, movieSource, originalChoices, originalLab, pages, scenes }
