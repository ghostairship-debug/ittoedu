import path from 'node:path'
import { z } from 'zod'
import type { ModelJsonObject, ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import { escapeHtmlText as text } from '../../../shared/html/htmlSourceEscaping'
import type { ProjectPart } from './productionProject'
import { activityMarkup, activityScript, activityStyle } from './courseActivity'
import { courseCursor, courseNavigation } from './courseNavigation'
import { courseStyle } from './courseStyle'
import { courseMotion } from './courseMotion'
import { courseThemes } from './courseThemes'
import { chooseRecipe, resolveRoute, routes, type CourseFlow, type Recipe } from './courseRecipes'
import { pathButtons, pressStyle, routeSurface } from './courseRoutes'
import { labSchema, labSurface } from './courseLab'
import { questSurface } from './courseQuest'
import { dossierSurface } from './courseDossier'

const guide: Record<CourseFlow,string> = {
  explore:'先记录首题初猜，末尾讲评。', reading:'可随时返回首页原文。', practice:'可回看最近的分步例题。',
  course:'', sections:'每个板块首项写 chapter 名，可直接选讲。', linear:'依次推进，无跳页。',
  story:'故事按序推进。分岔处 paths 写选项到目标标题的映射，空对象收束。',
  lab:'lab 给横轴名、取值和对应测量序列，常驻实验台。', dossier:'各项为可收藏、对照的线索，末项作判定。',
  quest:'每项为地图任务，挑战成功收集星星。',
}

const pageSchema = z.object({
  title:z.string(), main:z.string().optional(), aside:z.string().optional(),
  steps:z.array(z.string()).optional(), compare:z.string().optional(),
  order:z.array(z.string()).optional(),
  choices:z.array(z.object({html:z.string(),correct:z.boolean().optional(),feedback:z.string().optional()})).optional(),
  chapter:z.string().optional(), paths:z.record(z.string(),z.string()).optional(),
  frame:z.string().optional(),
})
const course = z.object({
  title:z.string(), pages:z.array(pageSchema).min(1),
  theme:z.enum(['field','chalk','studio','press']).optional(), nav:z.enum(routes).optional(),
  lab:labSchema.optional(), css:z.string().optional(), script:z.string().optional(),
})

// Offer the parts needed for this intent. Direct overrides are accepted by
// the same parser regardless of which fields are advertised to this author.
export function courseSubmission(flow: CourseFlow, to: string, project = false) {
  const page = pageSchema.omit({
    ...(flow === 'sections' || flow === 'course' ? {} : {chapter:true}),
    ...(flow === 'story' || flow === 'course' ? {} : {paths:true}),
  })
  const form = (flow === 'lab' ? course : course.omit({lab:true})).extend({pages:z.array(page).min(1)})
  const { $schema, ...schema } = z.toJSONSchema(form)
  return {
    tool:{
      name:'composeCourse', inputSchema:schema as ModelJsonObject,
      description:'一次交整课。' + guide[flow]
        + 'main、aside 可放 HTML。steps 用“展开下一步”揭示，compare 对照 main，choices 单选，不评分省 correct，order 交正确顺序。可换 nav、以 frame 指定 split 或 stack，或自写样式与互动。',
    } satisfies ModelToolDefinition,
    body(args:string) {
      const input = course.parse(JSON.parse(args))
      const nav = resolveRoute(flow,input)
      const {pages} = input
      const steps = pages.flatMap((p,i) => p.steps?.length ? [i+1] : [])
      const predict = flow === 'explore' ? pages.findIndex(p => p.choices?.length) : -1
      const note = [
        '装配了 '+pages.length+' 个场景，'+(nav === 'deck' ? '目录可重新开课' : nav+'，可重开'),
        predict >= 0 && '第 '+(predict+1)+' 页记初猜，末页可回顾',
        steps.length && '第 '+steps.join('、')+' 页用“展开下一步”',
        project && '教学内容在入口，各页分段',
      ].filter(Boolean).join('。')
      return {parts:composeCourse(input,flow,to,project),note}
    },
  }
}

function scene(pages:z.infer<typeof pageSchema>[], i:number, predict:boolean, recipe:Recipe) {
  const page = pages[i]!
  const {scene,task} = activityMarkup(page,predict)
  const steps = page.steps?.map(s => '<div class="c-step" hidden>'+s+'</div>').join('\n') ?? ''
  const reveals = steps ? '<div class="c-steps">'+steps+'</div>' : ''
  const visual = scene + (recipe.stepsWithScene ? reveals : '')
  const activity = (page.aside ?? '') + (recipe.stepsWithScene ? '' : reveals) + task + pathButtons(page.paths,pages)
  return `<section class="slide${i === 0 ? ' active' : ''}" id="lesson-${i+1}" data-frame="${recipe.id}">
<header class="c-heading"><small class="c-kicker">${String(i+1).padStart(2,'0')}</small><h1>${text(page.title)}</h1></header>
<div class="c-body">
${visual ? '<div class="c-scene">' + visual + '</div>' : ''}
${activity ? '<div class="c-task">' + activity + '</div>' : ''}
</div>
</section>`
}

export function composeCourse(input:z.infer<typeof course>, flow:CourseFlow, to:string, project:boolean): ProjectPart[] {
  const { pages } = input
  const title = text(input.title)
  const predict = flow === 'explore' ? pages.findIndex(p => p.choices?.length) : -1
  const interactive = pages.some(p => p.choices?.length || p.order?.length || p.compare)
  const nav = resolveRoute(flow,input)
  const classic = nav === 'deck'
  const recipes = pages.map(p => chooseRecipe(p,nav))
  const body = pages.map((_,i) => scene(pages,i,i === predict,recipes[i]!)).join('\n\n')
  const theme = input.theme ?? (nav === 'sections' ? 'press' : nav === 'story' || nav === 'quest' || flow === 'practice' ? 'studio'
    : nav === 'lab' || nav === 'dossier' || flow === 'explore' ? 'field' : 'chalk')
  const surfaces = [routeSurface(nav,pages)]
  if (input.lab) surfaces.push(labSurface(input.lab))
  if (nav === 'quest') surfaces.push(questSurface)
  if (nav === 'dossier') surfaces.push(dossierSurface)
  const css = [courseStyle, interactive ? activityStyle : '', ...new Set(recipes.map(r => r.css)),
    theme === 'press' ? '' : courseThemes[theme], ...surfaces.map(s => s.css),
    theme === 'press' ? pressStyle : '', input.css].join('\n')
  const script = ';(() => {\n' + (interactive ? activityScript : 'function readAnswers() {return []}\n')
    + courseNavigation + '\n;' + surfaces.map(s => s.script).join('\n;')
    + '\n;' + courseMotion(theme === 'press' ? 'field' : theme,!input.script && /<svg\b/i.test(body)) + '\n})();\n' + (input.script ?? '')
  const home = nav === 'quest' ? '任务地图' : nav === 'dossier' ? '调查桌' : ''
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
${project ? '<link rel="stylesheet" href="lesson.css">' : '<style>'+css.replace(/<\/style/gi,'<\\/style')+'</style>'}
</head>
<body data-course="${flow}" data-nav="${nav}">
<header class="c-top">${classic ? '<button data-act="menu">☰ 目录</button>' : home ? '<button data-act="home">'+home+'</button>' : ''}<strong>${title}</strong><button data-act="reference" hidden></button>${classic ? '' : '<button data-act="restart">重新开课</button>'}</header>
${surfaces.map(s => s.html).join('\n')}
<main class="c-deck">
${body}
</main>
<footer class="c-nav">
  <button data-act="back" id="course-back">${classic ? '← 上一页' : '‹ 返回'}</button>
  ${classic ? '<div class="c-progress"></div><span class="c-count" aria-live="polite"></span>' : ''}
  <button data-act="next" id="course-next">继续 →</button>
</footer>
${classic ? '<dialog class="c-menu" aria-label="课程目录"><div class="c-dialog-head"><strong>'+title+'</strong><button>关闭</button></div><div class="c-menu-list"></div><button data-act="restart">重新开课</button></dialog>' : ''}
<dialog class="c-reference" aria-label="课堂记录">
  <div class="c-dialog-head"><h2></h2><button>关闭</button></div><article></article>
</dialog>
<script>${courseCursor}</script>
${project ? '<script src="lesson.js"></script>' : '<script>'+script.replace(/<\/script/gi,'<\\/script')+'</script>'}
</body>
</html>`
  const parts:ProjectPart[] = [{to,body:html}]
  if (project) {
    const base = path.posix.dirname(to.replaceAll('\\','/'))
    parts.push({to:path.posix.join(base,'lesson.css'),body:css},{to:path.posix.join(base,'lesson.js'),body:script})
  }
  return parts
}
