import { expect, it } from 'vitest'
import { programTextField } from '../../src/renderer/documentFiles/html/htmlProgramSources'
import { editProgramStructure } from '../../src/shared/html/programStructure'
import { programValueLocations } from '../../src/shared/html/programDataContext'
import { htmlProgramTextOrigin } from '../../src/core/tools/ToolTargets'
import { programTextLookup, programTextReader, replaceProgramText, type ProgramTextChoice } from '../../src/shared/html/programTextBindings'
import { referencedSources } from '../../src/shared/html/pageSources'

const source = `const rows = [
    { id: "r", title: "入场", note: "休息" },
    { id: "s", title: "休息", note: "休息" }
  ]
  let cursor = 0
  function draw() {
    const item = rows[cursor]
    document.getElementById("name").textContent = item.title
    document.getElementById("note").textContent = item.note
  }
  function advance() { cursor = (cursor + 1) % rows.length; draw() }
  draw()`
const html = '<main><h2>休息</h2><h2 id="name"></h2><p id="note"></p></main>'
const report = (index: number) => ({ rawText: '休息', domPath: [{ name: 'html', index: 0 },
  { name: 'body', index: 1 }, { name: 'main', index: 0 }, { name: index === 2 ? 'p' : 'h2', index }] })

it.each(['inline', 'module'])('writes through a direct record read, preserving the scalar type (%s)', mode => {
  const start = '<main><h2></h2><h2 id="name" data-key="7"></h2></main>'
  const code = 'const alternate={id:7,n:12}; const actual={n:12}; document.getElementById("name").textContent=actual.n'
  const external = mode === 'module'
  const page = start + (external ? '<script type="module" src="a.js"></script>' : '<script>' + code + '</script>')
  const hit = programTextLookup(page, external ? [{ path: 'a.js', text: code }] : [])({ ...report(1), rawText: '12' })
  expect(hit).toMatchObject({ file: { path: external ? 'a.js' : '' }, literal: 12 })
  const next = (external ? code : page).replace('actual={n:12}', 'actual={n:16}')
  expect(replaceProgramText(hit!, '16')).toBe(next)
  expect(replaceProgramText(hit!, '十六')).toBeUndefined()
  for (const ambiguous of [code + ';actual.n++', code.replace('actual.n', 'actual.n*1'), code.replace('n:12}; document', 'n:11}; document'),
    code + ';document.querySelector("h2#name").textContent=alternate.n',
    code + ';document.querySelector("main #name").textContent=alternate.n']) {
    expect(programTextField(start, [{ path: 'a.js', text: ambiguous }], { ...report(1), rawText: '12' })).toBeUndefined()
  }
})

it('binds a hit to the assigned field in the right file, never just the visible words', () => {
  const file = { path: 'route.js', text: source }
  const read = programTextReader(html, [file])
  const target = read(report(1))
  expect(target).toMatchObject({ file, id: 's', key: 'title' })
  expect(source.slice(target!.range!.from, target!.range!.to)).toBe('"休息"')
  expect(read(report(0))).toBeUndefined()
  expect(read(report(2))).toBeUndefined()
  expect(read({ ...report(1), rawText: '入场' })).toMatchObject({ id: 'r', key: 'title' })
  expect(programTextField(html, [file, { ...file, path: 'other.js' }], report(1))).toBeUndefined()
  expect(programTextField(html, [file, { path: 'other.js', text: source.replaceAll('休息', '远行') }], report(1))).toBeUndefined()
  const edited = editProgramStructure(target!.file.text, { kind: 'field', id: target!.id, key: target!.key, value: '茶歇' }, 'module')
  expect(edited).toBe(source.replace('title: "休息"', 'title: "茶歇"'))
})

it('writes the GLX entry script behind the selected caption and leaves computed or overridden text alone', () => {
  const script = 'scripts/menu.js'
  const page = html + '<script type="module" src="scripts/menu.js"></script>'
  const modules = { [script]: source, 'unused.js': source }
  const { files } = referencedSources(page, '', path => modules[path as keyof typeof modules])
  expect(files.map(file => file.path)).toEqual([script])
  const binding = { kind: 'dom' as const, baseline: '休息', path: report(1).domPath.slice(1).map(({ name, index }) => ({ tag: name, index })) }
  const record = { kind: 'text' as const, binding, overrides: {} }
  const target = { kind: 'html-author-field' as const, authorKey: 'heading', field: 'text' as const, record }
  const hit = htmlProgramTextOrigin(page, files, target)
  expect(hit?.file.path).toBe(script)
  expect(replaceProgramText(hit!, '茶歇')).toBe(source.replace('title: "休息"', 'title: "茶歇"'))
  expect(htmlProgramTextOrigin(page, files, { ...target, record: { ...record, scope: { 'html:frame': 'sub' } } })).toBeUndefined()
  expect(htmlProgramTextOrigin(page, files, { ...target, record: { ...record, binding: { ...binding, baseline: '36 元' } } })).toBeNull()
  const locations = programValueLocations(source, record, script)
  expect(locations.map(location => location.value)).toEqual(['休息', '休息', '休息'])
  expect(locations.every(({ start, end }) => source.slice(start, end) === '"休息"')).toBe(true)
  expect(htmlProgramTextOrigin(page, files, { ...target, record: { ...record, overrides: { text: '休息' } } })).toBeUndefined()
})

it('does not map a conditional display override to an unrelated row with the same value', () => {
  const overlay = 'if (item.note) document.getElementById("name").textContent = item.note.trim()'
  const code = source.replace('= item.title', '= item.title\n    ' + overlay)
  expect(programTextField(html, [{ path: 'main.js', text: code }], report(1))).toBeUndefined()
  expect(programTextField(html, [{ path: 'main.js', text: source }, { path: 'later.js', text: overlay }], report(1))).toBeUndefined()
})

it.each(['line', 'quote'])('offers only the level field that actually feeds the clicked text (%s)', key => {
  const tag = key === 'line' ? 'span' : 'p'
  const read = `levels[level].${key}`
  const page = `<main><${tag} id="caption">开场</${tag}><p>风过花径</p></main><script>
    const levels = [{name:"一", ${key}:"开场"}, {name:"二", ${key}:"风过花径"}, {name:"三", ${key}:"星夜"}]
    const caption = document.getElementById("caption")
    let level = 0
    function render() {
      caption.textContent = ${key === 'quote' ? 'finished() ? "结束" : ' : ''}${read}
    }
    function hint() { caption.textContent = "点击花灯" }
    function advance() { level = (level + 1) % levels.length; render() }
    render()
  </script>`
  const hit = { rawText: '风过花径', domPath: [...report(0).domPath.slice(0, -1), { name: tag, index: 0 }] }
  const choices: ProgramTextChoice[] = []
  expect(programTextField(page, [], hit, choices)).toBeUndefined()
  expect(choices).toMatchObject([{ label: expect.stringContaining('第 2 项'), key }])
  const selected = choices[0]
  expect(editProgramStructure(selected.file.text, { kind: 'field', id: selected.id, key: selected.key, value: '石桥' }))
    .toBe(page.replace(`${key}:"风过花径"`, `${key}:"石桥"`))
  for (const other of [{ ...hit, rawText: '点击花灯' }, { ...hit, domPath: [...hit.domPath.slice(0, -1), { name: 'p', index: 1 }] }]) {
    const unrelated: ProgramTextChoice[] = []
    expect(programTextField(page, [], other, unrelated)).toBeUndefined()
    expect(unrelated).toEqual([])
  }
})

it('retains separate choices for identical page captions without selecting by value', () => {
  const page = html + '<script>' + source.replace('title: "入场"', 'title: "休息"') + '</script>'
  const choices: ProgramTextChoice[] = []
  expect(programTextField(page, [], report(1), choices)).toBeUndefined()
  expect(choices.map(({ id, key }) => [id, key])).toEqual([['r', 'title'], ['s', 'title']])
})

it.each(['blockquote', 'figcaption'])('binds the displayed row on a semantic text leaf (%s)', tag => {
  const page = `<main><${tag} id="wish">星星</${tag}><p>月亮</p></main><script>
    const guests = [{name:"狐狸", wish:"星星"},{name:"企鹅", wish:"月亮"},{name:"鹿", wish:"树叶"}]
    const wish = document.getElementById("wish")
    let current = 0
    function render() { const guest = guests[current]; wish.textContent = guest.wish }
    function advance() { current = (current + 1) % guests.length; render() }
    render()
  </script>`
  const hit = { rawText: '月亮', domPath: [...report(0).domPath.slice(0, -1), { name: tag, index: 0 }] }
  const field = programTextField(page, [], hit)
  expect(field?.key).toBe('wish')
  expect(replaceProgramText(field!, '弯月')).toBe(page.replace('wish:"月亮"', 'wish:"弯月"'))
  expect(programTextField(page.replace('wish:"星星"', 'wish:"月亮"'), [], hit)).toBeUndefined()
  expect(programTextField(page.replace('星星', '<b>星星</b>'), [], hit)).toBeUndefined()
})

it('uses the same address after a reorder of an inline program', () => {
  const before = html + '<script>' + source + '</script>'
  const after = editProgramStructure(before, { kind: 'order', ids: ['s', 'r'] })!
  expect(programTextField(after, [], report(1))).toMatchObject({ file: { path: '' }, id: 's', key: 'title' })
})

it.each(['id => document.getElementById(id)', 'function(id) { return document.querySelector(id) }'])(
  'maps a direct DOM lookup through a const helper to the selected program row (%s)', helper => {
    const key = helper.includes('querySelector') ? '#letter-body' : 'letter-body'
    const page = `<main><h2></h2><p id="letter-body">第一封信</p></main><script>(() => {
      const mail = [{label:"一号信",text:"第一封信"},{label:"二号信",text:"莓果酱"},{label:"三号信",text:"第三封信"}]
      const find = ${helper}
      let selected = 0
      function render() {
        const letter = mail[selected]
        find("${key}").textContent = letter.text
      }
      function advance() { selected = (selected + 1) % mail.length; render() }
      render()
    })()</script>`
    const hit = { rawText: '莓果酱', domPath: [...report(1).domPath.slice(0, -1), { name: 'p', index: 1 }] }
    const field = programTextField(page, [], hit)
    expect(field?.key).toBe('text')
    expect(replaceProgramText(field!, '蓝莓酱')).toBe(page.replace('莓果酱', '蓝莓酱'))
    for (const ambiguous of [page.replace('第三封信', '莓果酱'), page.replace('letter.text', 'letter.text.trim()'),
      page.replace('const find', 'let find'), page.replace(helper, 'id => { const n = log(); return document.getElementById(id) }'),
      page.replace('= letter.text', '= letter.text; document.getElementById("letter-body").textContent = letter.label')]) {
      expect(programTextField(ambiguous, [], hit)).toBeUndefined()
    }
  })
