import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import type { DocumentHostAPI } from '../../src/shared/workbench/desktop'
import { clearHtmlSavedChange, hasHtmlChanges, htmlOriginalChanges, htmlRecoveryTargets, htmlSavedChanges,
  restoreHtmlOriginal } from '../../src/renderer/documentFiles/html/htmlOriginalChanges'
import { HtmlChangesDialog } from '../../src/renderer/documentFiles/html/HtmlChangesDialog'
import { legacyHtml } from '../helpers/legacyHtml'
import { liveStyles, writeLiveStyle } from '../../src/shared/html/liveEdit'
import { scanHtmlSource } from '../../src/shared/html/htmlSourceScanner'

afterEach(cleanup)

it('从预览已有标签识别手改，程序中的示例文本不能冒充独立的修改记录', () => {
  const hasChanges = (source: string, depth = 0) => hasHtmlChanges(source, depth, scanHtmlSource(source).tokens)
  const demo = '<script>const template = "<style id=\'gl-live-style\'></style>"; const example = "cw-html-authoring-records"</script>'
  expect(hasChanges(demo)).toBe(false)
  expect(hasChanges(demo, 1)).toBe(true)
  expect(hasChanges(demo + '<style id="gl-live-style">.box{color:red}</style>')).toBe(true)
  expect(hasChanges(demo + '<script type="application/json" id="gl-live-text">[]</script>')).toBe(true)
  expect(hasChanges(demo + '<script id="cw-html-authoring-records">{"version":1,"records":{}}</script>')).toBe(true)
})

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

function mockDialog() {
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
}

it('冷开仍能移除单处覆盖，并把失配旧文字写到指定的同文节点', async () => {
  mockDialog()
  const original = '<button id="first">旧标题</button><button id="second">旧标题</button>'
  const records = [{ selector: '#gone', index: 0, before: '原来', after: '单处内容' }]
  const withOverride = original + '<script type="application/json" id="gl-live-text">' + JSON.stringify(records) + '</script>'
  const source = legacyHtml(withOverride, { missing: { kind: 'text', binding: { kind: 'dom', baseline: '标题',
    path: [{ tag: 'span', index: 5 }] }, overrides: { text: '恢复 <文字>' } } })
  expect(hasHtmlChanges(source, 0)).toBe(true)
  const save = vi.fn()
  function View() {
    const [value, set] = useState(source)
    const snapshot = { documentId: 'one', epoch: 'now', revision: save.mock.calls.length, undoDepth: 0 } as DocumentSnapshot
    return <HtmlChangesDialog api={{} as DocumentHostAPI} snapshot={snapshot} source={value}
      onClose={() => {}} onRestore={async next => { save(next); set(next) }} />
  }
  render(<View />)
  fireEvent.click(screen.getByRole('button', { name: '移除覆盖' }))
  await waitFor(() => expect(screen.queryByText('移除覆盖')).toBeNull())
  expect(htmlSavedChanges(save.mock.calls[0][0])).toMatchObject([{ id: 'missing', after: '恢复 <文字>' }])
  fireEvent.click(screen.getByRole('button', { name: '重新指定' }))
  const target = screen.getByRole('option', { name: /#second/ }) as HTMLOptionElement
  fireEvent.change(screen.getByLabelText('新的正文位置'), { target: { value: target.value } })
  fireEvent.click(screen.getByRole('button', { name: '写入新位置并移除原记录' }))
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
  const changed = save.mock.calls[1][0]
  expect(changed).toBe('<button id="first">旧标题</button><button id="second">恢复 &lt;文字&gt;</button>')
  expect(hasHtmlChanges(changed, 0)).toBe(false)
})

it('旧文字也可重新指向眼前的程序常量，选区失配则不迁移', () => {
  const source = legacyHtml('<main></main><script>document.querySelector("main").innerHTML = `<p id="note">原题</p>`</script>',
    { missing: { kind: 'text', binding: { kind: 'dom', baseline: '标题', path: [{ tag: 'span', index: 5 }] }, overrides: { text: '新版' } } })
  const live = { selector: '#note', tag: 'p', index: 0, text: '原题', display: 'block', movable: true, rotatable: true,
    translate: 'none', rotate: 'none', scale: 'none' }
  const [row] = htmlSavedChanges(source)
  const available = htmlRecoveryTargets(source, live, row.text)
  expect(available).toMatchObject([{ key: 'selected', value: '原题' }])
  const updated = clearHtmlSavedChange(source, row, available[0].address)
  expect(updated).toContain('<p id="note">新版</p>')
  expect(htmlSavedChanges(updated)).toEqual([])
  expect(() => clearHtmlSavedChange(source, row, { ...live, selector: '#other' })).toThrow(/无法确认新位置/)
})

it('关稿后只恢复同一实例的 X、Y 和单项样式，沿用原来的百分比定位和相邻实例', async () => {
  mockDialog()
  const original = '<html><head><style>.label{translate:12% 4px}</style></head><body><main></main></body></html>'
  const other = writeLiveStyle(original, { selector: '#second' }, { rotate: '15deg', color: 'green' })
  const edited = writeLiveStyle(other, { selector: '#first', translate: '12% 4px', display: 'inline' }, {
    translate: 'calc(12% + 5px) 11px', display: 'inline-block', color: 'red', rotate: '22deg', width: '140px',
  })
  expect(hasHtmlChanges(edited, 0)).toBe(true)
  const save = vi.fn()
  function View() {
    const [value, set] = useState(edited)
    const snapshot = { documentId: 'one', epoch: 'now', revision: save.mock.calls.length, undoDepth: 0 } as DocumentSnapshot
    return <HtmlChangesDialog api={{} as DocumentHostAPI} snapshot={snapshot} source={value} onClose={() => {}}
      onRestore={async next => { save(next); set(next) }} />
  }
  render(<View />)
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '#first' } })
  async function restore(field: string) {
    const name = '恢复 ' + field
    fireEvent.click(screen.getByRole('button', { name }))
    await waitFor(() => expect(screen.queryByRole('button', { name })).toBeNull())
    return liveStyles(save.mock.lastCall![0]).get('#first')
  }
  expect(await restore('X')).toMatchObject({ translate: '12% 11px', color: 'red', width: '140px', rotate: '22deg' })
  expect(await restore('Y')).not.toHaveProperty('translate')
  expect(await restore('旋转')).toMatchObject({ width: '140px', display: 'inline-block' })
  expect(await restore('宽度')).toEqual({ color: 'red' })
  expect(await restore('文字颜色')).toBeUndefined()
  expect(liveStyles(save.mock.lastCall![0]).get('#second')).toEqual({ rotate: '15deg', color: 'green' })
})

it('按原件路径查找手改、只恢复横向位移、定位现文，再恢复选定文字', async () => {
  mockDialog()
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
