import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { StudioLibrary } from '../../src/renderer/workbench/studio/StudioLibrary'
import { blankEntry, composeLibrary, decodeMaterial, libraryKey, readLibrary, templateFields, updateLibrary } from '../../src/renderer/workbench/studio/studioLibraryStore'

afterEach(() => {
  cleanup()
  localStorage.removeItem(libraryKey('alpha'))
  localStorage.removeItem(libraryKey('beta'))
  vi.restoreAllMocks()
})

function edit(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

describe('Studio project library', () => {
  it('keeps sources literal and fills shared template parameters without treating values as substitutions', () => {
    const source = { ...blankEntry(), title: '资料', text: '原文 {{客户}}' }
    const template = { ...blankEntry(), kind: 'template' as const, title: '任务', text: '向{{ 客户 }}介绍{{产品}}，请称呼{{客户}}' }
    expect(templateFields([source])).toEqual([])
    expect(templateFields([source, template])).toEqual(['客户', '产品'])
    expect(composeLibrary([template, source], new Map([['客户', '$&'], ['产品', '果铃']]))).toBe('【操作模板 · 任务】\n向$&介绍果铃，请称呼$&\n\n【项目资料 · 资料】\n原文 {{客户}}')
    expect(template.text).toContain('{{产品}}')
    expect(() => templateFields([{ ...template, text: Array.from({ length: 257 }, (_, i) => '{{' + i + '}}').join('') }])).toThrow('参数')
    expect(() => composeLibrary([{ ...template, text: '{{参数}}'.repeat(1000) }], new Map([['参数', 'x'.repeat(6000)]]))).toThrow('内容过长')
  })

  it('imports UTF-8 / UTF-16 as text, handles line endings and refuses nontext or unreadable bytes', () => {
    expect(decodeMaterial(new TextEncoder().encode('你好\r\n正文'))).toBe('你好\n正文')
    expect(decodeMaterial(Uint8Array.from([255, 254, 65, 0]))).toBe('A')
    expect(decodeMaterial(Uint8Array.from([254, 255, 0, 66]))).toBe('B')
    expect(() => decodeMaterial(Uint8Array.from([0, 2, 4]))).toThrow('非文本')
    expect(() => decodeMaterial(Uint8Array.from([0xc1]))).toThrow('UTF-8')
  })

  it('searches, combines in user order, previews, then inserts only on request and resets selection on workspace changes', async () => {
    const onInsert = vi.fn()
    const mounted = render(<StudioLibrary workspaceId="alpha" onInsert={onInsert} />)
    click('新建条目')
    edit('条目标题', '颜色'); edit('资料类别', 'brand'); edit('条目内容', '青色 #008877')
    click('保存条目')
    const check = await screen.findByLabelText('选择 颜色')
    fireEvent.click(check)
    click('新建条目')
    edit('条目标题', '建议'); edit('资料类别', 'template'); edit('条目内容', '检查{{页面}}')
    click('保存条目')
    fireEvent.click(await screen.findByLabelText('选择 建议'))
    edit('搜索项目资料', '008877')
    expect(screen.queryByLabelText('选择 建议')).toBeNull()
    click('上移 建议'); edit('页面', '首页')
    const expected = '【操作模板 · 建议】\n检查首页\n\n【品牌规范 · 颜色】\n青色 #008877'
    expect(screen.getByLabelText('即将插入的内容')).toHaveValue(expected)
    expect(onInsert).not.toHaveBeenCalled()
    click('插入助手草稿')
    expect(onInsert).toHaveBeenCalledExactlyOnceWith(expected)
    mounted.rerender(<StudioLibrary workspaceId="beta" onInsert={onInsert} />)
    expect(screen.queryByLabelText('选择 颜色')).toBeNull()
    expect(screen.getByLabelText('即将插入的内容')).toHaveValue('')
    mounted.rerender(<StudioLibrary workspaceId="alpha" onInsert={onInsert} />)
    expect(screen.getByLabelText('选择 颜色')).not.toBeChecked()
    click('编辑 颜色'); click('删除')
    expect(readLibrary('alpha')).toHaveLength(2)
    click('确认删除本机条目')
    await waitFor(() => expect(readLibrary('alpha')).toHaveLength(1))
    expect(readLibrary('beta')).toHaveLength(0)
  })

  it('distinguishes same-title entries in results and reordered selections without changing inserted text', async () => {
    const title = '观察.txt', common = '共同记录'.repeat(70)
    const first = { ...blankEntry(), title, source: '湿地调查.txt', text: common + '白鹭清晨觅食' }
    const second = { ...blankEntry(), title, text: common + '翠鸟傍晚归巢' }
    await updateLibrary('alpha', undefined, first)
    await updateLibrary('alpha', undefined, second)
    const onInsert = vi.fn()
    render(<StudioLibrary workspaceId="alpha" onInsert={onInsert} />)
    const name1 = '观察.txt（同名 1）', name2 = '观察.txt（同名 2）'
    expect(screen.getByLabelText('选择 ' + name1).closest('label')).toHaveTextContent('翠鸟傍晚归巢')
    expect(screen.getByLabelText('选择 ' + name2).closest('label')).toHaveTextContent('白鹭清晨觅食')
    edit('搜索项目资料', '湿地')
    expect(screen.getByLabelText('选择 ' + name2).closest('label')).toHaveTextContent('来源 · 湿地调查.txt')
    edit('搜索项目资料', '觅食')
    expect(screen.getByText('觅食', { selector: 'mark' })).toBeVisible()
    expect(screen.queryByLabelText('选择 ' + name1)).toBeNull()
    fireEvent.click(screen.getByLabelText('选择 ' + name2))
    edit('搜索项目资料', '')
    fireEvent.click(screen.getByLabelText('选择 ' + name1))
    click('上移 ' + name1)
    expect(screen.getByText('1. ' + name1)).toBeVisible()
    const expected = composeLibrary([second, first], new Map())
    expect(screen.getByLabelText('即将插入的内容')).toHaveValue(expected)
    click('插入助手草稿')
    expect(onInsert).toHaveBeenCalledExactlyOnceWith(expected)
  })

  it('previews a local file without rendering markup, persisting or sending it before explicit save', async () => {
    const onInsert = vi.fn()
    render(<StudioLibrary workspaceId="alpha" onInsert={onInsert} />)
    const content = '<div id="untrusted">hello</div>'
    const file = { name: '片段.md', size: content.length, arrayBuffer: async () => new TextEncoder().encode(content).buffer }
    fireEvent.change(screen.getByLabelText('选择文本文件'), { target: { files: [file] } })
    expect(await screen.findByLabelText('条目内容')).toHaveValue(content)
    expect(readLibrary('alpha')).toEqual([])
    click('保存条目')
    expect(await screen.findByLabelText('选择 片段.md')).not.toBeChecked()
    expect(document.getElementById('untrusted')).toBeNull()
    expect(readLibrary('alpha')[0]).toMatchObject({ source: '片段.md', text: content })
    expect(onInsert).not.toHaveBeenCalled()
  })

  it('refuses a stale mutation without losing newer edits, unrelated entries, or unreadable records', async () => {
    const first = { ...blankEntry(), title: '甲', text: '初版' }, second = { ...blankEntry(), title: '乙', text: '另一条' }
    await updateLibrary('alpha', undefined, first)
    await updateLibrary('alpha', undefined, second)
    await updateLibrary('alpha', first, { ...first, text: '新版' })
    await expect(updateLibrary('alpha', first, null)).rejects.toThrow('别处更新')
    expect(readLibrary('alpha').map(item => item.text)).toEqual(['另一条', '新版'])
    localStorage.setItem(libraryKey('beta'), localStorage.getItem(libraryKey('alpha'))!)
    expect(() => readLibrary('beta')).toThrow('无法读取')
    localStorage.setItem(libraryKey('beta'), 'broken')
    await expect(updateLibrary('beta', undefined, first)).rejects.toThrow('无法读取')
    expect(localStorage.getItem(libraryKey('beta'))).toBe('broken')
  })
})
