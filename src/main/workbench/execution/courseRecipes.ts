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
  if (routes.some(n => n === flow)) return flow as Route
  if (input.pages.some(p => p.paths)) return 'story'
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
  {id:'swipe', when:{compare:true,scene:true,task:false}, css:`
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

// A named local override wins. Otherwise, prioritize the active environment,
// then the most specific matching content shape, then a stable tie break.
export function chooseRecipe(page: Material, nav: Route, catalog = pageRecipes): Recipe {
  const override = page.frame && catalog.find(r => r.id === page.frame)
  if (override) return override
  const facts = pageFacts(page, nav)
  let best = pageRecipes[0]!
  let score = -1
  for (const recipe of catalog) {
    const keys = Object.keys(recipe.when) as (keyof typeof facts)[]
    if (!keys.every(k => facts[k] === recipe.when[k])) continue
    const weight = keys.length + (recipe.when.nav ? Object.keys(facts).length : 0)
    if (weight > score || weight === score && recipe.id < best.id) {
      best = recipe
      score = weight
    }
  }
  return best
}
