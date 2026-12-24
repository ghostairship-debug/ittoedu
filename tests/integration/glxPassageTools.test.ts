// @vitest-environment node
import { build } from 'esbuild'
import { expect, it, onTestFinished } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { encodePortableHtml } from '../../src/shared/html/sourceEncoding'
import { blankFeedbackTargets, passageBlank, passageFormula, passageNotes, reconcilePassageExtras, selectedPassage, writePassageBlank,
  readerNotes, writeReaderNote, writePassageFormula, writePassageNote } from '../../src/shared/html/v2/glxPassage'
import { writeGlxGesture } from '../../src/shared/html/v2/glxGesture'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { launchTestChromium } from '../helpers/launchTestChromium'

const range = (source: string, word: string) => {
  const from = source.lastIndexOf(word)
  if (from < 0) throw new Error('missing selection ' + word)
  return { source, from, to: from + word.length }
}
const fill = { answers: ['3.14'], tolerance: 0.01, correct: '正确', incorrect: '再想一想' }

it('inserts an empty standalone formula, fills both slots and edits its spoken label after reopening', async () => {
  const contents = [
    'import {createRoot} from "react-dom/client"',
    'import {GlxInsertMenu} from "./src/renderer/glx/GlxInsertMenu"',
    'import {GlxSourceEditor} from "./src/renderer/glx/GlxSourceEditor"',
    'const root = createRoot(document.querySelector("main"))',
    'const page = {id:"one",path:"index.html",width:900,height:500}',
    'const project = {files:{},deck:{pages:[page]},bindings:{links:[]},canvas:{blocks:[]},manifest:{}}',
    'root.render(<GlxInsertMenu project={project} page={page} disabled={false}',
    '  onInsert={(path,source) => {window.inserted = {path, source}}} />)',
    'window.reopen = source => root.render(<GlxSourceEditor path={window.inserted.path} source={source} revision={1}',
    '  onClose={()=>{}} onDirtyChange={()=>{}} onCommit={async next=>{window.saved=next}} />)',
  ].join('\n')
  const bundle = await build({ stdin: { contents, loader: 'tsx', resolveDir: process.cwd() },
    bundle: true, platform: 'browser', write: false, outdir: 'in-memory', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' } })
  const browser = await launchTestChromium()
  onTestFinished(async () => { await browser.close() })
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(3200)
  await page.route('https://formula.test/', route => route.fulfill({ contentType: 'text/html', body: '<main></main>' }))
  await page.goto('https://formula.test/')
  for (const file of bundle.outputFiles) {
    if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text })
    if (file.path.endsWith('.js')) await page.addScriptTag({ content: file.text })
  }
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('插入').click()
  await button('公式').click()
  const latex = page.getByRole('dialog').getByLabel('公式 LaTeX')
  expect(await latex.inputValue()).toBe('')
  await button('分式').click()
  await page.keyboard.insertText('m')
  expect(await button('应用公式').isDisabled()).toBe(true)
  await latex.press('Tab')
  await page.keyboard.insertText('n')
  expect(await latex.inputValue()).toBe('\\frac{m}{n}')
  await page.getByLabel('朗读说明').fill('分数')
  await button('应用公式').click()
  const { path, source } = await page.evaluate(() => Reflect.get(window, 'inserted'))
  const model = createGlxModel({ title: '公式', entry: path, files: { [path]: Buffer.from(source) } })
  const opened = modelToProjectData(await readGlxModel(await createGlxBytes(model)))
  await page.evaluate(value => Reflect.get(window, 'reopen')(value), opened.files[path])
  await button('公式排版与结构').click()
  expect(await page.getByLabel('朗读说明').inputValue()).toBe('分数')
  await page.getByLabel('公式排列').selectOption('block')
  await page.getByLabel('公式对齐').selectOption('right')
  await page.getByLabel('公式字号').fill('26')
  await page.getByLabel('朗读说明').fill('n 分之 m')
  await button('应用公式').click()
  await page.waitForFunction(() => Reflect.has(window, 'saved'))
  const saved = await page.evaluate(() => Reflect.get(window, 'saved'))
  expect(passageFormula(range(saved, '\\frac{m}{n}'))).toMatchObject({
    description: 'n 分之 m', display: true, size: 26, align: 'right',
  })
}, 20_000)

it('retains a detached note, reattaches only on request, and preserves custom answer code', () => {
  const draft = '<p>同名</p><p>同名</p>'
  const noted = writePassageNote(range(draft, '同名'), '作者 --> 说明')
  expect(noted.startsWith('<p>同名</p><p><!--')).toBe(true)
  const removed = reconcilePassageExtras(noted, '<p>同名</p>')
  const [orphan] = passageNotes(removed)
  expect(orphan).toMatchObject({ stale: true, quote: '同名', text: '作者 --> 说明' })
  const recovered = writePassageNote({ source: removed, from: 3, to: 5 }, orphan.text, orphan, true)
  expect(passageNotes(recovered).map(n => n.stale)).toEqual([false])
  const two = noted + recovered
  expect(passageNotes(reconcilePassageExtras(two, '<p>同名</p>', recovered)).map(n => n.stale)).toEqual([true])
  const edited = noted.slice(0, noted.lastIndexOf('同名')) + '新词</p>'
  const [stale] = passageNotes(edited)
  expect(stale).toMatchObject({ stale: true, quote: '同名', text: '作者 --> 说明' })
  const rebound = writePassageNote(range(edited, '新词'), stale.text, stale, true)
  expect(passageNotes(rebound)[0]).toMatchObject({ stale: false, quote: '新词' })
  const clean = writePassageNote(range(rebound, '新词'), null, passageNotes(rebound)[0])
  expect(clean).toBe('<p>同名</p><p>新词</p>')
  const source = writePassageBlank(range(clean, '新词'), fill).replace('const answers = ["3.14"]', 'const answers = readAnswers()')
  const custom = range(source, '核对</button>')
  expect(passageBlank(custom)?.value).toBeUndefined()
  expect(() => writePassageBlank(custom, fill)).toThrow('原程序')
  const rebuilt = writePassageBlank(custom, fill, true)
  expect(passageBlank(range(rebuilt, '核对</button>'))?.value).toEqual(fill)
  expect(rebuilt).not.toContain('readAnswers()')
  expect(() => writePassageBlank(range('<p><a href="x">链接</a></p>', '链接'), fill)).toThrow('链接')
})

it('saves a real GLX, reopens math, private notes and literal answer settings, then retries offline by touch', async () => {
  const html = '<!doctype html><html><body><p><a href="#first">同名</a> A &amp; B</p><p id="first">同名 x 答案 名词 范围</p><p id="hint" hidden>继续阅读</p><p hidden>尚未作答</p></body></html>'
  expect(selectedPassage(range(html, 'A &amp; B'))).toBe('A & B')
  const math = writePassageFormula(range(html, 'x'), { latex: 'x^2', display: false, description: 'x 的平方' })
  const described = writePassageFormula(range(math, 'x^2'), {
    latex: '\\sqrt{x}', display: true, description: '根号 x', color: '#13434a', size: 24, align: 'right',
  })
  const numeric = writePassageBlank(range(described, '答案'), fill)
  const words = writePassageBlank(range(numeric, '名词'), { ...fill, answers: ['苹果', 'apple'], tolerance: undefined })
  const note = '只写给作者 --> <script>个人意见</script>'
  const status = blankFeedbackTargets(range(words, '范围')).find(target => target.label === '尚未作答')!.id
  const bounded = { answers: [], minimum: -2, maximum: 2, feedbackId: status, correct: '区间内', incorrect: '超出范围' }
  const authored = writePassageNote(range(writePassageBlank(range(words, '范围'), bounded), '同名'), note)
  const annotated = writeReaderNote(range(authored, 'A &amp; B'), '第一版')
  const [firstReaderNote] = readerNotes(annotated)
  expect(writeReaderNote(range(annotated, '第一版'), null, firstReaderNote)).toBe(authored)
  const message = '再次阅读 <释义> & 用法'
  const updated = writeReaderNote(range(annotated, '第一版'), message, firstReaderNote, 'A & C')
  const model = createGlxModel({ title: '正文与公式', files: { 'index.html': Buffer.from(updated) } })
  const opened = modelToProjectData(await readGlxModel(await createGlxBytes(model)))
  const source = String(opened.files['index.html'])
  expect(passageNotes(source)[0]).toMatchObject({ quote: '同名', stale: false, text: note })
  expect(readerNotes(source)[0]).toMatchObject({ quote: 'A & C', text: message })
  expect(passageFormula(range(source, '\\sqrt{x}'))).toMatchObject({ description: '根号 x', display: true, size: 24, align: 'right' })
  const first = range(source, 'id="blank-1"')
  const originalBlank = passageBlank(first)!
  expect(originalBlank.value).toEqual(fill)
  expect(passageBlank(range(source, 'id="blank-3"'))?.value).toEqual(bounded)
  const { start, end } = originalBlank.root.full
  expect(source.slice(0, start) + source.slice(end)).not.toContain('3.14')
  const edited = writePassageBlank(first, { ...fill, correct: '再编辑成功' })
  opened.files['index.html'] = writeGlxGesture(edited, {
    selector: '#blank-1', trigger: { kind: 'event', name: 'answer' },
    branches: [{ when: [{ source: 'event', target: 'correct', op: '==', value: true }],
      actions: [{ kind: 'show', target: '#hint' }] }],
  })
  const delivery = await compileDelivery(opened)
  expect(delivery.html).not.toContain('只写给作者')
  const browser = await launchTestChromium()
  onTestFinished(async () => { await browser.close() })
  const page = await browser.newPage({ offline: true, hasTouch: true })
  page.setDefaultTimeout(3000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('https://passage.test/', route => route.fulfill({ contentType: 'text/html', body: Buffer.from(encodePortableHtml(delivery.html)) }))
  await page.goto('https://passage.test/')
  const original = page.mainFrame()
  expect(await original.locator('a[href="#first"]').textContent()).toBe('同名')
  expect(await original.locator('span[role=math]').getAttribute('aria-label')).toBe('根号 x')
  expect(await original.locator('math msqrt').count()).toBe(1)
  expect(await original.locator('body').innerHTML()).not.toContain('只写给作者')
  const popover = original.locator('[popover]')
  expect(await popover.isVisible()).toBe(false)
  await original.getByRole('button', { name: 'A & C' }).tap()
  expect(await popover.isVisible()).toBe(true)
  expect(await popover.textContent()).toBe(message)
  await page.keyboard.press('Escape')
  expect(await popover.isVisible()).toBe(false)
  const nth = (n: number) => original.locator('#blank-' + n)
  const answer = async (n: number, text: string) => {
    await nth(n).locator('input').fill(text)
    await nth(n).locator('button').tap()
    return nth(n).locator('output').textContent()
  }
  expect(await answer(1, '0')).toBe('再想一想')
  expect(await original.locator('#hint').isVisible()).toBe(false)
  await nth(1).getByText('重试').tap()
  expect(await nth(1).locator('input').inputValue()).toBe('')
  expect(await answer(1, '3.15')).toBe('再编辑成功')
  await original.locator('#hint').waitFor({ state: 'visible' })
  expect(await answer(2, 'apple')).toBe('正确')
  expect(await answer(3, '-2.01')).toBe('超出范围')
  expect(await original.locator('#' + status).innerText()).toBe('超出范围')
  await nth(3).getByText('重试').tap()
  expect(await original.locator('#' + status).isVisible()).toBe(false)
  expect(await answer(3, '-2')).toBe('区间内')
  expect(await original.locator('#' + status).innerText()).toBe('区间内')
  expect(await nth(1).locator('output').textContent()).toBe('再编辑成功')
  expect(errors).toEqual([])
})
