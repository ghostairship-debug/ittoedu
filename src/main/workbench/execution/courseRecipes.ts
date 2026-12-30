// The author chooses a teaching intent. Concrete variants stay local, including
// their CSS. A more specific match refines a generic one, independent of order.
export const courseFlows = ['course','reading','practice','explore','sections','linear','story','quest','lab','dossier'] as const
export type CourseFlow = typeof courseFlows[number]
export const routes = ['deck','linear','sections','story','quest','lab','dossier'] as const
export type Route = typeof routes[number]
type Material = {
  main?: string; aside?: string; steps?: string[]; compare?: string
  choices?: unknown[]; order?: unknown[]; chapter?: string; paths?: Record<string,string>
  frame?: string
}
type Plan = {pages: Material[]; lab?: unknown; nav?: Route}

export function resolveRoute(flow: CourseFlow, input: Plan): Route {
  if (input.nav) return input.nav
  // An authored decision graph needs traversal history. Inferring a map
  // here would let students open outcomes directly and skip each decision.
  if (input.pages.some(p => p.paths)) return 'story'
  if (routes.some(n => n === flow)) return flow as Route
  if (input.pages.some(p => p.chapter)) return 'sections'
  if (input.lab) return 'lab'
  return 'deck'
}

export type Recipe = {
  id: string
  when: Partial<ReturnType<typeof pageFacts>>
  css?: string
  stepsWithScene?: boolean
}

function pageFacts(page: Material, nav: Route) {
  const source = page.main?.trim() ?? ''
  const choices = !!page.choices?.length
  const order = !!page.order?.length
  const steps = !!page.steps?.length
  const task = choices || order
  const picture = /^<(?:svg|picture|img|video)\b/i.test(source)
  return {
    nav, choices, order, steps, task, picture, scene: !!source,
    compare: !!page.compare, paths: !!page.paths,
    textPair: !!page.compare && !!source && [source,page.compare].every(s =>
      !/<(?:img|picture|video|svg|canvas|iframe|object)\b/i.test(s) && !!s.replace(/<[^>]+>/g,'').trim()),
    aside: !!page.aside,
    quote: /^<blockquote\b/i.test(source),
    table: /<table\b/i.test(source),
    brief: !picture && source.replace(/<[^>]+>/g,'').length <= 85,
    many: (page.choices?.length ?? 0) >= 4,
  }
}

// Rules only rearrange the same editable material. A missing match may never
// discard the learner's task, an illustration, or a custom widget.
export const pageRecipes: Recipe[] = [
  {id:'split', when:{}},
  {id:'focus', when:{scene:false}, css:`
[data-frame=focus] .c-task{width:min(100%,42em);justify-self:center;margin:auto;padding-inline:0;border:none}
[data-frame=focus] .c-task::before{display:none}`},
  {id:'stage', when:{scene:true,aside:false,steps:false,task:false}, css:`
[data-frame=stage] .c-scene{align-self:center;width:min(100%,65em)}`},
  {id:'read', when:{quote:true,aside:true}, css:`
[data-frame=read] .c-body{grid-template-columns:minmax(0,1.1fr) minmax(0,1fr)}
[data-frame=read] .c-scene{text-wrap:pretty}`},
  {id:'records', when:{table:true,aside:true,task:false}, css:`
[data-frame=records] .c-body{grid-template-columns:minmax(0,1.65fr) minmax(0,1fr)}
[data-frame=records] .c-scene{overflow:auto}`},
  {id:'balance', when:{task:true,brief:true,scene:true,many:true}, css:`
[data-frame=balance] .c-body{grid-template-columns:minmax(0,1fr) minmax(0,1.35fr)}`},
  {id:'evidence', when:{scene:true,task:true,steps:true},stepsWithScene:true},
  {id:'parallel', when:{compare:true,scene:true,textPair:true}, css:`
[data-frame=parallel] .c-body{grid-template-columns:minmax(0,2.35fr) minmax(0,1fr)}
.c-parallel{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,13em),1fr));gap:1em}
.c-parallel>div{min-width:0;overflow:auto;border-block-start:3px solid var(--accent);padding:.6em 0}
.c-parallel>div+div{border-color:var(--muted)}
.c-parallel+.c-tools{justify-content:center;flex-wrap:wrap}
.c-parallel+.c-tools button[aria-pressed=true]{background:var(--accent);color:var(--paper)}
@media(prefers-reduced-motion:no-preference){.c-parallel>div:not([hidden]){animation:read-in .32s ease-out}}
@keyframes read-in{from{opacity:.2;transform:translateY(.4em)}}`},
  {id:'swipe', when:{compare:true,scene:true,task:false,textPair:false}, css:`
[data-frame=swipe] .c-body{grid-template-columns:minmax(0,1.55fr) minmax(0,1fr)}`},
  {id:'stack', when:{nav:'lab'},css:`
[data-frame=stack] .c-body{display:flex;flex-direction:column;align-items:stretch;justify-content:center;gap:1em}
[data-frame=stack] .c-task{border:0;padding:0}
[data-frame=stack] .c-task::before{display:none}`},
  {id:'panorama', when:{nav:'story',picture:true,compare:false},css:`
body[data-nav=story] .slide[data-frame=panorama] .c-scene{position:absolute;inset:0;width:100%;max-width:none;z-index:-1}
body[data-nav=story] [data-frame=panorama] .c-scene>:is(svg,picture,img,video){width:100%;height:100%;max-height:none;object-fit:cover}
body[data-nav=story] [data-frame=panorama] .c-scene::after{content:"";position:absolute;inset:0;background:linear-gradient(#03091791,transparent 28%,transparent 51%,#030917e8 92%);pointer-events:none}
@media(max-aspect-ratio:1/1){
body[data-nav=story] .slide[data-frame=panorama] .c-scene{position:relative;inset:auto;height:auto;z-index:0}
body[data-nav=story] [data-frame=panorama] .c-scene::after{display:none}
}`},
]

// Concrete whole-course variants are also host data. Adding designs never
// changes produce.layout or composeCourse's input schema.
type CourseFacts = {
  nav:Route; flow:CourseFlow; artwork:boolean; branch:boolean; chapters:boolean
  instrument:boolean; assessment:boolean; lab:boolean; single:boolean; long:boolean; custom:boolean
}
export type Preset = {
  id:string; when:Partial<CourseFacts>; theme:'chalk'|'studio'|'field'|'press'; css?:string
}

export const coursePresets: Preset[] = [
  {id:'board',when:{},theme:'chalk'},
  {id:'observation',when:{flow:'explore'},theme:'field'},
  {id:'practice',when:{flow:'practice'},theme:'studio'},
  {id:'workbook',when:{nav:'sections'},theme:'press'},
  {id:'storybook',when:{nav:'story'},theme:'studio'},
  {id:'mission',when:{nav:'quest'},theme:'studio'},
  {id:'bench',when:{nav:'lab'},theme:'field'},
  {id:'instrument',when:{instrument:true},theme:'field'},
  {id:'archive',when:{nav:'dossier'},theme:'field'},
  {id:'theatre',when:{nav:'story',artwork:false,custom:false},theme:'studio',css:`
/* An unillustrated scene becomes a recital stage, using only its own text. */
body[data-preset=theatre]{
  overflow-x:hidden;background:radial-gradient(ellipse at 50% 66%,#543046 0%,#210f22 47%,#0e0b18 81%)
}
body[data-preset=theatre]::before,body[data-preset=theatre]::after{
  content:"";display:block;pointer-events:none;position:absolute;inset:0;z-index:-1
}
body[data-preset=theatre]::before{
  background:repeating-linear-gradient(90deg,#240c1c,#681e31 2%,#a63e46 5%,#50142a 7%,#2a0b1b 9%);
  mask-image:linear-gradient(90deg,#000,#0004 12%,transparent 27%,transparent 73%,#0004 88%,#000)
}
body[data-preset=theatre]::after{
  background:conic-gradient(from 156deg at 39% -10%,transparent,#ffce8930 10deg,#ffce891a 31deg,transparent 46deg),
    conic-gradient(from 131deg at 76% -12%,transparent,#ffe8b512 57deg,#ffeab224 75deg,transparent 88deg),
    radial-gradient(ellipse 44% 4% at 50% 86%,#feb77829,transparent)
}
body[data-preset=theatre] .c-heading{align-self:center;text-align:center}
body[data-preset=theatre] .c-heading h1{font-size:clamp(22px,2vw,36px);color:#ffcf90;letter-spacing:.22em}
body[data-preset=theatre] .slide.active .c-body{justify-content:center;gap:5svh;text-align:center;margin:auto;width:min(94%,45em)}
body[data-preset=theatre] .c-scene{font:600 clamp(30px,min(4.1vw,7svh),80px)/1.62 'STZhongsong','KaiTi',serif;text-wrap:balance;color:#fff6e0}
body[data-preset=theatre] .c-task{font-size:1.02em;color:#ffdfca}
body[data-preset=theatre] .c-paths{justify-content:center;gap:1em;margin-top:.8em}
body[data-preset=theatre] .c-paths button{background:#411828af;border:1px solid #f1c7929c}
body[data-preset=theatre] .c-step{text-align:left}
@media(prefers-reduced-motion:no-preference){
  @keyframes voice-light{from{opacity:.38}to{opacity:1}}
  @keyframes speak{from{opacity:0;transform:translateY(.5em);filter:blur(6px)}}
  body[data-preset=theatre]::after{animation:voice-light 5s ease-in-out infinite alternate}
  body[data-preset=theatre] .slide.active .c-scene{animation:speak .65s both}
}
`},
]

// Match the active teaching environment first. Never rank by title keywords
// or by the order in which files happened to be loaded.
function select<T extends {nav:Route;instrument?:boolean;compare?:boolean}, V extends {id:string;when:Partial<T>}>(facts:T, catalog:V[], fallback:V) {
  let best = fallback, score = -1
  for (const item of catalog) {
    const keys = Object.keys(item.when) as (keyof T)[]
    if (!keys.every(k => facts[k] === item.when[k])) continue
    const weight = keys.length + (item.when.instrument ? 2 : item.when.nav || item.when.compare ? 1 : 0) * Object.keys(facts).length
    if (weight > score || weight === score && item.id < best.id) {
      best = item
      score = weight
    }
  }
  return best
}

export function choosePreset(flow: CourseFlow, input:Plan & {script?:string;css?:string;instrument?:boolean}, catalog = coursePresets) {
  const { pages } = input
  const facts:CourseFacts = {
    flow,nav:resolveRoute(flow,input),instrument:!!input.instrument,single:pages.length===1,long:pages.length>10,
    artwork:pages.some(p => !!p.compare || /<(?:img|picture|svg|canvas|video|iframe)\b/i.test((p.main??'')+(p.aside??''))),
    branch:pages.some(p => !!p.paths),chapters:pages.some(p => !!p.chapter),lab:!!input.lab,
    assessment:pages.some(p=>!!(p.choices?.length || p.order?.length)),custom:!!(input.css || input.script),
  }
  return select(facts,catalog,coursePresets[0]!)
}

export function chooseRecipe(page: Material, nav: Route, catalog = pageRecipes): Recipe {
  const override = page.frame && catalog.find(r => r.id === page.frame)
  return override || select(pageFacts(page,nav),catalog,pageRecipes[0]!)
}
