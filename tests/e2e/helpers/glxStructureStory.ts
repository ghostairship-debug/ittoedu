import { expect, type ElectronApplication, type Page, type TestInfo } from '@playwright/test'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openCourseProjectV10Archive } from '../../../src/core/drivers/codecs/courseProjectV10Archive'
import { closeM20, launchM20 } from './g20M20Harness'
import { bounds, center, docState, editText, mode, openLiveCanvas, screenshot } from './glxLiveCanvas'

const opening = '放学后的雨，把阅览室门口的便签洇成一小片蓝。门已经锁了，墙上的时钟指向六点五十。小禾看了眼车站：“末班车七点到，还有十分钟。”你攥紧了两人仅有的一把折伞。'
const originalTitle = '结尾二 · 灯下的回信'
const revisedTitle = '结尾二 · 明天我来关灯'
const originalOption = '撑开伞，沿街去找写便签的人。'
const revisedOption = '和小禾撑起伞，沿街找写便签的人。'
const outcomes = [
  ['结尾一 · 两个人的伞', '拐角处，阿澄正抱着一摞书躲雨。', '这句话不是求救，而是一次终于被听见的邀请。'],
  [revisedTitle, '你们找到阿澄时，她正站在街角等家人。', '这句话成了约定：灯光和责任都可以有人分担。'],
  ['结尾三 · 留给明天', '雨停前没人出现。', '这句话像一盏留给陌生人的灯，提醒后来者伸手。'],
  ['结尾四 · 一盏灯的回声', '你们把便签放进公告夹，正要离开，值班阿姨从后门出来。', '这句话从孤单的心声，变成了有人接住的回声。'],
] as const

interface StoryCoedit {
  draft: string
  send(app: ElectronApplication, page: Page, dir: string): Promise<void>
}

export async function runStructureStory(info: TestInfo, file: string, dir: string, coedit?: StoryCoedit) {
  const name = '雨天的十分钟.glx', workspace = join(dir, 'workspace'), copy = join(workspace, name)
  mkdirSync(dir)
  mkdirSync(workspace)
  copyFileSync(file, copy)
  const disk = () => openCourseProjectV10Archive(readFileSync(copy)).project
  const steps: unknown[] = []
  const record = (op: string, data: object = {}) => {
    steps.push({ op, at: new Date().toISOString(), ...data })
    writeFileSync(join(dir, 'story.json'), JSON.stringify({ file, copy, steps }, null, 2))
  }
  let app: ElectronApplication | undefined, page!: Page, id: string
  const read = () => docState(page, id)
  // Directory discovery runs a short-lived copy outside the visible program.
  const frame = async () => {
    const host = page.locator('[data-program-viewport] iframe[title="组件内容"]')
    await host.contentFrame().locator('#note').waitFor()
    const current = await (await host.elementHandle())?.contentFrame()
    if (!current) throw new Error('Story canvas detached')
    return current
  }
  const shot = (name: string) => screenshot(app!, page, dir, name)
  const launch = async (profile: 'initial' | 'cold') => {
    const live = await launchM20({ directory: info.outputDir, workspace, profile: info.outputPath(profile) },
      coedit && profile === 'initial'
        ? { oauthModel: 'gpt-6-luna', oauthEffort: 'high', oauthNativeConcurrency: 'owner', windowTimeoutMs: 60_000 }
        : undefined)
    app = live.app
    page = live.page
    id = await openLiveCanvas(app, page, workspace, name)
    await mode(page, '编辑')
    await expect((await frame()).locator('#story')).toHaveText(opening)
    const { project, ...history } = await read()
    expect(project).toEqual(disk())
    record(profile, { pid: app.process().pid, ...history, opening })
    return { project, ...history }
  }
  const directory = () => page.getByTestId('program-directory')
  const search = async (text: string, count = 1) => {
    const panel = directory()
    await panel.getByRole('searchbox', { name: '搜索程序内容' }).fill(text)
    const rows = panel.locator('button[data-place-id]')
    await expect(rows).toHaveCount(count)
    await expect(rows.filter({ has: page.locator('mark', { hasText: text }) })).toHaveCount(count)
    record('search', { text, results: await rows.allInnerTexts() })
    return rows
  }
  const go = async (text: string, count = 1, index = 0) => {
    const row = (await search(text, count)).nth(index)
    await row.click()
    await expect(row).toHaveAttribute('aria-current', 'location')
    await expect(directory()).toHaveAttribute('aria-busy', 'false')
    await expect(page.locator('[data-program-viewport] > span[data-author-field-identity]')).toBeVisible()
  }
  const field = async (selector: string, value: string) => {
    await expect.poll(async () => (await frame()).locator(selector).evaluate(
      node => node.firstChild?.textContent, undefined, { timeout: 750 }).catch(() => null), { message: selector }).toBe(value)
  }
  const change = async (selector: string, value: string, depth: number) => {
    // A choice contains a smaller second line with its own editable text.
    const live = await frame()
    const box = (await bounds(live, { field: selector })).field!
    const point = await live.locator(selector).evaluate((el, box) => {
      const range = document.createRange()
      range.selectNodeContents(el.firstChild!)
      const rect = range.getClientRects()[0]!, parent = el.getBoundingClientRect()
      return { x: box.x + (rect.x + rect.width / 2 - parent.x) * box.width / parent.width,
        y: box.y + (rect.y + rect.height / 2 - parent.y) * box.height / parent.height }
    }, box)
    await editText(page, point, value)
    await expect.poll(async () => (await read()).undoDepth).toBe(depth)
    await field(selector, value)
    const { project, ...history } = await read()
    expect(history.dirty).toBe(true)
    record('edit', { selector, point, value, ...history })
    return project
  }
  const replay = async () => {
    await mode(page, '试运行')
    const live = await frame()
    const click = async (selector: string) => {
      const point = center((await bounds(live, { control: selector })).control!)
      await page.mouse.click(point.x, point.y)
    }
    const checkStart = async () => {
      await expect(live.locator('#story')).toHaveText(opening)
      await expect(live.locator('#prompt')).toHaveText('第一个决定：雨还在下，你先做什么？')
      await expect(live.locator('.choice')).toHaveText([
        '把便签移到屋檐下，护住那行字。先让那句话留得下来。', '不碰便签，先敲敲门边的值班窗。也许写字的人还在附近。',
      ])
      await expect(live.locator('#back')).toBeDisabled()
    }
    const checkSecond = async (a: number) => {
      await expect(live.locator('#story')).toContainText(a === 1 ? '你把便签移到屋檐下' : '你敲了值班窗')
      await expect(live.locator('#prompt')).toHaveText('第二个决定：十分钟里，你和小禾怎么做？')
      await expect(live.locator('.choice')).toHaveText([
        revisedOption + '把这十分钟用来寻找一个人。', '留在门口，把便签放进防雨的透明公告夹。让后来的人也能读到它。',
      ])
    }
    await checkStart()
    // Request a compositor frame for the off-screen Electron window before the first real click.
    await shot('trial-start')
    for (const a of [1, 2]) {
      await click('.choice:nth-child(' + a + ')')
      await checkSecond(a)
      record('second', { a, choices: await live.locator('.choice').allInnerTexts() })
      for (const b of [1, 2]) {
        await click('.choice:nth-child(' + b + ')')
        const n = (b - 1) * 2 + a, [title, text, meaning] = outcomes[n - 1]!
        await expect(live.locator('#story strong')).toHaveText(title)
        await expect(live.locator('#story')).toContainText(text)
        await expect(live.locator('#story')).toContainText(meaning)
        await expect(live.locator('#step')).toHaveText('结局 · ' + n + ' / 4')
        await expect(live.locator('#choices')).toHaveText('“别让最后一盏灯，只照着我一个人。”')
        record('ending', { a, b, n, story: await live.locator('#story').innerText() })
        await shot('ending-' + n)
        await click('#back')
        await checkSecond(a)
      }
      await click('#back')
      await checkStart()
      record('back-to-start', { a })
    }
    await click('.choice:nth-child(2)')
    await checkSecond(2)
    await click('#restart')
    await checkStart()
    await expect(live.locator('#status')).toHaveText('故事重新开始了。')
    await shot('restarted')
    record('restart')
  }
  try {
    const before = await launch('initial')
    await page.locator('.course-light-tools').getByRole('button', { name: '页面', exact: true }).click()
    await go('末班车七点到')
    await field('#story', opening)
    await shot('opening-search')
    await go('灯下的回信')
    await field('#story strong', originalTitle)
    const bottom = page.locator('.bottom-scene-card__locations [aria-current="location"]')
    await expect(bottom).toHaveText(originalTitle)
    await expect(read()).resolves.toMatchObject({ dirty: false, revision: before.revision, undoDepth: before.undoDepth })
    await shot('ending-search')
    const states = [before.project]
    const firstTitle = coedit?.draft ?? revisedTitle
    states.push(await change('#story strong', firstTitle, before.undoDepth + 1))
    if (coedit) {
      await expect(bottom).toHaveText(firstTitle)
      await go(firstTitle)
      await field('#story strong', firstTitle)
      expect(disk()).toEqual(before.project)
      await coedit.send(app!, page, dir)
      const { project, ...history } = await read()
      record('assistant', history)
      expect(history).toMatchObject({ dirty: true, undoDepth: before.undoDepth + 2 })
      expect(disk()).toEqual(before.project)
      await field('#story strong', revisedTitle)
      const expected = structuredClone(states[1]!)
      const records = expected.instances[expected.rootIds[0]!]!.authoring?.records ?? {}
      const title = Object.values(records).find(r => r.binding.baseline === originalTitle && r.overrides.text === firstTitle)
      expect(title).toBeDefined()
      title!.overrides.text = revisedTitle
      expect(project).toEqual({ ...expected, revision: project.revision })
      states.push(project)
    }
    await expect(bottom).toHaveText(revisedTitle)
    await shot('edited-title')
    await go('撑开伞', 2)
    const firstChoice = '.choice:first-child'
    await field(firstChoice, originalOption)
    const scope = page.getByTestId('program-shared-scope')
    await expect(scope).toBeVisible()
    await expect(scope).toContainText(/2\s*个位置共用/)
    record('shared-scope', { text: await scope.innerText() })
    await shot('shared-scope')
    states.push(await change(firstChoice, revisedOption, before.undoDepth + states.length))
    await go('和小禾撑起伞', 2, 1)
    await field(firstChoice, revisedOption)
    await shot('other-route')
    expect(disk()).toEqual(before.project)
    const last = states.length - 1
    for (let step = 1; step <= 2 * last; step++) {
      const op = step <= last ? 'undo' : 'redo', depth = Math.abs(last - step)
      await page.keyboard.press(op === 'undo' ? 'Control+z' : 'Control+Shift+z')
      await expect.poll(async () => (await read()).undoDepth).toBe(before.undoDepth + depth)
      await field(firstChoice, depth === last ? revisedOption : originalOption)
      const { project, ...history } = await read()
      expect(project).toEqual({ ...states[depth], revision: project.revision })
      record(op, history)
    }
    await go('明天我来关灯')
    await field('#story strong', revisedTitle)
    await page.keyboard.press('Control+s')
    await expect.poll(async () => (await read()).dirty).toBe(false)
    const saved = await read()
    expect(disk()).toEqual(saved.project)
    record('saved', { revision: saved.revision, undoDepth: saved.undoDepth })
    await shot('saved')
    await closeM20(app!)
    app = undefined
    const cold = await launch('cold')
    expect(cold.project).toEqual(saved.project)
    await shot('cold')
    await replay()
    expect(await read()).toEqual(cold)
    expect(disk()).toEqual(saved.project)
    record('passed')
  } catch (error) {
    record('failure', { error: String(error).slice(0, 1600) })
    if (app) await shot('error').catch(() => {})
    throw error
  } finally {
    if (app) await closeM20(app)
  }
}
