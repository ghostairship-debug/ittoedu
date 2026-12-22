import { expect, test, type Locator, type Page } from '@playwright/test'
import { join } from 'node:path'
import { active, filesFixture, openFile, save, saved, withFiles } from './helpers/glxDesktopFiles'
import { canvasFrame, hit, preview, writeCanvas } from './helpers/glxLiveCanvas'

test.use({ trace: 'off', video: 'off' })

const first = '边长见<a href="#example">测量示例</a><!--保留批注--><em>，单位为厘米。</em>'
const start = '边长记作 x。'
const edited = '长度记作 x。'
const addition = '正方形的面积为'
const caption = 'x 的平方'

async function sample(file: string) {
  const source = '<!doctype html><html><head><meta charset="utf-8"><style>' +
    'body{margin:85px;font:30px/1.6 sans-serif}article{width:690px}p{margin:22px 0}</style></head>' +
    '<body><h1>正方形的面积</h1><article><p>' + first + '</p><p id="example">' + start + '</p></article></body></html>'
  const counter = '<!doctype html><meta charset="utf-8"><style>button,output{font:28px sans-serif;padding:16px}</style>' +
    '<button>记录次数</button><output>0</output><script>let n=0;document.querySelector("button").onclick=()=>{' +
    'document.querySelector("output").textContent=String(++n)}</script>'
  await writeCanvas(file, [{ id: 'article', title: '面积与边长', source }], [
    { id: 'counter', pageId: 'article', path: 'counter.html', shared: true, frame: { x: 855, y: 242, w: 340, h: 180, z: 1 } },
  ], { 'counter.html': Buffer.from(counter) })
}

// The edit overlay owns the click. Project the visible word, not the full
// paragraph's potentially empty center, through the host's canvas zoom.
async function openParagraph(owner: Locator) {
  const second = owner.contentFrame().locator('#example')
  await expect(second).toHaveText(start)
  await expect(owner).not.toHaveAttribute('data-syncing', 'true')
  const point = await second.evaluate(async node => {
    await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
    const range = document.createRange()
    range.selectNodeContents(node)
    const text = range.getBoundingClientRect()
    return { x: (text.x + text.width / 2) / innerWidth, y: (text.y + text.height / 2) / innerHeight }
  })
  const box = (await owner.boundingBox())!
  await owner.page().mouse.click(box.x + point.x * box.width, box.y + point.y * box.height)
  const field = owner.page().getByRole('textbox', { name: '画内正文' })
  await expect(field).toBeFocused()
  return field
}

async function writeArticle(page: Page) {
  const field = await openParagraph(canvasFrame(page))
  const paragraphs = field.locator(':scope > [data-kind="p"]')
  const tools = page.getByRole('toolbar', { name: '正文编辑' })
  const button = (name: string) => tools.getByRole('button', { name, exact: true })
  const line = '边长见测量示例，单位为厘米。'
  await expect(paragraphs).toHaveText([line, start])
  await page.keyboard.press('Home')
  await page.keyboard.press('Shift+ArrowRight')
  await page.keyboard.press('Shift+ArrowRight')
  await expect.poll(() => field.evaluate(() => getSelection()?.toString())).toBe('边长')
  // Committed Unicode text through Chromium. This does not exercise a system IME.
  await page.keyboard.insertText('长度')
  await expect(paragraphs).toHaveText([line, edited])
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await expect(paragraphs).toHaveCount(3)
  await page.keyboard.insertText(addition)
  await expect(paragraphs).toHaveText([line, edited, addition])

  const grip = page.getByRole('button', { name: '选中整段或拖动排序' })
  await expect.poll(async () => {
    const a = await grip.boundingBox(), b = await paragraphs.last().boundingBox()
    return a && b && a.y + a.height / 2 >= b.y && a.y < b.y + b.height
  }).toBe(true)
  await grip.dragTo(paragraphs.first(), { targetPosition: { x: 12, y: 3 } })
  await expect(paragraphs).toHaveText([addition, line, edited])
  await button('撤销正文编辑').click()
  await expect(paragraphs).toHaveText([line, edited, addition])
  await page.keyboard.press('Control+End')
  await button('公式').click()
  const formula = page.getByRole('group', { name: '编辑公式' })
  await formula.getByLabel('公式 LaTeX').fill('x^2')
  await formula.getByLabel('朗读说明').fill(caption)
  await formula.getByRole('button', { name: '应用公式' }).click()
  await expect(paragraphs.last().locator('[data-passage-atom="math"]')).toHaveText(caption)
  await page.screenshot({ path: test.info().outputPath('article-edit.png'), scale: 'css' })
  await button('完成正文编辑').click()
  await expect(field).toHaveCount(0)
  await expect(active(page).getByRole('region', { name: '原件编辑' })).toHaveCount(0)
}

async function checkArticle(page: Page) {
  const doc = canvasFrame(page).contentFrame()
  const paragraphs = doc.locator('article > p')
  await expect(paragraphs).toHaveCount(3)
  await expect(paragraphs.first()).toHaveText('边长见测量示例，单位为厘米。')
  await expect(paragraphs.first().getByText('测量示例', { exact: true })).toHaveAttribute('href', '#example')
  await expect(paragraphs.nth(1)).toHaveText(edited)
  await expect(paragraphs.last()).toContainText(addition)
  await expect(paragraphs.last().locator('span[role="math"]')).toHaveAttribute('aria-label', caption)
}

test('画内正文仅改第二处同名词，续写、拖排撤销并插公式，保留同页互动与冷开后的链接', async ({}, info) => {
  test.setTimeout(150_000)
  const files = filesFixture(info), file = join(files.workspace, '面积与边长.glx')
  await sample(file)
  await withFiles(files, async desktop => {
    const { page } = desktop
    await openFile(desktop, file)
    const counter = canvasFrame(page, 'counter')
    const value = counter.contentFrame().locator('output')
    await preview(page)
    await hit(counter, 'button')
    await expect(value).toHaveText('1')
    const boot = await value.evaluate(() => performance.timeOrigin)
    await preview(page, false)
    await writeArticle(page)
    await checkArticle(page)
    await preview(page)
    await expect(value).toHaveText('1')
    expect(await value.evaluate(() => performance.timeOrigin)).toBe(boot)
    await hit(counter, 'button')
    await expect(value).toHaveText('2')
    await preview(page, false)
    await save(page)
  })
  const { source } = await saved(file)
  expect(source).toContain('<p>' + first + '</p>')
  expect(source).toContain('<p id="example">' + edited + '</p>')
  expect(source).toContain('\\(x^2\\)')

  await withFiles({ ...files, profile: info.outputPath('cold') }, async desktop => {
    await openFile(desktop, file)
    await checkArticle(desktop.page)
    await preview(desktop.page)
    const counter = canvasFrame(desktop.page, 'counter')
    await expect(counter.contentFrame().locator('output')).toHaveText('0')
    await hit(counter, 'button')
    await expect(counter.contentFrame().locator('output')).toHaveText('1')
  })
})
