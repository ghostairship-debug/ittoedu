import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import type { DocumentHostAPI } from '../../src/shared/workbench/desktop'
import { htmlOriginalChanges, restoreHtmlOriginal } from '../../src/renderer/documentFiles/html/htmlOriginalChanges'
import { HtmlChangesDialog } from '../../src/renderer/documentFiles/html/HtmlChangesDialog'

afterEach(cleanup)

it('按唯一分节标题定位拆页后的段落，恢复文字不合并页面，标题也重名则不套用', () => {
  const header = '<!doctype html><meta charset="utf-8"><main>'
  const weather = '<section><h2>天气</h2><p>晴天</p></section>'
  const wind = '<section><h2>风力</h2><p>晴天</p></section>'
  const original = header + weather + wind + '</main>'
  const page = header + weather.replace('晴天', '多云') + '</main>'
  const rows = htmlOriginalChanges(original, page)
  expect(rows.map(row => [row.before, row.after])).toEqual([['晴天', '多云']])
  expect(restoreHtmlOriginal(page, rows[0])).toBe(header + weather + '</main>')
  expect(htmlOriginalChanges(original.replace('风力', '天气'), page)).toEqual([])
})

const before = '<button data-key="late"><span>夜读</span></button><button data-key="early"><span>夜读</span></button>'
const current = before.replace('夜读', '带信赴约').replace('late"', 'late" style="color:red;translate:14px 7px"')

it('按原件路径查找手改、只恢复横向位移、定位现文，再恢复选定文字', async () => {
  if (!HTMLDialogElement.prototype.showModal) {
    Object.assign(HTMLDialogElement.prototype, {
      showModal(this: HTMLDialogElement) { this.open = true },
      close(this: HTMLDialogElement) { this.open = false },
    })
    onTestFinished(() => {
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
    })
  }
  const readOriginalHtml = vi.fn(async () => before)
  const save = vi.fn(), locate = vi.fn()
  function View() {
    const [source, set] = useState(current)
    const snapshot = { documentId: 'one', epoch: 'now', revision: 3 + save.mock.calls.length } as DocumentSnapshot
    return <HtmlChangesDialog api={{ readOriginalHtml } as unknown as DocumentHostAPI} snapshot={snapshot} source={source}
      path="page.html" onClose={() => {}} onLocate={locate} onRestore={async value => { save(value); set(value) }} />
  }
  render(<View />)
  fireEvent.click(await screen.findByText('恢复 X'))
  expect(readOriginalHtml).toHaveBeenCalledWith('one', 'now', 3, 'page.html')
  await waitFor(() => expect(screen.queryByText('恢复 X')).toBeNull())
  const moved = save.mock.calls[0][0]
  expect(moved).toContain('color:red; translate: 0px 7px;')
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '带信' } })
  fireEvent.click(await screen.findByText('定位源码'))
  const { from, to } = locate.mock.calls[0][0]
  expect(moved.slice(from, to)).toBe('带信赴约')
  fireEvent.click(screen.getByText('恢复原文'))
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
  expect(save.mock.calls[1][0]).toBe(moved.replace('带信赴约', '夜读'))
})

it('从样式表继承位移，恢复一轴时保留另一轴及缩放，复原两轴后重新由样式表决定', () => {
  const old = '<style>.pin{translate:12% 4px}</style><button class="pin">按钮</button>'
  const live = old.replace('class="pin"', 'class="pin" style="translate:calc(12% + 1px) 6px;scale:1.2"')
  const x = htmlOriginalChanges(old, live).find(row => row.field === 'X')!
  const single = restoreHtmlOriginal(live, x)
  expect(single).toContain('translate: 12% 6px;')
  const remaining = htmlOriginalChanges(old, single)
  expect(remaining.map(row => row.field)).toEqual(['Y'])
  const restored = restoreHtmlOriginal(single, remaining[0])
  expect(restored).toContain('style="scale:1.2')
  expect(htmlOriginalChanges(old, restored)).toHaveLength(0)
})

it('按轴恢复成对的百分比边距，保留 Y 和其他修改。无可靠对应关系时不串改同文', () => {
  const old = '<button style="left:15%;right:45%;top:30%">夜读</button>'
  const live = '<button style="left:17%;right:43%;top:38%;color:green">带信赴约</button>'
  const single = restoreHtmlOriginal(live, htmlOriginalChanges(old, live).find(row => row.field === 'X')!)
  expect(single).toContain('top:38%;color:green; left: 15%; right: 45%;')
  expect(single).toContain('带信赴约')
  expect(htmlOriginalChanges('<p>原文</p><p>原文</p>', '<p>异文</p><p>别处</p>')).toEqual([])
  expect(htmlOriginalChanges(before, before.replace('late', 'new').replace('夜读', '无关'))).toEqual([])
})
