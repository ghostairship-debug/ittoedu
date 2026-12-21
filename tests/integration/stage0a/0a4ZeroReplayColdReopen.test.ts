// @vitest-environment node
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parse } from 'acorn'
import { JSDOM, VirtualConsole } from 'jsdom'
import { afterEach, expect, it } from 'vitest'
import {
  locateTemplateStringSource, writeTemplateStringSource, type TemplateStringHit,
} from '../../../src/shared/html/v2/templateStringSourceMap'

function resolveSamplePath(sample: 1 | 2) {
  const [local, submitted] = sample === 1
    ? ['01-放映-空椅子坐满了吗.html', 'internal/submitted/01 放映｜空椅子坐满了吗.html']
    : ['开场放映.html', 'independent/live/submitted/开场放映.html']
  const preferred = resolve('.stage0a-samples', local)
  return existsSync(preferred) ? preferred : resolve('output/ai-native-ultra/long-first-current', submitted)
}

const directories: string[] = []
function freshFile(name: string, from?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'stage0a4-' + name + '-'))
  directories.push(dir)
  const file = join(dir, 'index.html')
  if (from) copyFileSync(from, file)
  return file
}
afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function checkSource(html: string) {
  expect(html).not.toMatch(/domTextOverrides|cw-html-authoring-records|cw-html-authoring-consumer|data-cw-author-key|cw-html-frame-bootstrap|data-gl-/i)
  const { window } = new JSDOM(html)
  try {
    const scripts = window.document.querySelectorAll('script:not([src])')
    expect(scripts).toHaveLength(1)
    for (const script of scripts) parse(script.textContent!, { ecmaVersion: 'latest' })
  } finally {
    window.close()
  }
}

function coldOpen<T>(file: string, inspect: (document: Document) => T): T {
  const errors: unknown[] = []
  const virtualConsole = new VirtualConsole()
  virtualConsole.on('jsdomError', error => errors.push(error))
  virtualConsole.on('error', error => errors.push(error))
  const html = readFileSync(file, 'utf8')
  const { window } = new JSDOM(html, {
    url: pathToFileURL(file).href, runScripts: 'dangerously', virtualConsole,
    beforeParse(win) { win.alert = message => errors.push(message) },
  })
  try {
    expect(errors).toEqual([])
    const result = inspect(window.document)
    expect(errors).toEqual([])
    return result
  } finally {
    window.close()
  }
}

function next(document: Document, count: number) {
  const button = document.querySelector<HTMLButtonElement>('#next')!
  for (let i = 0; i < count; i++) button.click()
}

function readFilm(file: string) {
  return coldOpen(file, doc => {
    expect(doc.querySelectorAll('#film > section')).toHaveLength(22)
    expect(doc.querySelector('#num')!.textContent).toBe('01')
    const first = doc.querySelector('#film > section:not([hidden])')!
    const title = first.querySelector('h1')!.firstChild!.textContent!
    const question = first.querySelector('h1 > span.a')!.textContent!
    const subtitle = first.querySelector('.heroText > p')!.textContent!
    next(doc, 17)
    const choice = doc.querySelector('.threshold > div:first-child > b')!.textContent!
    next(doc, 4)
    expect(doc.querySelector('#num')!.textContent).toBe('22')
    expect(doc.querySelector('#part')!.textContent).toBe('散场')
    expect(doc.querySelector<HTMLButtonElement>('#next')!.disabled).toBe(true)
    const last = doc.querySelector('#film > section[data-page="22"]:not([hidden])')!
    return {
      title, question, subtitle, choice,
      time: last.querySelector('.end .slip b')!.textContent!,
      ending: last.querySelector('.end h2 span.a')!.textContent!,
      club: last.querySelector('.end .slip p')!.textContent!,
      thanks: last.querySelector('.end > div.tag')!.textContent!,
    }
  })
}

// Each operation starts from disk. The expected byte delta comes solely from
// the requested plain-text change, independently of the mapper's offsets.
function edit(file: string, hit: TemplateStringHit, value: string, line: number,
  kind: 'template-quasi' | 'string-argument' | 'html-text' = 'template-quasi') {
  const before = readFileSync(file, 'utf8')
  const result = writeTemplateStringSource(before, hit, value)
  if (result.status === 'rejected') throw new Error(hit.rawText + ' / ' + result.reason)
  expect(result.kind).toBe(kind)
  const { start, end, source } = result
  expect(before.slice(0, start).split('\n')).toHaveLength(line)
  expect(before.slice(start, end)).toBe(hit.rawText)
  expect(source).toBe(before.slice(0, start) + value + before.slice(end))
  writeFileSync(file, source)
  checkSource(readFileSync(file, 'utf8'))
  const actual = statSync(file).size - Buffer.byteLength(before)
  expect(actual).toBe(Buffer.byteLength(value) - Buffer.byteLength(hit.rawText))
  return actual
}

function rejected(source: string, hit: TemplateStringHit, reason: string) {
  const result = writeTemplateStringSource(source, hit, '不应写入')
  expect(result).toMatchObject({ status: 'rejected', level: 'L3', reason })
  expect(result.source).toBe(source)
}

const lastPage = { pageIndex: 21, routeLabel: '散场' }
const timeHit = (rawText: string) => ({
  ...lastPage, rawText, tag: 'b', ancestors: [{ className: 'end' }, { className: 'slip' }],
})

it('edits lines 63 and 84 of the original 22-page film and reopens A → B → C → D without replay', () => {
  let file = freshFile('A', resolveSamplePath(1))
  let rendered = readFilm(file)
  expect(rendered).toEqual({
    title: '空椅子', question: '坐满了吗？', subtitle: '两条开场提醒，你会发哪一条？',
    time: '1月17日晚七点　·　梧桐小厅', ending: '先问谁订了座。', club: '里弄影社　/　下次看片会',
    thanks: '谢谢今晚一起排座的你', choice: '选 B',
  })
  const original = readFileSync(file, 'utf8')
  expect(original.split('\n')[79]).toContain('${f.choice}')
  rejected(original, { pageIndex: 17, tag: 'b', rawText: rendered.choice }, 'dynamic-expression')
  const changed = {
    title: '这排座位', question: '今晚坐满了吗？', subtitle: '散场之后，你想再约谁来看电影？',
    ending: '先听听观众怎么说。', club: '梧桐影友会　/　春季放映', thanks: '多谢你陪我们数完最后一排座位',
  }
  const size = statSync(file).size
  const deltas = [
    edit(file, { tag: 'h1', pageIndex: 0, rawText: rendered.title }, changed.title, 63),
    edit(file, { tag: 'span', className: 'a', routeLabel: '特别放映', rawText: rendered.question }, changed.question, 63),
    edit(file, { tag: 'p', pageIndex: 0, rawText: rendered.subtitle }, changed.subtitle, 63),
    edit(file, { ...lastPage, tag: 'span', className: 'a', rawText: rendered.ending }, changed.ending, 84),
    edit(file, { ...lastPage, tag: 'p', rawText: rendered.club }, changed.club, 84),
    edit(file, { ...lastPage, tag: 'div', className: 'tag', ancestors: [{ className: 'end' }],
      rawText: rendered.thanks }, changed.thanks, 84, 'string-argument'),
  ]
  let previousSize = size
  let expectedSize = size + deltas.reduce((a, b) => a + b, 0)
  for (const [directory, time] of [
    ['B', '2月8日下午三点　·　新桥放映室'],
    ['C', '3月12日晚八点半　·　河畔露天剧场'],
    ['D', '4月1日午后　·　花园厅'],
  ]) {
    expectedSize += edit(file, timeHit(rendered.time), time, 84)
    file = freshFile(directory, file)
    expect(statSync(file).size).toBe(expectedSize)
    const reopened = readFilm(file)
    expect(reopened).toEqual({ ...changed, time, choice: '选 B' })
    rejected(readFileSync(file, 'utf8'), timeHit(rendered.time), 'stale-or-not-found')
    console.info('film', directory, 'bytes', expectedSize, 'round delta', expectedSize - previousSize, 'page 22', reopened.time)
    previousSize = expectedSize
    rendered = reopened
  }
})

it('reopens the edited static section in another directory and navigates to 22 / 22', () => {
  const file = freshFile('static', resolveSamplePath(2))
  const value = '5月21日傍晚六点半　长街电影院二厅'
  const delta = edit(file, {
    pageIndex: 21, tag: 'p', ancestors: [{ tag: 'section', className: 'poster' }, { className: 'over' }],
    rawText: '1月17日晚七点　梧桐小厅',
  }, value, 276, 'html-text')
  const copy = freshFile('static-reopen', file)
  coldOpen(copy, doc => {
    expect(doc.querySelectorAll('section')).toHaveLength(22)
    next(doc, 21)
    expect(doc.querySelector('#page')!.textContent).toBe('22 / 22')
    expect(doc.querySelector('section.poster.on .over p:last-child')!.textContent).toBe(value)
  })
  console.info('static bytes', statSync(copy).size, 'delta', delta)
})

it('keeps escaped markup inert in static text, a returned quasi and literal wrapper arguments across edits', () => {
  const file = freshFile('escaping')
  let source = [
    '<p>原稿 &amp; 插图</p><main></main><script>',
    'const badge = x => `<i class="note">${x}</i>`',
    'function card() { return `<div><b>场次</b><u>结语</u>${badge("致谢")}${badge(\'字幕\')}</div>` }',
    'document.querySelector("main").innerHTML = card()',
    '</script>',
  ].join('\r\n')
  const payload = "` ${alert(1)} \\ <script>x</script> & ' \"\n下一行"
  const cases = [
    ['p', '原稿 & 插图'], ['b', '场次'], ['u', '结语'], ['i', '致谢'], ['i', '字幕'],
  ]
  for (const [tag, rawText] of cases) {
    const result = writeTemplateStringSource(source, { tag, rawText }, payload + rawText)
    expect(result.status, rawText).toBe('applied')
    source = result.source
    checkSource(source)
  }
  writeFileSync(file, source)
  coldOpen(file, doc => {
    expect(doc.scripts).toHaveLength(1)
    const texts = Array.from(doc.querySelectorAll('p,b,i,u'), node => node.textContent)
    expect(texts).toEqual(cases.map(([, rawText]) => payload + rawText))
  })
  const current = readFileSync(file, 'utf8')
  const again = writeTemplateStringSource(current, { tag: 'u', rawText: payload + '结语' }, '重写')
  expect(again.status).toBe('applied')
  checkSource(again.source)
  writeFileSync(file, again.source)
  coldOpen(file, doc => expect(doc.querySelector('u')!.textContent).toBe('重写'))
})

const main = (script: string) => '<div id="main"></div><script>\n' + script + '\n</script>'
const gate = { tag: 'b', rawText: '东门' }

it('ignores literal dead branches and unused functions but keeps event handlers', () => {
  const write = 'main.innerHTML = `<b>东门</b>`'
  const dead = `if (false) {${write}} if (0) ${write}; if (null) ${write}; function unused(){${write}}` +
    `while (0) {${write}} false && (${write});`
  rejected(main(dead), gate, 'stale-or-not-found')
  const live = main(dead + `function show(){${write}} main.addEventListener("click", show)`)
  expect(locateTemplateStringSource(live, gate)).toMatchObject({ status: 'mapped', start: live.lastIndexOf('东门') })
})

it('ignores a renderer called only by an unused function', () => {
  rejected(main('function show(){ main.innerHTML = `<b>东门</b>` } function unused(){ show() }'), gate, 'stale-or-not-found')
})

it('ignores elements appended only to missing IDs', () => {
  rejected(main('const el = document.createElement("div"); document.getElementById("missing")?.append(el);' +
    'document.querySelector("#missing")?.append(el); el.innerHTML = `<b>东门</b>`'), gate, 'stale-or-not-found')
})

it('ignores detached elements and indexed receivers with a replaced entry', () => {
  const write = '.innerHTML = `<b>东门</b>`'
  rejected(main('const el = document.createElement("div"); el' + write), gate, 'stale-or-not-found')
  const list = 'const a = [0].map(() => document.getElementById("main"));'
  expect(locateTemplateStringSource(main(list + 'a[0]' + write), gate).status).toBe('mapped')
  rejected(main(list + 'a[0] = {}; a[0]' + write), gate, 'stale-or-not-found')
})

it('rejects an array entry replaced through a mutable alias', () => {
  rejected(main('const a = [0].map(() => document.getElementById("main")); let b = a; b[0] = {};' +
    'a[0].innerHTML = `<b>东门</b>`'), gate, 'stale-or-not-found')
})

it('treats repeated calls through a shorthand property as shared instances', () => {
  const source = '<div></div>' + main('const a = document.querySelectorAll("div"), rows = [() => `<b>东门</b>`, () => ""];' +
    'let k = 0; function put(i = 0){ a[k++].innerHTML = rows[i]() } const o = { put }; o.put(); o.put()')
  rejected(source, gate, 'repeated-instance')
})

it('treats HTML appends and repeated object method calls as shared instances', () => {
  const template = 'const T = `<b>东门</b>`;'
  for (const script of [
    'main.innerHTML += T', 'main.outerHTML += T',
    'const o = { put() { main.innerHTML = T } }; o.put(); o.put()',
    'const rows = [() => T, () => ""], o = { put(i) { main.innerHTML = rows[i]() } }; o.put(0); o.put(0)',
  ]) rejected(main(template + script), gate, 'repeated-instance')
})

it('preserves upstream repetition when following a cached route result', () => {
  const source = main('const rows = [() => `<b>东门</b>`], items = [1, 2];' +
    'const x = rows[0](); main.innerHTML = items.map(() => x).join("")')
  rejected(source, gate, 'repeated-instance')
})

it('does not substitute a dead template for HTML assembled at the DOM write', () => {
  const source = main([
    'const saved = `<b>东门</b>`;',
    'const current = "东门";',
    'document.getElementById("main").innerHTML = "<b>" + current + "</b>";',
  ].join('\n'))
  const result = writeTemplateStringSource(source, gate, '西门')
  expect(result).toMatchObject({ status: 'rejected', level: 'L3' })
  expect(result.source).toContain('const saved = `<b>东门</b>`;')
  expect(result.source).toBe(source)
})

it('edits all instances of a mapped template only on explicit shared-template intent', () => {
  const source = main('const items = [1, 2];\n' +
    'document.getElementById("main").innerHTML = items.map(x => `<b>东门</b>`).join("");')
  rejected(source, gate, 'repeated-instance')
  const result = writeTemplateStringSource(source, { ...gate, scope: 'shared-template' }, '西门')
  expect(result).toMatchObject({ status: 'applied', scope: 'shared-template' })
  expect(result.source).toBe(source.replace('东门', '西门'))
  const file = freshFile('shared')
  writeFileSync(file, result.source)
  coldOpen(file, doc => expect(Array.from(doc.querySelectorAll('#main b'), el => el.textContent)).toEqual(['西门', '西门']))
})

it('follows only the selected return value through a const and a DOM receiver', () => {
  const source = main([
    'const el = document.getElementById("main"), log = {};',
    'log.innerHTML = `<b>东门</b>`;',
    'const routes = [["甲", () => `<b>东门</b>`], ["乙", () => `<b>东门</b>`]];',
    'const current = routes[1][1](); el.outerHTML = current;',
  ].join('\n'))
  const result = writeTemplateStringSource(source, gate, '西门')
  expect(result).toMatchObject({ status: 'applied', start: source.lastIndexOf('东门') })
})

it('keeps repetition through calls, iteration and nested interpolation', () => {
  const setup = 'const el = document.getElementById("main"), items = [1,2];'
  for (const script of [
    'function put(){ el.insertAdjacentHTML("beforeend", `<b>东门</b>`) } for (const x of items) put();',
    'function row(){ return `<b>东门</b>` } el.innerHTML = row() + row();',
    'items.forEach(() => { el.innerHTML += `<b>东门</b>` });',
    'el.innerHTML = items.reduce((out, x) => out + `<b>东门</b>`, "");',
    'el.innerHTML = Array.from(items, () => `<b>东门</b>`).join("");',
    'el.innerHTML = `<div>${`<b>东门</b>`}</div>`;',
  ]) rejected(main(setup + script), gate, 'repeated-instance')
})

it('requires a unique route or local path and rejects computed text and stale hits', () => {
  const html = main('const deck = [["甲",()=>`<p>相同</p>`],["乙",()=>`<p>相同</p>`]];' +
    'function show(i) { document.querySelector("#main").innerHTML = deck[i][1]() } show(0); show(1)')
  const hit = { tag: 'p', rawText: '相同' }
  rejected(html, hit, 'ambiguous')
  rejected(html, { ...hit, routeLabel: '乙', pageIndex: 0 }, 'stale-or-not-found')
  const mapped = locateTemplateStringSource(html, { ...hit, routeLabel: '乙' })
  expect(mapped).toMatchObject({ status: 'mapped', start: html.lastIndexOf('相同') })
  const siblings = '<main><div><p>相同</p></div><aside><p>相同</p></aside></main>'
  rejected(siblings, hit, 'ambiguous')
  const changed = writeTemplateStringSource(siblings, { ...hit, ancestors: [{ tag: 'aside' }] }, '新文案')
  expect(changed.source).toBe('<main><div><p>相同</p></div><aside><p>新文案</p></aside></main>')
  const render = (script: string, value: string) => main(script + '; document.querySelector("#main").innerHTML = ' + value)
  rejected(render('const report = t => `<p>${t.rate}</p>`', 'report({rate:99})'), { tag: 'p', rawText: '99' }, 'dynamic-expression')
  rejected(render('const pct = String, f = {a:"50%"}, view = () => `<p>${pct(f.a)}</p>`', 'view()'),
    { tag: 'p', rawText: '50%' }, 'dynamic-expression')
  rejected(render('const list = rows => `<div>${rows.map(() => `<p>相同</p>`).join("")}</div>`', 'list([1,2])'),
    hit, 'repeated-instance')
  const wrapper = 'function badge(x) { return `<p>${x}</p>` }'
  rejected(render(wrapper + 'const data = {value:"相同"}, view = () => `${badge("相同")}${badge(data.value)}`', 'view()'),
    hit, 'dynamic-expression')
  const rebound = render(wrapper + 'badge = () => "<p>相同</p>"; const views = [()=>`${badge("相同")}`]', 'views[0]()')
  rejected(rebound, { ...hit, pageIndex: 0 }, 'stale-or-not-found')
})
