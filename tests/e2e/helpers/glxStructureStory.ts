import { expect, type Page } from '@playwright/test'
import { join } from 'node:path'
import { active } from './glxDesktopFiles'
import { canvasFrame, hit, preview, writeCanvas } from './glxLiveCanvas'

export const originalTitle = '结尾二 · 灯下的回信'
export const revisedTitle = '结尾二 · 明天我来关灯'
export const originalOption = '撑开伞，沿街去找写便签的人。'
export const revisedOption = '和小禾撑起伞，沿街找写便签的人。'
const endings = ['结尾一 · 两个人的伞', originalTitle, '结尾三 · 留给明天', '结尾四 · 一盏灯的回声']
const button = (dest: string, text: string) => '<button id="to-' + dest + '" onclick="reader.go(\'' + dest + '\')">' + text + '</button>'
const sheet = (body: string) => '<!doctype html><meta charset="utf-8"><style>body{margin:38px} h1{width:max-content}button{padding:18px;font-size:23px}</style>' + body

export async function story(workspace: string) {
  const name = '雨天的十分钟.glx', file = join(workspace, name)
  const pages = [
    { id: 'start', title: '雨天的十分钟', source: sheet('<h1>末班车还有十分钟</h1>' + button('porch', '移到屋檐下') + button('desk', '敲值班窗')) },
    { id: 'porch', title: '屋檐下', source: sheet('<h1>你们移到屋檐下</h1>' + button('one', '去拐角')) },
    { id: 'desk', title: '值班窗', source: sheet('<h1>你敲了值班窗</h1>' + button('three', '等雨停') + button('four', '留下便签')) },
    ...['one', 'p0', 'three', 'four'].map((id, index) => ({ id, title: '结局' + (index + 1),
      source: sheet('<h1>' + endings[index] + '</h1>' + button('start', '再读一次')) })),
  ]
  const blocks = ['porch', 'desk'].map(pageId => ({ id: pageId + '-choice', pageId, path: 'choice.html',
    shared: true, frame: { x: 25, y: 300, w: 620, h: 180, z: 1 } }))
  await writeCanvas(file, pages, blocks, { 'choice.html': Buffer.from(sheet(button('p0', originalOption))) })
  return { file, name }
}

export async function visit(page: Page, title: string, id: string) {
  await active(page).getByTitle(title, { exact: true }).and(active(page).locator('.glx-rail-page')).click()
  await expect(active(page)).toHaveAttribute('data-active-page', id)
  await expect(active(page).locator('.glx-rail-page[aria-current="page"]')).toHaveAttribute('title', title)
}

export async function replay(page: Page, title: string, option: string) {
  await preview(page)
  const owner = canvasFrame(page)
  for (const [branch, dest, index] of [['porch', 'one', 0], ['porch', 'p0', 1],
    ['desk', 'p0', 1], ['desk', 'three', 2], ['desk', 'four', 3]] as const) {
    await hit(owner, '#to-' + branch)
    await expect(active(page)).toHaveAttribute('data-active-page', branch)
    const shared = canvasFrame(page, branch + '-choice')
    await expect(shared.contentFrame().locator('button')).toHaveText(option)
    await hit(dest === 'p0' ? shared : owner, '#to-' + dest)
    await expect(active(page)).toHaveAttribute('data-active-page', dest)
    await expect(owner.contentFrame().locator('h1')).toHaveText(index === 1 ? title : endings[index])
    await hit(owner, '#to-start')
    await expect(active(page)).toHaveAttribute('data-active-page', 'start')
  }
  await preview(page, false)
}
