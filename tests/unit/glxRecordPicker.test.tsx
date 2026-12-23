import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { parseProject } from '../../src/core/v2/guolingProject'
import { editRecord, recordChoices } from '../../src/renderer/glx/glxRecordChoices'
import { useGlxRecordPicker } from '../../src/renderer/glx/useGlxRecordPicker'
import type { EditorHit } from '../../src/renderer/glx/glxSourceEditing'

afterEach(cleanup)
const path = 'story.html'
const find = `<span id="detail"></span><script>
const animals = [
  {id:'bird',name:'小鸟',line:'早上好',home:'松林'},
  {id:'fish',name:'小鱼',line:'早上好',home:'小溪'}
]
const clues = {fish:'早上好'}
let current = 'fish'
const animal = animals.find(entry => entry.id === current)
document.getElementById('detail').textContent = animal.line
</script>`
function hit(text: string, tag = 'span'): EditorHit {
  const steps = ['html', 'body', tag].map((name, i) => ({ name, id: i === 2 ? 'detail' : '', index: i === 1 ? 1 : 0, className: '' }))
  return { type: 'glx.edit.hit', path: steps, box: steps, text, request: 7, display: 'block', translate: 'none',
    rect: { x: 20, y: 30, width: 60, height: 25 }, inverse: [1, 0, 0, 1] }
}

function open(text = '早上好', initial = find) {
  const onCommit = vi.fn(async (_path: string, _source: string, _revision: number, _target: unknown) => {})
  const onAsk = vi.fn(), onLocateSource = vi.fn(), onDirtyChange = vi.fn()
  const frame = document.createElement('iframe')
  function Test({ source, revision }: { source: string; revision: number }) {
    const project = parseProject({
      manifest: { schemaVersion: 2, projectId: 'record', title: '故事', entry: path },
      deck: { navigation: 'authored', pages: [{ id: 'story', title: '第一章', path, width: 960, height: 720 }],
        toc: [{ pageIds: ['story'] }] },
      canvas: { blocks: [], cameras: [], states: [] }, bindings: { links: [] }, files: { [path]: source },
    })
    const picker = useGlxRecordPicker({ active: true, pageId: 'story', project, revision, onCommit,
      onAsk, onLocateSource, onDirtyChange, onError: vi.fn(), onOpen: vi.fn() })
    return <><button onClick={() => picker.open({ frame, host: document.body, path, pageId: 'story', revision, source,
      x: .2, y: .3, left: 0, top: 0, sx: 1, sy: 1 }, hit(text))}>选中文字</button>
      <button onClick={() => void picker.flush()}>保存</button>{picker.overlay}</>
  }
  const view = render(<Test source={initial} revision={1} />)
  fireEvent.click(view.getByText('选中文字'))
  return { view, onCommit, onAsk, onLocateSource, onDirtyChange,
    revise: (source: string, revision = 2) => view.rerender(<Test source={source} revision={revision} />) }
}

it('requires the author to choose one of two equal records and uses the new group address after a title edit', async () => {
  const { view, onCommit, onDirtyChange, revise } = open()
  expect(view.queryByRole('textbox')).toBeNull()
  expect(view.getAllByRole('button', { pressed: false })).toHaveLength(2)
  expect(view.getByText(/松林/)).toBeVisible()
  fireEvent.click(view.getByText('小鱼 · line'))
  fireEvent.change(view.getByRole('textbox'), { target: { value: '晚安' } })
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  const latest = '<title>未存的手改</title>' + find
  revise(latest)
  fireEvent.click(view.getByText('应用修改'))
  fireEvent.click(view.getByText('保存'))
  await waitFor(() => expect(onCommit).toHaveBeenCalledTimes(1))
  const next = latest.replace("name:'小鱼',line:'早上好'", `name:'小鱼',line:"晚安"`)
  expect(onCommit).toHaveBeenCalledWith(path, next, 2, { pageId: 'story', path })
  const again = recordChoices(path, { [path]: next }, hit('晚安')).choices
  expect(again.map(c => c.title)).toEqual(['小鱼'])
  expect(editRecord(path, { [path]: next }, hit('晚安'), again[0], next, '再见')).toContain('line:"再见"')
})

it('refreshes changed records, keeps the draft on external save, and only commits after reselection', async () => {
  const { view, onCommit, revise } = open()
  fireEvent.click(view.getByText('小鸟 · line'))
  fireEvent.change(view.getByRole('textbox'), { target: { value: '我的新句' } })
  const latest = find.replace('早上好', '别人先改')
  revise(latest)
  expect(view.getByRole('alert')).toHaveTextContent('早上好')
  expect(view.getByText('别人先改')).toBeVisible()
  expect(view.getByText('应用修改')).toBeDisabled()
  fireEvent.click(view.getByText('保存'))
  await waitFor(() => expect(view.getByRole('textbox')).toBeEnabled())
  expect(view.getByRole('textbox')).toHaveValue('我的新句')
  expect(onCommit).not.toHaveBeenCalled()
  fireEvent.click(view.getByRole('button', { name: /小鸟 · line/ }))
  fireEvent.click(view.getByText('应用修改'))
  await waitFor(() => expect(onCommit).toHaveBeenCalledTimes(1))
  expect(onCommit.mock.calls[0][1]).toBe(latest.replace("'别人先改'", '"我的新句"'))
})

it('keeps candidates when only some writes to the same node have a known data key', () => {
  const observed = hit('小溪')
  for (const rhs of ['place', 'display(animal)', 'animal[key]', 'a ? animal.line : b ? animal.home : animal.name']) {
    const source = find.replace('</script>', `
      const place = animal.home, key = 'home', display = row => row.home, a = false, b = true
      document.getElementById('detail').textContent = ${rhs}
    </script>`)
    const options = recordChoices(path, { [path]: source }, observed).choices
    expect(options.map(c => c.key), rhs).toEqual(['home'])
    expect(editRecord(path, { [path]: source }, observed, options[0], source, '池塘'))
      .toBe(source.replace("'小溪'", '"池塘"'))
  }
})

it('retains a selected record added after opening when that record changes again', async () => {
  const { view, onCommit, revise } = open()
  const added = find.replace("松林'},", "松林'}, {id:'cat',name:'小猫',line:'早上好'},")
  revise(added)
  fireEvent.click(view.getByText('小猫 · line'))
  fireEvent.change(view.getByRole('textbox'), { target: { value: '我的问候' } })
  const latest = added.replace("name:'小猫',line:'早上好'", "name:'小猫',line:'下午好'")
  revise(latest, 3)
  expect(view.getByText('下午好')).toBeVisible()
  expect(view.getByRole('textbox')).toHaveValue('我的问候')
  expect(view.getByText('应用修改')).toBeDisabled()
  expect(onCommit).not.toHaveBeenCalled()
  fireEvent.click(view.getByRole('button', { name: /小猫 · line/ }))
  fireEvent.click(view.getByText('应用修改'))
  await waitFor(() => expect(onCommit).toHaveBeenCalledWith(path, latest.replace("'下午好'", '"我的问候"'), 3,
    { pageId: 'story', path }))
})

it('separates the two states sharing one paragraph and leaves its initial text intact', () => {
  const source = `<p id="detail">想去看雪</p><script>
  const people=[{id:'a',name:'小熊',wish:'想去看雪',answer:'谢谢你'},{id:'b',name:'小象',wish:'去远足',answer:'好开心'}]
  let i=0
  const person=people[i], out=document.getElementById('detail')
  out.textContent=person.wish
  function done(){out.textContent=person.answer}
  </script>`
  for (const [text, field] of [['想去看雪', 'wish'], ['谢谢你', 'answer']]) {
    const report = hit(text, 'p')
    const choices = recordChoices(path, { [path]: source }, report).choices
    expect(choices.map(c => c.key)).toEqual([field])
    expect(editRecord(path, { [path]: source }, report, choices[0], source, '改过')).toBe(
      source.replace(field + ":'" + text + "'", field + ':"改过"'))
  }
})

it('limits linked records by the visible key and never redirects an edit after that record or dependency disappears', () => {
  const js = find.split('<script>')[1].split('</script>')[0]
  const files = { [path]: '<span id="detail"></span><script src="data.js"></script>', 'data.js': js, 'other.js': js }
  const report = { ...hit('早上好'), list: { host: 'group', attribute: 'id', key: 'fish', tag: 'li' } }
  const choices = recordChoices(path, files, report).choices
  expect(choices.map(c => [c.path, c.title])).toEqual([['data.js', '小鱼']])
  const apply = (latest: typeof files) => editRecord(path, latest, report, choices[0], js, '晚安')
  expect(apply(files)).toContain(`name:'小鱼',line:"晚安"`)
  expect(apply({ ...files, 'data.js': js.replace("id:'fish'", "id:'new'") })).toBeUndefined()
  expect(apply({ ...files, [path]: files[path].replace('data.js', 'other.js') })).toBeUndefined()
})

it('opens a generated message at its template, keeps unconfirmed AI references positional, and writes nothing on cancel', () => {
  const source = '<span id="detail">旧初值</span><script>function draw(text){document.getElementById("detail").textContent=text}' +
    'let i=3;draw(`点亮第${i}朵花，沿着小路前进`)</script>'
  const { view, onCommit, onAsk, onLocateSource } = open('点亮第3朵花，沿着小路前进', source)
  expect(view.queryByRole('textbox')).toBeNull()
  fireEvent.click(view.getByText('定位源码'))
  const [file, range] = onLocateSource.mock.calls[0]
  expect(file).toBe(path)
  expect(source.slice(range.from, range.to)).toContain('沿着小路前进')
  fireEvent.click(view.getByText('选中文字'))
  fireEvent.click(view.getByText('取消'))
  expect(onAsk).not.toHaveBeenCalled()
  fireEvent.click(view.getByText('选中文字'))
  fireEvent.click(view.getByText('引用到 AI'))
  expect(onAsk.mock.calls[0][0].confirmedField).toBeUndefined()
  expect(onCommit).not.toHaveBeenCalled()
})

it('references only a field the author explicitly chose and retains the input if scope selection is canceled', async () => {
  const { view, onCommit, onAsk } = open()
  fireEvent.click(view.getByText('小鱼 · line'))
  fireEvent.click(view.getByText('引用到 AI'))
  const { confirmedField, hint } = onAsk.mock.calls[0][0]
  expect(confirmedField).toMatchObject({ path, key: 'line', record: 'id:"fish"' })
  expect(find.slice(confirmedField.from, confirmedField.to)).toBe("'早上好'")
  expect(hint).toContain('小溪')
  fireEvent.click(view.getByText('选中文字'))
  fireEvent.click(view.getByText('小鱼 · line'))
  fireEvent.change(view.getByRole('textbox'), { target: { value: '晚安' } })
  onCommit.mockRejectedValueOnce(new Error('已取消范围选择'))
  fireEvent.click(view.getByText('应用修改'))
  expect(await view.findByRole('alert')).toHaveTextContent('已取消范围选择')
  expect(view.getByRole('textbox')).toHaveValue('晚安')
  fireEvent.click(view.getByText('取消'))
  expect(view.queryByRole('dialog')).toBeNull()
  expect(onCommit).toHaveBeenCalledTimes(1)
})
