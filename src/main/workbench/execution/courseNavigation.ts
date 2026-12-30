// Keep the page cursor with its actual DOM in the entry. The existing GLX
// shared-page bridge can then address a page even in a split-source project.
export const courseCursor = `
const courseSlides = document.querySelectorAll('section.slide')
let courseAt = 0
function courseGo(n) {
  if (n < 0 || n >= courseSlides.length) return
  courseAt = n
  courseSlides.forEach((slide,i) => slide.classList.toggle('active',i === courseAt))
  window.onLessonPage?.(courseAt)
}
document.getElementById('course-next').onclick = () => {
  if (window.advanceLesson?.()) return
  courseGo(courseAt + 1)
}
document.getElementById('course-back').onclick = () => {
  if (window.previousLesson?.()) return
  courseGo(courseAt - 1)
}
`

export const courseNavigation = `
const pages = Array.from(courseSlides)
const flow = document.body.dataset.course
const mode = document.body.dataset.nav
const classic = mode === 'deck'
const narrative = mode === 'story' || !!document.querySelector('.c-paths')
const trail = []
let last = 0
function plot(slide) {return slide.querySelector('.c-paths')}
const action = name => document.querySelector('[data-act="'+name+'"]')
const back = action('back'), next = action('next'), ref = action('reference')
const menu = document.querySelector('.c-menu'), panel = document.querySelector('.c-reference')
const title = slide => slide.querySelector('.c-heading h1').textContent
const predict = pages.find(page => page.querySelector('[data-predict]'))
const steps = slide => Array.from(slide.querySelectorAll('.c-step'))
const step = slide => steps(slide).find(el => el.hidden)
const links = []
let resume
if (classic) for (const [index, slide] of pages.entries()) {
  const name = (index+1) + ' · ' + title(slide)
  for (const container of ['.c-progress','.c-menu-list']) {
    const b = document.createElement('button')
    b.dataset.to = index
    b.setAttribute('aria-label',name)
    b.title = name
    if (container === '.c-menu-list') b.textContent = name
    b.onclick = () => { menu.close(); courseGo(index) }
    document.querySelector(container).append(b)
    links.push(b)
  }
}
function example() {
  return pages.slice(0,courseAt).findLastIndex(page => steps(page).length > 0)
}
// A reading can start with a question or cover. Prefer a marked passage,
// otherwise offer the fullest uninterrupted reading, excluding activities.
const passage = flow === 'reading' ? pages.reduce((best, page, index) => {
  const scene = page.querySelector('.c-scene')
  if (!scene || page.querySelector('.c-activity,.c-steps,.c-tools')) return best
  const quoted = !!scene.querySelector('blockquote')
  const length = scene.textContent.trim().length
  if (!length || (!quoted && best.quoted) || (quoted === best.quoted && length <= best.length)) return best
  return {index, quoted, length}
}, {index:0, quoted:false, length:0}).index : -1
function reference() {
  if (resume != null) return '返回课堂'
  if (flow === 'reading' && courseAt > passage) return '回看原文'
  if (flow === 'practice' && example() >= 0) return '回看例题'
  if (flow === 'explore' && predict && courseAt > pages.indexOf(predict)) return '最初的猜想'
  return ''
}
function paint() {
  const slide = pages[courseAt]
  const pending = step(slide)
  ref.textContent = reference()
  ref.hidden = !ref.textContent
  const options = plot(slide)
  if (options) options.hidden = !!pending
  back.disabled = narrative ? !trail.length : !courseAt
  next.hidden = !!options?.querySelector('button') && !pending && resume == null
  next.textContent = pending ? '展开下一步' : resume != null ? '返回课堂' :
    options || courseAt === pages.length-1 ? (narrative ? '回看旅程' : '本课回顾') :
    mode === 'story' ? '继续  ›' : mode === 'lab' ? '下一个任务 →' : classic ? '下一页 →' : '继续 →'
  if (classic) document.querySelector('.c-count').textContent = (courseAt + 1) + ' / ' + pages.length
  for (const link of links) {
    if (Number(link.dataset.to) === courseAt) {
      link.setAttribute('aria-current','step')
      link.dataset.seen = ''
    } else link.removeAttribute('aria-current')
  }
}
function showRecord(onlyGuess) {
  panel.querySelector('h2').textContent = onlyGuess ? '最初的猜想' : narrative ? '走过的路' : '本课回顾'
  const body = panel.querySelector('article')
  body.replaceChildren()
  const route = narrative ? [...trail,courseAt].map(i => pages[i]) : pages
  for (const page of onlyGuess ? [predict] : route) {
    const answers = readAnswers(page, onlyGuess)
    if (!answers.length && !onlyGuess && !narrative) continue
    const row = document.createElement('div')
    const label = document.createElement('strong')
    label.textContent = (page === predict ? '初次选择 · ' : '') + title(page)
    row.append(label)
    if (!answers.length && onlyGuess) row.append('还没有记录猜想。')
    for (const answer of answers) {
      const text = document.createElement('p')
      text.textContent = answer.label
      row.append(text)
      if (answer.correct == null || onlyGuess && courseAt !== pages.length-1) continue
      const why = document.createElement('p')
      why.textContent = (answer.correct ? '✓ ' : '再想一想 · ') + answer.feedback
      why.style.color = answer.correct ? 'var(--right)' : 'var(--wrong)'
      row.append(why)
    }
    const revisit = document.createElement('button')
    revisit.textContent = classic ? '回到第 ' + (pages.indexOf(page)+1) + ' 页' : '回到这里'
    revisit.onclick = () => { panel.close(); courseGo(pages.indexOf(page)) }
    row.append(revisit)
    body.append(row)
  }
  if (!body.childElementCount) {
    for (const [index,page] of pages.entries()) {
      const revisit = document.createElement('button')
      revisit.textContent = classic ? index+1 + ' · ' + title(page) : title(page)
      revisit.onclick = () => { panel.close(); courseGo(index) }
      body.append(revisit)
    }
  }
  panel.showModal()
}
function returnFromReference() {
  const {from, top} = resume
  resume = undefined
  courseGo(from)
  window.scrollTo(0, top)
  pages[from].querySelector('.c-feedback:not([hidden])')?.scrollIntoView({block:'nearest'})
}
ref.onclick = () => {
  if (resume != null) return returnFromReference()
  if (flow === 'explore') return showRecord(true)
  const target = flow === 'reading' ? passage : example()
  if (target < 0) return
  resume = { from:courseAt, target, top:window.scrollY }
  courseGo(target)
}
if (classic) action('menu').onclick = () => menu.showModal()
for (const b of document.querySelectorAll('.c-paths button[data-to]')) {
  b.onclick = () => courseGo(+b.dataset.to)
}
window.previousLesson = () => {
  if (window.courseBackRoute?.()) return true
  if (!narrative) return false
  if (trail.length) {
    last = trail.pop()
    courseGo(last)
  }
  return true
}
action('restart').onclick = () => {
  if (window.reader?.restart) window.reader.restart()
  else location.reload()
}
for (const dialog of [menu,panel]) if (dialog) dialog.querySelector('button').onclick = () => dialog.close()
window.advanceLesson = () => {
  const item = step(pages[courseAt])
  if (item) {
    item.hidden = false
    paint()
    item.dispatchEvent(new CustomEvent('course-step',{bubbles:true}))
    item.scrollIntoView({block:'nearest'})
  } else if (resume != null) returnFromReference()
  else if (plot(pages[courseAt])) {
    const choice = plot(pages[courseAt]).querySelector('button')
    if (choice) choice.focus()
    else showRecord(false)
  } else if (window.courseNextRoute?.()) return true
  else if (courseAt === pages.length-1) showRecord(false)
  else return false
  return true
}
window.onLessonPage = index => {
  if (narrative && last !== index) { trail.push(last); last = index }
  if (resume && resume.target !== index) resume = undefined
  paint()
  window.scrollTo(0,0)
  pages[index].dispatchEvent(new CustomEvent('course-enter',{bubbles:true}))
}
document.addEventListener('course-clear', () => { ref.textContent = reference() })
document.addEventListener('course-wrong', () => {
  if (flow !== 'practice' || ref.hidden) return
  ref.textContent = '看例题再试'
})
document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey ||
      event.target.isContentEditable || event.target.closest('input,textarea,select,[role=slider],dialog,[contenteditable]') ||
      menu?.open || panel.open) return
  if (event.target.closest('button') && !['PageDown','PageUp'].includes(event.key)) return
  if (['ArrowRight','PageDown','ArrowLeft','PageUp'].includes(event.key)) {
    event.preventDefault()
    ;(event.key === 'ArrowRight' || event.key === 'PageDown' ? next : back).click()
  }
})
paint()
`
