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

// Select the teaching behaviour once, independently of the visual treatment.
const flows = {
  explore: { theme: 'field', guide: '首道选择记录初猜，后续可回看，收束时才讲评。' },
  reading: { theme: 'chalk', guide: '首页呈现原文，以后可随时回读再返回。' },
  practice: { theme: 'studio', guide: '做题可回看前面的分步例题再返回。' },
  course: { theme: 'chalk', guide: '' },
}
export type CourseFlow = keyof typeof flows

const pageSchema = z.object({
  title: z.string(), main: z.string().optional(), aside: z.string().optional(),
  steps: z.array(z.string()).optional(), compare: z.string().optional(),
  order: z.array(z.string()).optional(),
  choices: z.array(z.object({html:z.string(), correct:z.boolean().optional(), feedback:z.string().optional()})).optional(),
})
const course = z.object({
  title: z.string(), pages: z.array(pageSchema).min(1),
  theme: z.enum(['field','chalk','studio']).optional(), script: z.string().optional(),
})
const { $schema, ...schema } = z.toJSONSchema(course)

export function courseSubmission(flow: CourseFlow, to: string, project = false) {
  const { theme, guide } = flows[flow]
  return {
    tool: {
      name: 'composeCourse', inputSchema: schema as ModelJsonObject,
      description: '一次交整课，自动分页导航、讲评与重来。' + guide
        + 'main、aside 放任意 HTML 图文与任务。按需给 steps 用“展开下一步”逐条揭示，compare 对照 main，choices 单选（不判分可省 correct），order 交正确顺序。可自写 script。默认 ' + theme + '，可换画风。',
    } satisfies ModelToolDefinition,
    body(args: string) {
      const input = course.parse(JSON.parse(args))
      const { pages } = input
      const steps = pages.flatMap((p,i) => p.steps?.length ? [i+1] : [])
      const predict = flow === 'explore' ? pages.findIndex(p => p.choices?.length) : -1
      const note = [
        '装配了 ' + pages.length + ' 页，目录可重新开课',
        predict >= 0 && '第 ' + (predict+1) + ' 页记初猜，末页可回顾',
        steps.length && '第 ' + steps.join('、') + ' 页用“展开下一步”',
        project && '教学内容在入口，各页分段',
      ].filter(Boolean).join('。')
      return { parts:composeCourse(input,flow,to,project), note }
    },
  }
}

function scene(page: z.infer<typeof pageSchema>, i: number, predict: boolean) {
  const { scene, task } = activityMarkup(page,predict)
  const steps = page.steps?.map(s => '<div class="c-step" hidden>' + s + '</div>').join('\n') ?? ''
  const reveals = steps ? '<div class="c-steps">' + steps + '</div>' : ''
  // Keep the evidence next to the scene when students also have a task.
  const visual = scene + (task && scene ? reveals : '')
  const activity = (page.aside ?? '') + (task && scene ? '' : reveals) + task
  return `<section class="slide${i === 0 ? ' active' : ''}" id="lesson-${i+1}">
<header class="c-heading"><small class="c-kicker">${String(i+1).padStart(2,'0')}</small><h1>${text(page.title)}</h1></header>
<div class="c-body">
${visual ? '<div class="c-scene">' + visual + '</div>' : ''}
${activity ? '<div class="c-task">' + activity + '</div>' : ''}
</div>
</section>`
}

export function composeCourse(input: z.infer<typeof course>, flow: CourseFlow, to: string, project: boolean): ProjectPart[] {
  const title = text(input.title)
  const pages = input.pages
  const predict = flow === 'explore' ? pages.findIndex(p => p.choices?.length) : -1
  const interactive = pages.some(p => p.choices?.length || p.order?.length || p.compare)
  const body = pages.map((p,i) => scene(p,i,i === predict)).join('\n\n')
  const theme = input.theme ?? flows[flow].theme
  const css = courseStyle + (interactive ? activityStyle : '') + courseThemes[theme]
  const script = ';(() => {\n' + (interactive ? activityScript : 'function readAnswers() {return []}\n')
    + courseNavigation + '\n;' + courseMotion(theme,!input.script && /<svg\b/i.test(body)) + '\n})();\n' + (input.script ?? '')
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
${project ? '<link rel="stylesheet" href="lesson.css">' : '<style>'+css+'</style>'}
</head>
<body data-course="${flow}">
<header class="c-top"><button data-act="menu">☰ 目录</button><strong>${title}</strong><button data-act="reference" hidden></button></header>
<main class="c-deck">
${body}
</main>
<footer class="c-nav">
  <button data-act="back" id="course-back">← 上一页</button>
  <div class="c-progress"></div><span class="c-count" aria-live="polite"></span>
  <button data-act="next" id="course-next">下一页 →</button>
</footer>
<dialog class="c-menu" aria-label="课程目录">
  <div class="c-dialog-head"><strong>${title}</strong><button>关闭</button></div>
  <div class="c-menu-list"></div><button data-act="restart">重新开课</button>
</dialog>
<dialog class="c-reference" aria-label="课堂记录">
  <div class="c-dialog-head"><h2></h2><button>关闭</button></div><article></article>
</dialog>
<script>${courseCursor}</script>
${project ? '<script src="lesson.js"></script>' : '<script>'+script.replace(/<\/script/gi,'<\\/script')+'</script>'}
</body>
</html>`
  const parts: ProjectPart[] = [{to,body:html}]
  if (project) {
    const base = path.posix.dirname(to.replaceAll('\\','/'))
    parts.push({to:path.posix.join(base,'lesson.css'),body:css},{to:path.posix.join(base,'lesson.js'),body:script})
  }
  return parts
}
