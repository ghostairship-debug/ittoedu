import { play } from './offline.mjs'

const [file, mode] = process.argv.slice(2)
await play(file, async ({ click, find, wait, record }) => {
  await wait(1600)
  const body = await find('body')
  const visible = selector => body.locator(selector).filter({ visible: true })
  const options = 'button[data-option-id]'
  const snap = async name => {
    await wait(690)
    const labels = (await body.innerText()).split('\n').filter(Boolean)
    const reveals = await visible('[data-guoling-reveal]').allInnerTexts()
    const choices = await visible(options).evaluateAll(buttons => buttons.map(b => ({
      label: b.innerText, selected: b.getAttribute('aria-pressed') === 'true'
    })))
    await record(name, { labels, reveals, choices })
    console.log(name, labels[0], reveals.map(t => t.slice(0, 8)), choices.map(b => b.selected))
  }
  const step = async (label, name) => {
    await click('button:text-is("' + label + '")')
    await snap(name)
  }
  await snap('1-entry')
  if (mode === 'navigation') {
    // 独立从头试翻页和逆序点按，检查按键名称与实际动作。
    for (let i = 1; i <= 5; i++) await step('下一页', 'next-' + i)
    await step('揭晓差数并反思', 'difference-first')
    for (let i = 1; i <= 6; i++) await step('上一页', 'back-' + i)
    return
  }
  await step('揭开后排', '1-back')
  if (mode === 'edit') return
  await step('下一页', '2-entry')
  await step('揭开乙城正面', '2-front')
  await step('带回甲城，开始比较', '2-compare')
  await step('下一页', '3-entry')
  if (await visible(options).count()) {
    await click(options, 1)
    await snap('3-guess')
  }
  await step('揭开甲城的计数', '3-a')
  await step('揭开乙城的计数', '3-b')
  await step('揭晓差数并反思', '3-difference')
  await step('上一页', 'back')
  await step('从头重看', '1-restart')
})
