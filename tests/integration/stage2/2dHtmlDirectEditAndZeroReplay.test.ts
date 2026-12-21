// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { compileDelivery } from '../../../src/core/delivery'
import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../../src/core/v2/glxDocumentModel'
import { renderGlxSource } from '../../../src/main/workbench/glx/GlxPreview'
import { HTML_IMAGE_LAYOUT_ID, extractHtmlAuthoringRecords, patchHtmlAuthoringRecords, readHtmlAuthoringRecords } from '../../../src/shared/html/htmlAuthoringRecords'
import { legacyHtml } from '../../helpers/legacyHtml'
import { reconcileHtmlRewrite } from '../../../src/shared/html/htmlRewrite'
import { programTextField, replaceProgramText } from '../../../src/shared/html/programTextBindings'
import { applyDirectEdit, mapDirectEdit, type DirectEditTarget } from '../../../src/shared/html/v2/directEditFacade'
import { organizeRemapVerify, replayScriptBytes } from '../../../src/shared/html/v2/organizeRemapVerify'

function change(source: string, target: DirectEditTarget, value: string) {
  const result = applyDirectEdit(source, target, value)
  if (result.status === 'rejected') throw new Error(result.reason)
  expect(result.undo(result.source)).toBe(source)
  expect(result.undo(result.source + ' ')).toBeUndefined()
  return result
}

const target = { kind: 'text', hit: { tag: 'b', rawText: '文字' } } as const
const before = '<div id="main"></div><script>document.getElementById("main").innerHTML = `<b>${String("文字")}</b>`</script>'
const after = before.replace('${String("文字")}', '文字')

function readText(source: string, selector: string) {
  const { window } = new JSDOM(source, { runScripts: 'dangerously' })
  try { return window.document.querySelector(selector)!.textContent }
  finally { window.close() }
}

it('maps only the current literal and escapes both HTML and JS template boundaries', () => {
  for (const source of ['<b>文字</b>', after]) {
    const value = 'a ` ${throwError()} </script><script>oops()</script> & b'
    const edit = change(source, target, value)
    expect(edit.level).toBe('L1')
    expect(source.slice(edit.start, edit.end)).toBe('文字')
    expect(readText(edit.source, 'b')).toBe(value)
    expect(applyDirectEdit(edit.source, target, 'stale')).toMatchObject({ level: 'L3', source: edit.source })
    expect(replayScriptBytes(edit.source)).toBe(0)
  }
  for (const source of [before, '<b>文字</b><b>文字</b>',
    after.replace('document.getElementById("main")', 'const a=document.getElementById("main"), b=a; b')
      .replace('</script>', ';a.innerHTML = "<b>文字</b>"</script>'),
    after.replace('</script>', ';document.getElementById("main").innerHTML="<b>文字</b>"</script>'),
    '<b id="x">文字</b><script>document.getElementById("x").textContent = someDynamic()</script>',
    '<div id="x"><b>文字</b></div><script>x.innerHTML = someDynamic()</script>']) {
    expect(mapDirectEdit(source, target).level).toBe('L3')
    expect(applyDirectEdit(source, target, 'wrong')).toMatchObject({ status: 'rejected', level: 'L3', reason: expect.any(String), source })
  }
})

it('uses the program binding writer for the observed template, preserving the surrounding program', () => {
  const domPath = ['html', 'body', 'div', 'b'].map((name, i) => ({ name, index: i === 1 ? 1 : 0 }))
  const report = { domPath, rawText: '文字', scriptCreated: true }
  const hit = programTextField(after, [], report)
  expect(hit).toBeDefined()
  expect(replaceProgramText(hit!, '新文字')).toBe(after.replace('文字', '新文字'))
  expect(programTextField(before, [], report)).toBeUndefined()
})

it('remaps an L2 list instance after reorder without touching the shared template or its twin', () => {
  const list = { kind: 'list', selection: { array: 'items', key: 'b' }, rawText: '同名' } as const
  const rows = ["{id:'a', title:'同名'}", "{id:'b', title:'同名'}"]
  const page = () => '<ul id="list"></ul><script>const items=[' + rows.join(',') +
    '];document.querySelector("#list").innerHTML=items.map(item=>`<li data-id="${item.id}">${item.title}</li>`).join("")</script>'
  const mapped = mapDirectEdit(page(), list)
  if (mapped.status === 'rejected') throw new Error(mapped.reason)
  rows.reverse()
  const edit = change(page(), list, '乙')
  expect(edit.level).toBe('L2')
  expect(edit.start).toBeLessThan(mapped.start)
  expect(readText(edit.source, '[data-id=b]')).toBe('乙')
  expect(readText(edit.source, '[data-id=a]')).toBe('同名')
  expect(mapDirectEdit(page().replace("id:'a'", "id:'b'"), list).level).toBe('L3')
})

it('distinguishes root, scoped, empty and escaped CSS properties and rejects scope or syntax escapes', () => {
  const css = String.raw`<style>:root{--color-\61 : red;--empty:;} .card{--color-a:"a;b" !important}</style><p>red</p>`
  const root = { kind: 'css', selector: ':root', property: '--color-a' } as const
  const edit = change(css, root, '#c00')
  expect(edit.source).toBe(css.replace(' red;', ' #c00;'))
  expect(change(css, { ...root, selector: '.card' }, '').source).toBe(css.replace('"a;b"', ''))
  expect(change(css, { ...root, property: '--empty' }, '"x;y"').source).toBe(css.replace('--empty:;', '--empty:"x;y";'))
  for (const bad of ['red;left:0', 'red}</style><script>attack()</script>', '"open', 'red\\']) {
    expect(applyDirectEdit(css, root, bad)).toMatchObject({ level: 'L3', source: css })
  }
  expect(mapDirectEdit(css + '<style>:root{--color-a:blue}</style>', root).level).toBe('L3')
})

it('edits one transition or animation component including easing inside a named keyframe', () => {
  const css = '.a{transition:color 1s linear,opacity 250ms cubic-bezier(.1, 0, 1, .5) -20ms;animation:pop 2s ease 3s}' +
    '@keyframes pop{50%{animation-timing-function:steps(2,end)}}'
  const transition = { kind: 'css', selector: '.a', property: 'transition', index: 1 } as const
  for (const [part, old, value] of [['duration', '250ms', '1.2s'], ['delay', '-20ms', '-1s'],
    ['timing-function', 'cubic-bezier(.1, 0, 1, .5)', 'ease-in']] as const) {
    expect(change(css, { ...transition, part }, value).source).toBe(css.replace(old, value))
  }
  expect(change(css, { kind: 'css', selector: '.a', property: 'animation', part: 'delay' }, '0s').source).toBe(css.replace('3s', '0s'))
  expect(change(css, { kind: 'css', selector: '50%', keyframes: 'pop', property: 'animation-timing-function' },
    'ease-out').source).toBe(css.replace('steps(2,end)', 'ease-out'))
  expect(applyDirectEdit(css, { ...transition, part: 'duration' }, '-1s').level).toBe('L3')
  expect(mapDirectEdit(css.replace('250ms', 'var(--speed)'), { ...transition, part: 'duration' }).level).toBe('L3')
})

it('verifies an organized revision by saving, freshly rendering, remapping and undoing on disk', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'remap-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'copy.html'), observed: string[] = []
  const probe = { before, after, target, nextValue: '已改',
    save: (source: string) => writeFile(path, source),
    async coldOpen() {
      const source = await readFile(path, 'utf8'), renderedValue = readText(source, '#main b')
      observed.push(renderedValue)
      return { source, renderedValue }
    } }
  expect(await organizeRemapVerify({ ...probe, after: before })).toMatchObject({ verified: false, afterLevel: 'L3' })
  expect(await organizeRemapVerify(probe)).toMatchObject({ verified: true, beforeLevel: 'L3', afterLevel: 'L1', replayBytes: 0 })
  expect(observed).toEqual(['已改', '文字'])
  expect(await readFile(path, 'utf8')).toBe(after)
  expect((await organizeRemapVerify({ ...probe, coldOpen: async () => ({ ...await probe.coldOpen(), renderedValue: '文字' }) })).verified).toBe(false)
  const payload = '<script>window.__cwPageTextOverrides = "回放"</script>'
  expect(await organizeRemapVerify({ ...probe, save: source => probe.save(source + payload) }))
    .toMatchObject({ verified: false, replayBytes: Buffer.byteLength(payload) })
})

it('reads legacy data inertly but writes static changes into the actual source and refuses unbound edits', () => {
  const source = '<body><p id="x">Before</p></body>'
  const records = { a: { kind: 'text' as const, binding: { kind: 'dom' as const, baseline: 'Before',
    path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0, attributes: { id: 'x' } }] }, overrides: { text: '<after>' } } }
  const data = '<script type="application/json" id="cw-html-authoring-records">' + JSON.stringify({ version: 1, records }) + '</script>'
  const consumer = '<script id="cw-html-authoring-consumer">throw Error("legacy")</script>'
  expect(readHtmlAuthoringRecords(source + data + consumer)).toEqual(records)
  expect(replayScriptBytes(source + data + consumer)).toBe(Buffer.byteLength(data + consumer))
  const saved = patchHtmlAuthoringRecords(source, records)
  expect(saved).toBe(source.replace('Before', '&lt;after&gt;'))
  expect(readHtmlAuthoringRecords(saved)).toEqual({})
  expect(() => patchHtmlAuthoringRecords('<body><p id="x"></p><script>x.textContent = f()</script></body>', records)).toThrow()
  expect(() => reconcileHtmlRewrite(source + data + consumer, source.replace('Before', '另一份提案'))).toThrow(/转接/)
  const unbound = (html: string) => html.replace(' id="x"', '').replace(',"attributes":{"id":"x"}', '')
  expect(() => reconcileHtmlRewrite(unbound(source + data + consumer),
    '<body><p>Before</p><p>另一个场景</p></body>')).toThrow(/转接/)
  const floated = patchHtmlAuthoringRecords(source, {
    a: { ...records.a, overrides: { inlineImage: { side: 'left', src: 'img.jpg', width: 72, alt: '图"一' } } },
  })
  expect(floated).toContain('float:left')
  expect(floated).toContain('alt="图&quot;一"')
  expect(replayScriptBytes(floated)).toBe(0)
})

it('strips old consumers inside srcdoc and recognizes the former unlabelled standalone script', async () => {
  const legacy = '<script id="cw-html-authoring-consumer">window.legacy=1</script>'
  const ordinary = '<script>window.own=1</script>'
  const html = '<iframe srcdoc="' + (legacy + ordinary).replaceAll('"', '&quot;') + '"></iframe>'
  expect(replayScriptBytes(html)).toBe(Buffer.byteLength(legacy))
  for (const output of [extractHtmlAuthoringRecords(html).source, (await compileDelivery(html)).html,
    patchHtmlAuthoringRecords(html, {})]) {
    expect(output).not.toContain('window.legacy')
    expect(output).toContain('window.own')
    expect(replayScriptBytes(output)).toBe(0)
  }
  const old = '<script>(()=>{const rules=[];\nif(window.__cwPageTextOverrides){window.__cwPageTextOverrides.setRules(rules);return}\n' +
    'createPageTextOverrides([document.documentElement],rules).applyAll()})();</script>'
  expect(patchHtmlAuthoringRecords(ordinary + old, {})).toBe(ordinary)
})

it('removes legacy rules from plain HTML, the GLX reader and both preview modes without touching the input', async () => {
  const rule = '<script id="cw-html-authoring-consumer">window.__cwPageTextOverrides="legacy-replacement"</script>'
  const child = '<p>Nested</p>' + rule
  const html = '<body><p>Before</p><iframe srcdoc="' + child.replaceAll('"', '&quot;') + '"></iframe>' + rule + '</body>'
  const project = modelToProjectData(createGlxModel({ title: '互动', files: { 'index.html': Buffer.from(html) } }))
  const preview = (editing: boolean) => renderGlxSource(project, 'index.html', {
    editing, mediaUrl: path => path, renderOffice: async () => '',
  })
  for (const output of [(await compileDelivery(html)).html, (await compileDelivery(project)).html, await preview(false), await preview(true)]) {
    expect(output).toContain('Before')
    expect(output).toContain('Nested')
    expect(output).not.toMatch(/legacy-replacement|domTextOverrides|__cwPageTextOverrides|createPageTextOverrides|cw-html-authoring-consumer/i)
    expect(replayScriptBytes(output)).toBe(0)
  }
  expect(project.files['index.html']).toBe(html)
})

it('ships bilateral paragraph layout without shipping the old player or authoring data', async () => {
  const bare = '<p><img style="display:block;float:none;--flow-bilateral:1">正文</p>'
  const legacy = bare + '<script id="cw-html-authoring-consumer" data-cw-layout-only>oldLayout()</script>'
  const authored = legacyHtml('<body><p id="intro">Before</p></body>', {
    intro: { kind: 'text', binding: { kind: 'dom', baseline: 'Before', path: [
      { tag: 'body', index: 1 }, { tag: 'p', index: 0, attributes: { id: 'intro' } },
    ] }, overrides: { text: 'After', inlineImage: { src: 'cover.jpg', alt: '封面', side: 'both', width: 60 } } },
  })
  const centered = (await compileDelivery(authored)).html
  for (const output of [(await compileDelivery(bare)).html, (await compileDelivery(legacy)).html, centered]) {
    expect(output).not.toMatch(/oldLayout|cw-html-authoring-/)
    expect(output).toContain(HTML_IMAGE_LAYOUT_ID)
    expect(output).toContain('--flow-bilateral:1')
    expect(replayScriptBytes(output)).toBe(0)
  }
  const { window } = new JSDOM(centered)
  try {
    const intro = window.document.getElementById('intro')!
    expect(intro.textContent).toBe('After')
    expect(intro.querySelector('img')).toMatchObject({ alt: '封面', src: 'cover.jpg' })
  } finally { window.close() }
})
