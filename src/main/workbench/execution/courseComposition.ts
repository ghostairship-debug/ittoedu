import type { z } from 'zod'
import type { CourseInput } from './coursePage'
import type { CourseFlow, Route } from './courseRecipes'
import type { labSchema } from './courseLab'
import { isCelsius } from './courseRecorder'
import { chapterEntries, type Surface } from './courseRoutes'
import { juniorLab } from './courseJuniorLab'
import { companion } from './courseCompanion'
import { groupSurface } from './courseGroups'
import { landscape } from './courseLandscape'
import { coast } from './courseCoast'
import { library } from './courseLibrary'
import { palette } from './coursePalette'

type Look = NonNullable<CourseInput['theme']>
type Stage = Parameters<typeof palette>[1] | 'inset'
type Composition = { look:Look; stage:Stage; surface:Surface }

// These are facts about the manuscript, never instructions to reinterpret the prompt.
// A free drawing, bespoke layout or another teaching apparatus owns its own space.
export function composeStage(input:CourseInput, flow:CourseFlow, nav:Route, guided:boolean): Composition | undefined {
  const {pages,lab,grade,theme,group,setting} = input
  const look = theme === 'pop' || theme === 'paper' ? theme : undefined
  const explicit = look || setting || group
  if (theme && !explicit || pages.some(p => p.paths)) return
  if (!explicit && input.script) return
  if (lab) {
    if (guided && nav === 'lab' && Array.isArray(lab.scene) && !lab.forecast && lab.values.length <= 8 &&
        (look ? look === 'pop' : grade && grade <= 6) && isCelsius(lab) &&
        lab.series.every(s => s.values.every(v => v >= 0 && v <= 100))) return touch(lab)
    return
  }
  if (nav !== 'deck' && nav !== 'sections' && nav !== 'linear') return
  if (!look && !grade && !setting && !group) return
  const copy = pages.map(p => [p.main,p.aside,p.compare,...p.steps??[],...p.order??[],
    ...p.choices?.map(c => c.html)??[]].join(''))
  const illustrated = copy.some(s => /<(?:picture|svg|img|video)\b/i.test(s))
  if (!explicit && copy.some(s => /<(?:canvas|iframe|script|style|form|button|input|select|textarea)\b/i.test(s))) return

  const reading = flow === 'reading' || pages.some(p => /^\s*<blockquote\b/i.test(p.main ?? ''))
  const ink = theme ?? (grade ? grade <= 3 || grade <= 6 && !reading ? 'pop' : 'paper' : group ? 'pop' : 'paper')
  if (group) return frame(ink,'manipulate','groups',groupSurface(group))

  // Preserve room for evidence and long passages. A reading room is neutral,
  // whereas a specific location always comes from the author.
  const scene = setting ?? (reading && grade ? 'library' : undefined)
  const wide = pages.some(p => p.compare) || copy.some(s => /<table\b/i.test(s) || s.replace(/<[^>]+>/g,'').length > 185)
  if (!scene || illustrated && !setting) return frame(ink,'plain')
  const inset = wide || illustrated || input.css || input.script || pages.some(p => p.frame)
  if (scene === 'coast') {
    const chapters = nav === 'sections' ? chapterEntries(pages) : []
    if (chapters.length >= 2 && chapters.length <= 3 && chapters.every(c => [...c.name].length <= 8))
      return frame(ink,'landmarks','bay',coast(),coastPins(chapters))
    const panorama = !reading && !wide && !pages.some(p => p.aside) && pages.some(p => p.order?.length)
    return frame(ink,inset ? 'inset' : panorama ? 'panorama' : 'folio','bay',coast())
  }
  if (scene === 'library') return frame(ink,inset ? 'inset' : 'folio','library',library())
  const art = landscape()
  return frame(ink,inset ? 'inset' : 'folio','alpine',{...art,script:art.script+'\nfunction paintSetting(t){illustrate([1-t,1-t],0,1,t,16.5+3*t)}'})
}

function touch(lab:z.infer<typeof labSchema>): Composition {
  const pal = companion('otter')
  const bench = juniorLab(lab,pal.html)
  return {look:'pop',stage:'touch',surface:{...bench,css:palette('pop','touch') + pal.css + bench.css}}
}

// An explicit label can address an object in the drawing. Unnamed destinations
// take the remaining positions along the route. Keep the original chapter order.
function coastPins(chapters:ReturnType<typeof chapterEntries>) {
  const labels = ['小船','海鸟','灯塔']
  const free = new Set([0,1,2])
  const pins = chapters.map(c => {
    const id = labels.indexOf(c.name)
    return free.delete(id) ? id : -1
  })
  return pins.map(id => {
    if (id >= 0) return id
    const next = [...free][0]!
    free.delete(next)
    return next
  })
}

function frame(look:Look, stage:Stage, kind?:string, art?:Surface, pins?:number[]): Composition {
  const pal = look === 'pop' && !pins && stage !== 'inset' ? companion(kind === 'bay' ? 'otter' : 'rabbit') : undefined
  const header = stage === 'manipulate' || stage === 'plain'
  const helper = pal?.html ?? ''
  const picture = art ? '<div class="world '+kind+'"><div class="picture'+(kind==='alpine'?' r-scene':'')+'">'+art.html+'</div>'
    + (header ? '' : helper) + '</div>' : ''
  const color = look === 'paper' || look === 'pop' ? look : 'base'
  const style = stage === 'inset' ? insetStyle + (color === 'base' ? '' : palette(color,'plain')) : palette(color,stage)
  const script = `;(() => {
    ${art?.script ?? ''}
    ${stage === 'inset' ? insetScript : ''}
    ${header && helper ? "document.querySelector('.c-top').prepend(document.querySelector('.pal'))" : ''}
    ${pins ? `
    const nav = document.querySelector('.c-chapters')
    document.querySelector('.picture').append(nav)
    const tabs = Array.from(nav.querySelectorAll('button'))
    const pins = ${JSON.stringify(pins)}
    tabs.forEach((el,i) => {
      const pin = el.dataset.pin = pins[i]
      const [x,y] = [[36,80],[54,19],[74,44]][pin]
      el.style.setProperty('--x',x+'%')
      el.style.setProperty('--y',y+'%')
      el.setAttribute('aria-label',el.textContent)
    })` : ''}
    ${pal || pins ? `
    function react() {
      ${pal ? `
      const result = pages[courseAt].querySelector('.c-feedback:not([hidden])')?.dataset.result
      document.querySelector('.pal').parentElement.dataset.emotion = result === 'right' ? 'joy' : result === 'wrong' ? 'think' : ''` : ''}
      ${pins ? `
      tabs.forEach((b,i) => b.classList.toggle('visited',pages.slice(+b.dataset.to,tabs[i+1] ? +tabs[i+1].dataset.to : undefined)
        .some(page => page.querySelector('.c-feedback[data-result=right]:not([hidden])'))))` : ''}
    }
    new MutationObserver(react).observe(document.querySelector('.c-deck'),{subtree:true,attributes:true,attributeFilter:['hidden','data-result']})
    document.addEventListener('course-enter',react)
    react()` : ''}
    ${art && kind !== 'groups' ? `
    function syncSetting() {paintSetting(courseAt/Math.max(1,pages.length-1))}
    document.addEventListener('course-enter',syncSetting)
    syncSetting()` : ''}
  })();`
  return {look,stage,surface:{html:picture+(header?helper:''),css:style+(art?.css??'')+(pal?.css??''),
    script:art || pal ? script : ''}}
}

// An authored scene and a page with its own controls share the heading strip.
// Move the same illustration into the viewer and back; do not clone active SVG ids.
const insetStyle = `
.c-top .art-preview{flex:none;width:clamp(92px,9vw,157px);padding:0;border:0;background:none;cursor:zoom-in}
.art-preview .picture,.art-view .picture{overflow:hidden;border-radius:.45em;box-shadow:0 0 0 1px #142b4626}
:is(.art-preview,.art-view) .picture>svg{display:block;width:100%;height:auto}
.art-view{width:min(94vw,148svh);padding:1em;border:0;background:var(--paper);color:var(--ink)}
.art-view button{display:block;margin:1em auto 0}
@media(max-width:640px){.c-top .art-preview{width:58px}.c-top:has(.art-preview){gap:.5em}}
`
const insetScript = `
const preview = document.createElement('button')
preview.className = 'art-preview'
preview.title = '放大场景'
preview.setAttribute('aria-label',preview.title)
const artNode = document.querySelector('body>.world')
preview.append(artNode)
document.querySelector('.c-top strong').after(preview)
const view = document.createElement('dialog')
view.className = 'art-view'
const close = document.createElement('button')
close.textContent = '返回课堂'
view.append(close)
document.body.append(view)
preview.onclick = () => {view.prepend(artNode);view.showModal()}
close.onclick = () => view.close()
view.onclose = () => {preview.append(artNode);preview.focus()}
`

// A widget may supply its own ink but no paper. Only back a transparent
// widget on the host ground, leaving painted backgrounds and controls alone.
export const legibility: Surface = {
  html:'',
  css:`
:where([data-mat=light]){--mat:#fffdf5}
:where([data-mat=dark]){--mat:#122334}
:where([data-mat]){background-color:var(--mat);box-shadow:0 0 0 .4em var(--mat);border-radius:.4em}
`,
  script:`;(() => {
    function luminance(rgb) {
      if (!rgb.startsWith('rgb(')) return NaN
      const [r,g,b] = rgb.match(/[0-9.]+/g).map(n => n/255).map(v => v<=.04045 ? v/12.92 : ((v+.055)/1.055)**2.4)
      return .2126*r+.7152*g+.0722*b
    }
    function mount(slide) {
      const base = getComputedStyle(document.body)
      if (base.backgroundImage !== 'none') return
      const paper = luminance(base.backgroundColor)
      for (const panel of slide.querySelectorAll(':is(.c-scene,.c-task)>:is(div,section,article,figure,p,blockquote):only-child')) {
        if (panel.hasAttribute('data-mat') || !panel.textContent.trim()) continue
        const ink = luminance(getComputedStyle(panel).color)
        if (!((Math.max(ink,paper)+.05)/(Math.min(ink,paper)+.05)<3)) continue
        let node = panel
        while (node !== document.body) {
          const style = getComputedStyle(node)
          if (style.backgroundImage !== 'none' || style.backgroundColor !== 'rgba(0, 0, 0, 0)') break
          node = node.parentElement
        }
        if (node === document.body) panel.dataset.mat = ink < .18 ? 'light' : 'dark'
      }
    }
    document.addEventListener('course-enter',e=>mount(e.target))
    mount(pages[courseAt])
  })();`,
}
