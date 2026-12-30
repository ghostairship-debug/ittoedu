import path from 'node:path'
import { z } from 'zod'
import type { ModelJsonObject, ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import { htmlDocumentKind } from '../../../shared/html/documentKind'
import { escapeHtmlText as text } from '../../../shared/html/htmlSourceEscaping'
import type { ProjectPart } from './productionProject'
import { activityMarkup, activityScript, activityStyle } from './courseActivity'
import { courseCursor, courseNavigation } from './courseNavigation'
import { courseStyle } from './courseStyle'
import { composeStage, legibility } from './courseComposition'
import { courseMotion } from './courseMotion'
import { courseThemes } from './courseThemes'
import { choosePreset, chooseRecipe, resolveRoute, routes, type CourseFlow, type Recipe } from './courseRecipes'
import { pathButtons, pressStyle, routeSurface } from './courseRoutes'
import { labSchema, labSurface } from './courseLab'
import { canRecord, observationPages, recorderSurface } from './courseRecorder'
import { questSurface } from './courseQuest'
import { dossierSurface } from './courseDossier'

const guide: Record<CourseFlow,string> = {
  explore:'先记录首题初猜，末尾讲评。', reading:'可随时返回首页原文。', practice:'可回看最近的分步例题。',
  course:'', sections:'板块首项写 chapter 名，自动生成选讲入口，跨板块续讲和保留作答。', linear:'依次推进，无跳页。',
  story:'每项一幕，main 台词，aside 情景，paths 的键为选项、值为目标幕标题，空对象收束。内置回退和重演。',
  lab:'', dossier:'各项为可收藏、对照的线索，末项作判定。',
  quest:'每项为可选的地图任务，答对点亮，改错撤星。',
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
  grade:z.number().int().min(1).max(12).describe('原题年级，初一为7。').optional().catch(undefined),
  theme:z.enum(['field','chalk','studio','press','pop','paper']).optional(), nav:z.enum(routes).optional(),
  setting:z.enum(['coast','mountain','library']).optional().catch(undefined),
  group:z.object({total:z.number().int().min(2).max(40),size:z.number().int().min(2).max(10),unit:z.string().optional()})
    .describe('等量分组实物操作，总数和每组数。').optional().catch(undefined),
  lab:labSchema.describe('测量序列自动绘图，拖动读数、逐点播放，任意两点记 A/B 算差值，跨任务保留。').optional(),
  css:z.string().optional(), script:z.string().optional(),
})

export type CourseInput = z.infer<typeof course>

// One content contract for every teaching intent. A custom manuscript goes
// back through the normal HTML / split-project path without a second turn.
export function courseSubmission(flow: CourseFlow, to: string, project = false) {
  const measurement = flow === 'lab'
  const pages = project ? course.shape.pages.describe('整套自制工程可放在唯一场景的 main，每件以独立一行 <<<file 相对路径>>> 开头，入口 '+to) : course.shape.pages
  const specialized = flow === 'dossier' || flow === 'quest' || flow === 'story'
  const ordinary = course.extend({pages,lab:labSchema.omit({scene:true,forecast:true,axisUnit:true,valueUnit:true}).optional()})
  const originalTheme = z.enum(['field','chalk','studio','press']).optional()
  const form = measurement ? z.object({
    title:course.shape.title, grade:course.shape.grade, lab:labSchema,
    custom:course.omit({title:true,lab:true,grade:true,group:true,setting:true}).extend({pages:pages.optional(),theme:originalTheme}).optional().describe('可选改编。提供 pages 会取代内置教学活动，样式和脚本可单独改。'),
  }) : specialized ? ordinary.omit({grade:true,setting:true,group:true}).extend({theme:originalTheme}) : ordinary
  const { $schema, ...schema } = z.toJSONSchema(form,{io:'input'})
  return {
    tool:{
      name:measurement?'recordExperiment':'composeCourse', inputSchema:schema as ModelJsonObject,
      description:measurement ? '双组数据自动生成动态实物、曲线读数、区间变化、随选段判答与改答、等长挑战和回放。'
        : guide[flow] + '按场景填教学稿。'
        + 'main、aside 填图文，可自定 HTML。steps 逐步揭示，compare 对照 main，choices 单选可改答，不评分省 correct，order 给正确顺序。',
    } satisfies ModelToolDefinition,
    body(args:string) {
      const raw = JSON.parse(args)
      const data = measurement && raw?.custom ? {...raw,...raw.custom} : raw
      if (typeof data?.source === 'string' && data.source.trim()) return data.source as string
      // Earlier measurement drafts used one field for either axis.
      if (measurement && typeof data?.lab?.unit === 'string') {
        const unit=data.lab.unit.trim()
        if (/^(秒|分|分钟|小时|时|天|h|min|s)$/.test(unit) && /时间|时刻|时长|天数|用时/.test(data.lab.axis)) data.lab.axisUnit ??= unit
        else data.lab.valueUnit ??= unit
      }
      const generated = !data?.pages?.length && !!data?.lab
      const guided = generated && supportsBench(resolveRoute(flow,{pages:[],nav:data.nav,lab:data.lab})) && canRecord(labSchema.parse(data.lab))
      const input = course.parse(generated ? {...data,pages:guided ? observationPages() : [
        {title:'观察记录',main:'沿图线移动读数尺，找出每个实测点的读数。'},
        {title:'比较变化',main:'标记两个不同的位置，比较两次读数。'},
      ]} : data)
      const nav = resolveRoute(flow,input)
      const {pages} = input
      const only = pages.length === 1 && pages[0]
      if (only && only.main && !only.aside && !only.compare && !only.steps?.length &&
          !only.choices?.length && !only.order?.length && !only.paths && !input.script && !input.css && (!input.lab || measurement)) {
        if (project && /^<<<file[ \t]/m.test(only.main)) return only.main
        if (htmlDocumentKind(only.main) === 'document') return project ? '<<<file '+to+'>>>\n'+only.main : only.main
      }
      const steps = pages.flatMap((p,i) => p.steps?.length ? [i+1] : [])
      const predict = flow === 'explore' ? pages.findIndex(p => p.choices?.length) : -1
      const note = [
        !guided && input.lab?.forecast && supportsBench(nav) && canRecord(input.lab) && input.lab.values.length>2 && '自编课页配双轨记录仪，末次读数已隐藏，用“提交预测并揭晓”核对',
        guided && ('双轨记录仪，'+(input.lab?.forecast?'先预测末点再揭晓，':'')+'拖读、A/B 算式、随区间改答与回放共用原数据'),
        '装配了 '+pages.length+' 个场景，'+(nav === 'deck' ? '目录可重新开课' : nav+'，可重开'),
        predict >= 0 && '第 '+(predict+1)+' 页记初猜，末页可回顾',
        steps.length && '第 '+steps.join('、')+' 页用“展开下一步”',
        project && '教学内容在入口，各页分段',
      ].filter(Boolean).join('。')
      return {parts:composeCourse(input,flow,to,project,guided),note}
    },
  }
}

function supportsBench(nav: ReturnType<typeof resolveRoute>) {
  return nav === 'linear' || nav === 'sections' || nav === 'deck' || nav === 'lab'
}

function scene(pages:z.infer<typeof pageSchema>[], i:number, predict:boolean, recipe:Recipe) {
  const page = pages[i]!
  const {scene,task} = activityMarkup(page,predict,recipe.id === 'parallel')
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

export function composeCourse(input:z.infer<typeof course>, flow:CourseFlow, to:string, project:boolean, guided=false): ProjectPart[] {
  const { pages } = input
  const title = text(input.title)
  const predict = flow === 'explore' ? pages.findIndex(p => p.choices?.length) : -1
  const tasks = pages.some(p => p.choices?.length || p.order?.length)
  const interactive = tasks || pages.some(p => p.compare)
  const nav = resolveRoute(flow,input)
  const classic = nav === 'deck'
  const recipes = pages.map(p => chooseRecipe(p,nav))
  const body = pages.map((_,i) => scene(pages,i,i === predict,recipes[i]!)).join('\n\n')
  const bench = supportsBench(nav) && input.lab
  const instrument = !!bench && canRecord(bench)
  const preset = choosePreset(flow,{...input,instrument})
  const design = composeStage(input,flow,nav,guided)
  const original = input.theme === 'pop' || input.theme === 'paper' ? undefined : input.theme
  const theme = original ?? preset.theme
  const surfaces = [routeSurface(nav,pages)]
  if (input.css && !input.lab && supportsBench(nav)) surfaces.push(legibility)
  if (input.lab) surfaces.push(instrument ? recorderSurface(input.lab,guided,original,design?.surface) : labSurface(input.lab))
  else if (design) surfaces.push(design.surface)
  if (nav === 'quest') surfaces.push(questSurface)
  if (nav === 'dossier') surfaces.push(dossierSurface)
  const css = [courseStyle, interactive ? activityStyle : '', ...new Set(recipes.map(r => r.css)),
    (design && !original) || instrument || theme === 'press' ? '' : courseThemes[theme], ...surfaces.map(s => s.css),
    (!design || original) && !instrument && theme === 'press' ? pressStyle : '', preset.css, input.css].join('\n')
  const activities = interactive ? activityScript(tasks,
    pages.some((p,i)=>p.compare && recipes[i]!.id !== 'parallel'),
    recipes.some(r=>r.id === 'parallel')) : 'function readAnswers() {return []}\n'
  const script = ';(() => {\n' + activities
    + courseNavigation + '\n;' + surfaces.map(s => s.script).join('\n;')
    + '\n;' + (instrument || design ? '' : courseMotion(theme === 'press' ? 'field' : theme,!input.script && /<svg\b/i.test(body))) + '\n})();\n' + (input.script ?? '')
  const home = nav === 'quest' ? '任务地图' : nav === 'dossier' ? '调查桌' : ''
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
${project ? '<link rel="stylesheet" href="lesson.css">' : '<style>'+css.replace(/<\/style/gi,'<\\/style')+'</style>'}
</head>
<body data-course="${flow}" data-nav="${nav}" data-preset="${preset.id}"${design ? ' data-look="'+design.look+'" data-stageview="'+design.stage+'"' : ''}${bench ? ' data-bench' : ''}>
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
