import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'
import { lessonConditions } from '../../src/core/course/lessonConditions'

const pages = ['exit', 'question', 'intro', 'bench']
const source = `<!doctype html>
<script>(function(){
  const state = { prediction: false, first: false, second: false, solved: false }
  function prompt(id, message, action) { window.missing = id; return false }
  function show(name) { window.page = name; return true }
  function move(name) {
    if (['question','bench','exit'].includes(name) && !state.prediction)
      return prompt('intro', '请预测', '去猜')
    if (['exit','question'].includes(name) && !(state.first && state.second)) {
      const why = !state.first && !state.second ? '比较两个位置' : '补上遗漏的一端'
      return prompt('bench', why, '去比较')
    }
    if (name === 'exit' && !state.solved) return prompt('question', '还没答对', '去挑战')
    return window.lesson.show(name)
  }
  window.lesson = { go: move, show, shared: state }
})()</script>`.replaceAll('\n', '\r\n')

function play(html: string) {
  const window = {} as { page: string; missing: string; lesson: { shared: Record<string, boolean>; go(id: string): boolean } }
  runInNewContext(html.split('<script>')[1].split('</script>')[0], { window })
  return window
}

it('releases only a chosen intermediate step while retaining original refusal, recovery and final checks', () => {
  const [predict, compare] = lessonConditions(source, pages)
  expect(compare.label).toBe('比较两个位置')
  expect(compare.detail).toContain('去比较')
  expect(compare.required).toBe('exit')
  expect(predict.targets).toEqual(['question', 'bench', 'exit'])
  for (const invalid of [[], ['question'], ['exit', 'intro']]) expect(compare.change(invalid)).toBe(source)
  const changed = compare.change(['exit'])
  const view = play(changed), { go, shared } = view.lesson
  expect(go('question')).toBe(false)
  expect(view.missing).toBe('intro')
  shared.prediction = true
  expect(go('question')).toBe(true)
  expect(shared).toEqual({ prediction: true, first: false, second: false, solved: false })
  expect(go('exit')).toBe(false)
  expect(view.page).toBe('question')
  expect(view.missing).toBe('bench')
  shared.first = shared.second = true
  expect(go('exit')).toBe(false)
  expect(view.missing).toBe('question')
  shared.solved = true
  expect(go('exit')).toBe(true)
  const reopened = lessonConditions(changed, [...pages].reverse())[1]
  expect(reopened.targets).toEqual(['exit'])
  const restored = play(reopened.change(reopened.choices))
  restored.lesson.shared.prediction = true
  expect(restored.lesson.go('question')).toBe(false)
  expect(restored.missing).toBe('bench')
})

it('recognises a disjunction and nested checks while leaving the actual evidence requirement intact', () => {
  const html = `<script>
  const init = () => ({ clues: [], matches: [] })
  const shared = init()
  function refuse(message, destination, action) { window.missing = destination; return false }
  function show(p) { return true }
  function go(id) {
    if ((id === 'bench' || id === 'exit') && !shared.clues.length) return refuse('先提问', 'intro', 'Ask')
    if (id === 'exit') {
      if (!shared.matches.length) return refuse('证据不足', 'bench', 'Compare')
    }
    return show(id)
  }
  window.lesson = {show, go, shared}
  </script>`
  const [rule] = lessonConditions(html, pages)
  expect(rule.label).toBe('先提问')
  expect(rule.required).toBe('exit')
  const changed = rule.change(['exit'])
  const view = play(changed)
  expect(view.lesson.go('bench')).toBe(true)
  expect(view.lesson.go('exit')).toBe(false)
  expect(view.missing).toBe('intro')
  expect(lessonConditions(changed, pages)[0].choices).toEqual(['bench', 'exit'])
})

it.each(['shared.result.summary', 'summary()'])('keeps the lab necessary when report reads %s', read => {
  const html = `<script>
  const shared = { result: null, done: false }
  function block(destination, reason, action) { window.missing = destination; return false }
  function summary() { return shared.result.summary }
  function show(id) { if (id === 'report') window.page = ${read}; return true }
  function go(id) {
    if (['report','final'].includes(id) && !shared.result) return block('lab', '实验数据尚未生成', '去实验')
    if (id === 'final' && !shared.done) return block('report', '请先读报告', '看报告')
    return show(id)
  }
  window.lesson = {show, go, shared}
  </script>`
  const [rule] = lessonConditions(html, ['lab', 'report', 'final'])
  expect(rule.readonlyReason).toContain('数据')
  expect(rule.label).toBe('实验数据尚未生成')
  const view = play(rule.change(['final']))
  expect(view.lesson.go('report')).toBe(false)
  expect(view.missing).toBe('lab')
  Object.assign(view.lesson.shared, { result: { summary: '来自实验的结论' } })
  expect(view.lesson.go('report')).toBe(true)
  expect(view.page).toBe('来自实验的结论')
})

it('leaves unexported code, opaque guards and incomplete page mappings in the original program', () => {
  expect(lessonConditions(source.replace('window.lesson =', 'window.other ='), pages)).toEqual([])
  expect(lessonConditions(source.replaceAll('return false', 'return unknown()'), pages)).toEqual([])
  expect(lessonConditions(source.replace('name === \'exit\'', 'isTerminal(name)'), pages)).toEqual([])
  expect(lessonConditions(source.replace('const why', 'state.first=true; const why'), pages)).toHaveLength(1)
  expect(lessonConditions(source, pages.slice(1))).toEqual([])
})
