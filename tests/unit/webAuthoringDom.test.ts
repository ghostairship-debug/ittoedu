import { afterEach, describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { createDomAuthoring, domAuthoringFactorySource, type PreviewTranslations } from '@/components/web/authoringDom'
import type { ComponentAuthorRecord } from '@/shared/contracts/component-platform/runtime'

const cleanups: Array<() => void> = []
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); document.body.replaceChildren() })
const flush = async () => { await Promise.resolve(); await Promise.resolve() }
// jsdom gives even mounted images an empty rect. Supply the visible image
// geometry required by scan() without changing the production hit filter.
function showImages(root: HTMLElement) {
  for (const image of root.querySelectorAll('img')) image.getBoundingClientRect = () => new DOMRect(0, 0, 60, 40)
}

describe('persistent local DOM authoring', () => {
  it('does not rediscover a preview translation but still sees a program style change in the same turn', async () => {
    const root = document.createElement('div'); document.body.append(root); root.innerHTML = '<p>Original</p>'
    const target = root.querySelector('p')!, moves: PreviewTranslations = new WeakMap()
    let changes = 0
    const consumer = createDomAuthoring(root, { records: () => ({}), onChange: () => changes++ })
    cleanups.push(() => consumer.dispose())
    const selected = consumer.scan()[0]!
    consumer.previewGeometry(selected.authorKey, { translateX: 12 }, moves)
    await flush()
    expect(target.style.translate).toContain('12px')
    expect(changes).toBe(0)
    consumer.previewGeometry(selected.authorKey, { translateX: 20 }, moves)
    target.style.color = 'green'
    await flush()
    expect(changes).toBe(1)
    consumer.previewGeometry(selected.authorKey, null, moves)
    await flush()
    expect(target.style.translate).toBe('')
    expect(target.style.color).toBe('green')
    expect(changes).toBe(2)
  })
  it('previews only the selected mount and clears to the latest canonical geometry and content', () => {
    const root = document.createElement('div'); document.body.append(root); root.innerHTML = '<p id="target">Original</p>'
    let records: Record<string, ComponentAuthorRecord> = {}
    const consumer = createDomAuthoring(root, { records: () => records }); cleanups.push(() => consumer.dispose())
    const selected = consumer.scan()[0]!, target = root.querySelector('p')!
    records = { [selected.authorKey]: { ...selected.record, overrides: { text: 'Saved', geometry: { translateX: 10 } } } }
    consumer.refresh(); consumer.previewGeometry(selected.authorKey, { translateX: 30 })
    expect(target.style.translate).toContain('30px')
    expect(records[selected.authorKey]!.overrides.geometry!.translateX).toBe(10)
    records = { [selected.authorKey]: { ...selected.record, overrides: { text: 'New effective text', geometry: { translateX: 20 } } } }
    consumer.refresh()
    expect(target.textContent).toBe('New effective text')
    expect(target.style.translate).toContain('30px')
    consumer.previewGeometry(selected.authorKey, null)
    expect(target.style.translate).toContain('20px')
    expect(target.textContent).toBe('New effective text')
    records = {}; consumer.refresh()
    expect(consumer.describe(target.firstChild!)!.record.overrides).toEqual({})
  })
  it('reports indistinguishable dynamic siblings before an edit can appear applied only for one mount', () => {
    const root = document.createElement('div'); document.body.append(root)
    root.innerHTML = '<p>same</p><p>same</p>'
    let records: Record<string, ComponentAuthorRecord> = {}
    const consumer = createDomAuthoring(root, { records: () => records }); cleanups.push(() => consumer.dispose())
    const selected = consumer.scan()[1]!
    expect(selected.bindingStatus).toBe('unresolved')
    records = { [selected.authorKey]: { ...selected.record, overrides: { text: 'Do not guess' } } }
    consumer.refresh()
    expect([...root.querySelectorAll('p')].map(node => node.textContent)).toEqual(['same', 'same'])
  })
  it('keeps a real control destination through an empty repaint and asynchronous reorder without data ids', () => {
    const root = document.createElement('div'); document.body.append(root)
    const item = (value: string) => `<button value="${value}" aria-controls="details"><span>夜读</span></button>`
    root.innerHTML = item('early') + item('late') + item('third')
    const records: Record<string, ComponentAuthorRecord> = {}
    const adapter = createDomAuthoring(root, { records: () => records })
    cleanups.push(() => adapter.dispose())
    const late = adapter.scan()[1]!
    expect(late.bindingStatus).toBe('bound')
    root.firstChild!.remove()
    root.firstChild!.remove()
    expect(adapter.scan()).toHaveLength(1)
    // A separate control also updates on the tick that repopulates the list.
    root.innerHTML = item('late') + item('early') + item('third')
    expect(adapter.scan()[0]).toMatchObject({ authorKey: late.authorKey, bindingStatus: 'bound' })
    root.lastChild!.remove()
    records[late.authorKey] = { ...late.record, overrides: { text: '带信赴约' } }
    adapter.refresh()
    expect(root.textContent).toBe('带信赴约夜读')
    root.innerHTML = item('late') + item('late')
    expect(adapter.scan().every(field => field.bindingStatus === 'unresolved')).toBe(true)
    expect(root.textContent).toBe('夜读夜读')
    root.innerHTML = item('early') + item('late')
    adapter.refresh()
    expect(root.textContent).toBe('夜读带信赴约')
  })

  it('keeps a local edit in the selected dialog when the same result field and wording are reused', () => {
    const root = document.createElement('main'); document.body.append(root)
    root.innerHTML = '<dialog open aria-labelledby="heading" class="pick"><h2 id="heading">Pick</h2><p id="answer">Ready</p></dialog>'
    const panel = root.querySelector('dialog')!, field = root.querySelector('p')!
    const records: Record<string, ComponentAuthorRecord> = {}, states: string[] = []
    const editor = createDomAuthoring(root, { records: () => records, report: (_, state) => states.push(state) })
    cleanups.push(() => editor.dispose())
    const first = editor.describe(field.firstChild!)!
    records[first.authorKey] = { ...first.record, overrides: { text: 'Collect at the counter' } }
    editor.refresh()
    expect(field.textContent).toBe('Collect at the counter')
    panel.className = 'ship'
    panel.querySelector('h2')!.textContent = 'Ship'
    field.textContent = 'Ready'
    editor.refresh()
    expect(field.textContent).toBe('Ready')
    expect(states.at(-1)).toBe('unmounted')
    panel.className = 'pick'
    panel.querySelector('h2')!.textContent = 'Pick'
    editor.refresh()
    expect(field.textContent).toBe('Collect at the counter')
    expect(states.at(-1)).toBe('bound')

    // An independently opened reader can start in the other view.
    const reader = root.cloneNode(true) as HTMLElement; document.body.append(reader)
    const dialog = reader.querySelector('dialog')!, result = reader.querySelector('p')!
    result.textContent = 'Ready'
    dialog.className = 'ship'
    const open = new Function(`return ${domAuthoringFactorySource(false, 'playback')}`)()
    const playback = open(reader, { records: () => records })
    cleanups.push(() => playback.dispose())
    expect(result.textContent).toBe('Ready')
    dialog.className = 'pick is-active'
    playback.refresh()
    expect(result.textContent).toBe('Collect at the counter')
  })

  it.each(['', 'data-id="form"'])('compares dialog view classes as a set with or without a data key %s', attrs => {
    const root = document.createElement('main'); document.body.append(root)
    root.innerHTML = '<div role="dialog" class="checkout compact" ' + attrs + '><p id="answer">Ready</p></div>'
    const panel = root.firstElementChild!, field = root.querySelector('p')!
    const records: Record<string, ComponentAuthorRecord> = {}
    const editor = createDomAuthoring(root, { records: () => records })
    cleanups.push(() => editor.dispose())
    const first = editor.describe(field.firstChild!)!
    records[first.authorKey] = { ...first.record, overrides: { text: 'Collect' } }
    panel.className = 'compact checkout is-active'
    editor.refresh()
    expect(field.textContent).toBe('Collect')
    panel.classList.add('shipping')
    editor.refresh()
    expect(field.textContent).toBe('Ready')
    expect(editor.describe(field.firstChild!)!.authorKey).not.toBe(first.authorKey)
  })

  it('defers a mismatched result while hidden and reports a real visible conflict', () => {
    const root = document.createElement('main'); document.body.append(root)
    root.innerHTML = '<section><p id="answer">Waiting</p></section>'
    const group = root.firstElementChild!, field = root.querySelector('p')!
    const records: Record<string, ComponentAuthorRecord> = {}, states: string[] = []
    const editor = createDomAuthoring(root, { records: () => records, report: (_, state) => states.push(state) })
    cleanups.push(() => editor.dispose())
    const first = editor.describe(field.firstChild!)!
    records[first.authorKey] = { ...first.record, overrides: { text: 'Please wait' } }
    group.setAttribute('hidden', '')
    for (const temporary of ['', 'Other result']) {
      field.textContent = temporary
      editor.refresh()
      expect(field.textContent).toBe(temporary)
      expect(states.at(-1)).toBe('unmounted')
    }
    group.removeAttribute('hidden')
    editor.refresh()
    expect(states.at(-1)).toBe('unresolved')
    expect(field.textContent).toBe('Other result')
    field.textContent = 'Waiting'
    editor.refresh()
    expect(states.at(-1)).toBe('bound')
    expect(field.textContent).toBe('Please wait')
  })

  it('reads the shortened navigation marker of an existing step image inside a dialog', () => {
    const root = document.createElement('main'); document.body.append(root)
    root.innerHTML = '<dialog open class="panel"><nav><button aria-label="Start" aria-current="step">1</button></nav><img src="badge.png"></dialog>'
    showImages(root)
    const records: Record<string, ComponentAuthorRecord> = {}
    const editor = createDomAuthoring(root, { records: () => records })
    cleanups.push(() => editor.dispose())
    const image = root.querySelector('img')!, step = root.querySelector('button')!
    const { record, authorKey } = editor.describe(image)!
    record.binding.context = [{ path: [{ tag: 'dialog', index: 0 }, { tag: 'nav', index: 0 },
      { tag: 'button', index: 0, attributes: { 'aria-label': 'Start' } }], value: 'step' }]
    records[authorKey] = { ...record, overrides: { geometry: { translateY: -8 } } }
    for (const label of ['Start', 'Next', 'Start']) {
      step.setAttribute('aria-label', label)
      editor.refresh()
      if (label === 'Start') expect(image.style.translate).toContain('-8px')
      else expect(image.style.translate).toBe('')
    }
  })

  it('allows distinct controls to update a shared panel without mistaking that panel for a unique item', () => {
    const root = document.createElement('div'); document.body.append(root)
    const button = (name: string) => `<button aria-controls="details"><span>${name}</span></button>`
    root.innerHTML = button('前一场') + button('后一场')
    const records: Record<string, ComponentAuthorRecord> = {}
    const adapter = createDomAuthoring(root, { records: () => records })
    cleanups.push(() => adapter.dispose())
    const next = adapter.scan()[1]!
    expect(next.bindingStatus).toBe('bound')
    records[next.authorKey] = { ...next.record, overrides: { text: '下一场' } }
    root.innerHTML = button('后一场') + button('前一场')
    adapter.refresh()
    expect(root.textContent).toBe('下一场前一场')
    root.innerHTML = button('后一场') + button('后一场')
    adapter.refresh()
    expect(root.textContent).toBe('后一场后一场')
  })
  it('selects one nested action inside a keyed card and does not lend its caption to another action', () => {
    const root = document.createElement('div'); document.body.append(root)
    const card = (actions: string[]) => `<article data-key="late">${actions.map(action =>
      `<button class="${action}"><span>预约</span></button>`).join('')}</article>`
    root.innerHTML = card(['details', 'invite'])
    const records: Record<string, ComponentAuthorRecord> = {}
    const adapter = createDomAuthoring(root, { records: () => records })
    cleanups.push(() => adapter.dispose())
    const selection = adapter.scan()[1]!
    expect(selection.bindingStatus).toBe('bound')
    records[selection.authorKey] = { ...selection.record, overrides: { text: '带信赴约' } }
    root.innerHTML = card(['invite', 'details'])
    adapter.refresh()
    expect(root.textContent).toBe('带信赴约预约')
    root.innerHTML = card(['details'])
    adapter.refresh()
    expect(root.textContent).toBe('预约')
  })
  it('keeps a moved hotspot in its authored position when visited and reset, including an older saved visited path', () => {
    const root = document.createElement('div'); document.body.append(root)
    root.innerHTML = '<button data-key="moon" class="spot"><span>灯</span></button><button data-key="ship" class="spot"><span>灯</span></button>'
    const records: Record<string, ComponentAuthorRecord> = {}
    const live = createDomAuthoring(root, { records: () => records })
    cleanups.push(() => live.dispose())
    const selected = live.scan()[0]!, [moon, ship] = root.querySelectorAll('button')
    records[selected.authorKey] = { ...selected.record, overrides: { geometry: { control: true, translateX: -128 } } }
    live.refresh()
    expect(moon!.style.translate).toContain('-128px')
    moon!.classList.add('visited'); live.refresh()
    expect(moon!.style.translate).toContain('-128px')
    expect(live.scan()[0]!.authorKey).toBe(selected.authorKey)
    expect(ship!.style.translate).toBe('')
    live.dispose()
    const legacy = JSON.parse(JSON.stringify(records)) as typeof records
    legacy[selected.authorKey]!.binding.path[0]!.attributes!.class = 'spot visited'
    moon!.classList.remove('visited')
    const reopen = new Function(`return ${domAuthoringFactorySource()}`)() as typeof createDomAuthoring
    const offline = reopen(root, { records: () => legacy })
    cleanups.push(() => offline.dispose())
    expect(moon!.style.translate).toContain('-128px')
    moon!.className = 'different-action'; offline.refresh()
    expect(moon!.style.translate).toBe('')
    moon!.className = 'spot'; offline.refresh()
    expect(moon!.style.translate).toContain('-128px')
    expect(offline.scan()[0]!.authorKey).toBe(selected.authorKey)
  })
  it('retains a moved counter only while the same button still serves the same action and scene', () => {
    const root = document.createElement('div'); document.body.append(root)
    root.innerHTML = '<section aria-label="A"><button value="add">0</button></section>'
    const scene = root.querySelector('section')!, button = root.querySelector('button')!
    const records: Record<string, ComponentAuthorRecord> = {}
    const live = createDomAuthoring(root, { records: () => records })
    cleanups.push(() => live.dispose())
    const selected = live.scan()[0]!
    records[selected.authorKey] = { ...selected.record, overrides: { geometry: { control: true, translateX: 24 } } }
    live.refresh()
    button.textContent = '1'; live.refresh()
    expect(button.style.translate).toContain('24px')
    button.value = 'reset'; live.refresh()
    expect(button.style.translate).toBe('')
    button.value = 'add'; live.refresh()
    expect(button.style.translate).toContain('24px')
    scene.setAttribute('aria-label', 'B'); live.refresh()
    expect(button.style.translate).toBe('')
    expect(button.textContent).toBe('1')
  })
  it('keeps a moved button when its contents change without moving the same button in another venue', () => {
    const root = document.createElement('div'); document.body.append(root)
    root.innerHTML = '<style>.desk > * { position:static; float:none; display:block }</style>' +
      '<div class="map" aria-label="馆内展厅平面图"><button class="zone desk" data-slot="2" aria-label="触摸台 · 选布" ' +
      'style="position:absolute;right:11%;display:flex"><b id="ta">触摸台</b><small id="taW">42 厘米</small><span></span></button></div>'
    const map = root.querySelector<HTMLElement>('.map')!, desk = root.querySelector('button')!
    // jsdom has no layout. Use the map width that the original drag was measured against.
    Object.defineProperty(desk, 'offsetParent', { value: map })
    Object.defineProperty(map, 'clientWidth', { value: 575 })
    const records: Record<string, ComponentAuthorRecord> = {}
    const live = createDomAuthoring(root, { records: () => records })
    cleanups.push(() => live.dispose())
    const title = live.describe(desk.querySelector('#ta')!.firstChild!)!
    records[title.authorKey] = { ...title.record, overrides: { geometry: { textBlock: true, fractionX: -10 / 575 } } }
    live.refresh()
    expect(desk.style.translate).toContain('-10px')

    desk.setAttribute('aria-label', '触摸台 · 小猫脚印')
    desk.querySelector('span')!.innerHTML = '<span aria-hidden="true" style="position:relative;display:inline-block"><svg><path/></svg></span>小猫脚印'
    live.refresh()
    expect(desk.style.translate).toContain('-10px')
    map.setAttribute('aria-label', '树下书亭看展顺序')
    live.refresh()
    expect(desk.style.translate).toBe('')
    map.setAttribute('aria-label', '馆内展厅平面图')
    live.refresh()
    expect(desk.style.translate).toContain('-10px')
  })
  it('retains only the frame when a scene replaces all labels, without guessing between matching controls', () => {
    const root = document.createElement('div'); document.body.append(root)
    root.innerHTML = '<section aria-label="A"><button class="point pending" aria-label="Free"><b>Free</b><small>Open</small></button></section>'
    const scene = root.querySelector('section')!, point = root.querySelector('button')!
    Object.defineProperty(point, 'offsetParent', { value: scene })
    Object.defineProperty(scene, 'clientWidth', { value: 500 })
    const records: Record<string, ComponentAuthorRecord> = {}
    const live = createDomAuthoring(root, { records: () => records })
    cleanups.push(() => live.dispose())
    const title = live.describe(point.querySelector('b')!.firstChild!)!
    records[title.authorKey] = { ...title.record, overrides: {
      text: 'Available', style: { color: 'red' }, geometry: { textBlock: true, fractionX: -.02 },
    } }
    live.refresh()
    expect(point.textContent).toBe('AvailableOpen')
    point.className = 'point'
    point.setAttribute('aria-label', 'Reserved')
    point.innerHTML = '<div><img><div><small>Reserved</small><b>Anne</b></div></div>'
    live.refresh()
    expect(point.style.translate).toContain('-10px')
    expect(point.textContent).toBe('ReservedAnne')
    expect(point.querySelector('[style]')).toBeNull()
    scene.setAttribute('aria-label', 'B')
    live.refresh()
    expect(point.style.translate).toBe('')
    const other = document.createElement('button')
    other.className = 'point'
    scene.prepend(other)
    scene.setAttribute('aria-label', 'A')
    live.refresh()
    expect([point.style.translate, other.style.translate]).toEqual(['', ''])
    other.className = 'different'
    live.refresh()
    expect(point.style.translate).toContain('-10px')
    delete records[title.authorKey]
    live.refresh()
    expect(point.style.translate).toBe('')
  })
  it('keeps a script-selected button through a new layout parent without adopting another action', () => {
    const root = document.createElement('div'); document.body.append(root)
    root.innerHTML = `<script>const choice = value => document.querySelector('[data-route="' + value + '"]')</script>
      <section aria-label="Departures"></section>`
    const area = root.querySelector('section')!
    const stop = (id: string) => `<button data-route="${id}"><strong>Express</strong><small>Next</small></button>`
    area.innerHTML = stop('short') + stop('long')
    const records: Record<string, ComponentAuthorRecord> = {}
    const live = createDomAuthoring(root, { records: () => records })
    cleanups.push(() => live.dispose())
    const label = live.describe(area.querySelectorAll('strong')[1]!.firstChild!)!
    records[label.authorKey] = { ...label.record, overrides: { geometry: { textBlock: true, translateX: 17 } } }
    const offsets = () => {
      live.refresh()
      return [...area.querySelectorAll('button')].map(control => control.style.translate.includes('17px'))
    }
    expect(offsets()).toEqual([false, true])
    area.innerHTML = `<div class="row">${stop('long')}${stop('short')}</div>`
    expect(offsets()).toEqual([true, false])
    expect(live.describe(area.querySelector('strong')!.firstChild!)?.authorKey).toBe(label.authorKey)
    area.insertAdjacentHTML('beforeend', `<div>${stop('long')}</div>`)
    expect(offsets()).toEqual([false, false, false])
    area.lastChild!.remove()
    // Even a copy at the original depth cannot claim the placement.
    area.insertAdjacentHTML('beforeend', stop('long'))
    expect(offsets()).toEqual([false, false, false])
    area.lastChild!.remove()
    area.setAttribute('aria-label', 'Arrivals')
    expect(offsets()).toEqual([false, false])
    area.setAttribute('aria-label', 'Departures')
    expect(offsets()).toEqual([true, false])
  })
  it('does not transfer moves between regions using the same action or to a duplicate with the old label markup', () => {
    const root = document.createElement('div'); document.body.append(root)
    const item = (tag = 'strong') => `<button data-trip="ferry"><${tag}>Express</${tag}><small>Next</small></button>`
    root.innerHTML = `<script>document.querySelector('.outbound [data-trip="ferry"]')</script>
      <section class="outbound">${item()}</section><section class="inbound">${item()}</section>`
    const area = root.querySelector('section')!
    const records: Record<string, ComponentAuthorRecord> = {}
    const live = createDomAuthoring(root, { records: () => records })
    cleanups.push(() => live.dispose())
    const hit = live.describe(area.querySelector('strong')!.firstChild!)!
    expect(hit.bindingStatus).toBe('bound')
    records[hit.authorKey] = { ...hit.record, overrides: { text: 'Special', geometry: { textBlock: true, translateX: 17 } } }
    const changes = () => {
      live.refresh()
      return [...root.querySelectorAll('button')].map(x => [x.firstElementChild!.textContent, x.style.translate.includes('17px')])
    }
    const original = ['Express', false]
    expect(changes()).toEqual([['Special', true], original])
    area.innerHTML = `<div class="row">${item('b')}${item()}</div>`
    expect(changes()).toEqual([original, original, original])
    area.remove()
    expect(changes()).toEqual([original])
  })
  it('keeps the selected action in a keyed scene through a reorder and status swap, dropping ambiguous matches', () => {
    const root = document.createElement('div'); document.body.append(root)
    root.innerHTML = `<script>function choose(stop) {return document.querySelector('[data-stop="' + stop + '"]')}</script>
      <section data-scene-id="tram"></section>`
    const item = (stop: string, status: string, label: string) => `<button class="place" data-stop="${stop}" data-status="${status}">
      <b>${label}</b><span>Tickets</span></button>`
    const scene = root.querySelector('section')!
    scene.innerHTML = item('park', 'open', 'Park') + item('lake', 'waiting', 'Lake')
    const records: Record<string, ComponentAuthorRecord> = {}
    const live = createDomAuthoring(root, { records: () => records })
    cleanups.push(() => live.dispose())
    const title = live.describe(scene.querySelector('b')!.firstChild!)!
    expect(title.bindingStatus).toBe('bound')
    expect(live.describe(scene.querySelector('span')!.firstChild!)!.bindingStatus).toBe('bound')
    records[title.authorKey] = { ...title.record, overrides: { geometry: { textBlock: true, translateX: 20 } } }
    live.refresh()
    scene.innerHTML = item('lake','open','Stop') + item('park','waiting','Stop')
    live.refresh()
    const [other, selected] = scene.querySelectorAll('button')
    expect(selected!.style.translate).toContain('20px')
    expect(other!.style.translate).toBe('')
    scene.insertAdjacentHTML('beforeend', item('park','open','Stop'))
    live.refresh()
    expect([...scene.querySelectorAll('button')].map(b => b.style.translate)).toEqual(['', '', ''])
  })
  it('follows one item in its own region across a wrapped redraw and preserves the edit through conflicts', async () => {
    const root = document.createElement('div'); document.body.append(root)
    const row = (id: string, value = '蓝柄伞', wrap = true) => `<button data-id="${id}">${wrap
      ? `<span><strong>${value}</strong></span>` : `<strong>${value}</strong>`}</button>`
    const render = (main: string) => {
      root.innerHTML = `<section id="main">${main}</section><section id="aside">${row('42')}</section>`
    }
    const titles = () => [...root.querySelectorAll('strong')].map(node => node.textContent)
    render(row('42', '蓝柄伞', false) + row('17'))
    const records: Record<string, ComponentAuthorRecord> = {}
    const statuses: string[] = []
    const options = { records: () => records, report: (_key: string, status: string) => statuses.push(status) }
    let consumer = createDomAuthoring(root, options)
    cleanups.push(() => consumer.dispose())
    const selected = consumer.describe(root.querySelector('strong')!.firstChild!)!
    records[selected.authorKey] = { ...selected.record, overrides: { text: '改过的伞', geometry: { translateX: 21 } } }
    consumer.refresh()
    const reordered = `<div class="left">${row('17')}</div><div class="right">${row('42')}</div>`
    render(reordered); await flush()
    expect(titles()).toEqual(['蓝柄伞', '改过的伞', '蓝柄伞'])
    const moved = root.querySelector<HTMLElement>('#main .right strong')!
    expect(moved.style.translate).toContain('21px')
    expect(root.querySelector<HTMLElement>('#aside strong')!.style.translate).toBe('')
    expect(consumer.describe(moved.firstChild!)).toMatchObject({ authorKey: selected.authorKey, bindingStatus: 'bound' })
    render(row('42', '程序新值')); consumer.refresh()
    expect(titles()).toEqual(['程序新值', '蓝柄伞'])
    expect(statuses.at(-1)).toBe('unresolved')
    render(row('42', '蓝柄伞', false) + row('42', '另一条')); consumer.refresh()
    expect(titles()).toEqual(['蓝柄伞', '另一条', '蓝柄伞'])
    expect(statuses.at(-1)).toBe('unresolved')
    render(''); consumer.refresh()
    expect(titles()).toEqual(['蓝柄伞'])
    expect(statuses.at(-1)).toBe('unmounted')
    consumer.dispose()
    render(reordered)
    const reopen = new Function(`return ${domAuthoringFactorySource()}`)() as typeof createDomAuthoring
    consumer = reopen(root, { records: () => JSON.parse(JSON.stringify(records)) })
    expect(titles()).toEqual(['蓝柄伞', '改过的伞', '蓝柄伞'])
    expect(root.querySelector<HTMLElement>('#main .right strong')!.style.translate).toContain('21px')
  })

  it('requires a unique ordinary item id even if only one copy still has the old layout and value', () => {
    const root = document.createElement('div'); document.body.append(root)
    const row = '<button id="item42"><strong>蓝柄伞</strong></button>'
    root.innerHTML = row
    const records: Record<string, ComponentAuthorRecord> = {}
    const consumer = createDomAuthoring(root, { records: () => records })
    cleanups.push(() => consumer.dispose())
    const selected = consumer.describe(root.querySelector('strong')!.firstChild!)!
    records[selected.authorKey] = { ...selected.record, overrides: { text: '改过的伞' } }
    root.innerHTML = row + `<div>${row.replace('蓝柄伞', '另一条')}</div>`
    consumer.refresh()
    expect(root.textContent).toBe('蓝柄伞另一条')
    root.innerHTML = `<div>${row}</div>`
    consumer.refresh()
    expect(root.textContent).toBe('改过的伞')
  })

  it('retains React item keys within each data-key region when layout wrappers change', () => {
    const root = document.createElement('div'); document.body.append(root)
    const react = createRoot(root)
    const render = (wrapped: boolean) => flushSync(() => react.render(['primary', 'secondary'].map(region =>
      createElement('section', { 'data-key': region, key: region }, (wrapped ? ['b', 'a'] : ['a', 'b']).map(id => {
        const label = createElement('strong', null, 'same')
        return createElement('button', { key: id }, wrapped ? createElement('span', null, label) : label)
      })))))
    render(false)
    const records: Record<string, ComponentAuthorRecord> = {}
    const consumer = createDomAuthoring(root, { records: () => records })
    cleanups.push(() => { consumer.dispose(); flushSync(() => react.unmount()) })
    const selected = consumer.describe(root.querySelector('strong')!.firstChild!)!
    records[selected.authorKey] = { ...selected.record, overrides: { text: 'changed' } }
    render(true); consumer.refresh()
    expect([...root.querySelectorAll('strong')].map(node => node.textContent)).toEqual(['same', 'changed', 'same', 'same'])
  })

  it('keeps keyed duplicate React text and image edits through state changes, reorder, undo and a cold mount', async () => {
    let records: Record<string, ComponentAuthorRecord> = {}
    const container = document.createElement('div'); document.body.append(container)
    const Item = ({ item }: { item: { id: string } }) => createElement('article', null,
      createElement('p', null, 'Same text'), createElement('img', { src: 'original.png' }))
    const View = ({ conversation, reverse = false }: { conversation: { id: string }; reverse?: boolean }) => createElement('section', null,
      (reverse ? ['b', 'a'] : ['a', 'b']).map(id => createElement(Item, { key: id, item: { id: `${conversation.id}/${id}` } })))
    let react: Root = createRoot(container)
    const render = (id: string, reverse = false) => flushSync(() => react.render(createElement(View, { conversation: { id }, reverse })))
    render('conversation-1')
    showImages(container)
    let consumer = createDomAuthoring(container, { records: () => records, resolveResource: ref => ref === 'cw-resource:new' ? 'new.png' : ref })
    cleanups.push(() => { consumer.dispose(); flushSync(() => react.unmount()) })
    const text = consumer.scan().find(value => value.node === container.querySelector('article:last-child p')!.firstChild)!
    const image = consumer.scan().find(value => value.node === container.querySelector('article:last-child img'))!
    expect(text.record.scope).toMatchObject({ 'react:conversation.id': 'conversation-1', 'react:item.id': 'conversation-1/b' })
    records = {
      [text.authorKey]: { ...text.record, overrides: { text: 'Changed only B' } },
      [image.authorKey]: { ...image.record, overrides: { src: 'cw-resource:new' } },
    }
    consumer.refresh()
    expect([...container.querySelectorAll('p')].map(node => node.textContent)).toEqual(['Same text', 'Changed only B'])
    expect([...container.querySelectorAll('img')].map(node => node.getAttribute('src'))).toEqual(['original.png', 'new.png'])
    render('conversation-2'); await flush()
    expect([...container.querySelectorAll('p')].map(node => node.textContent)).toEqual(['Same text', 'Same text'])
    render('conversation-1', true); await flush()
    expect([...container.querySelectorAll('p')].map(node => node.textContent)).toEqual(['Changed only B', 'Same text'])
    expect([...container.querySelectorAll('img')].map(node => node.getAttribute('src'))).toEqual(['new.png', 'original.png'])
    const saved = JSON.parse(JSON.stringify(records))
    records = {}; consumer.refresh()
    expect([...container.querySelectorAll('p')].map(node => node.textContent)).toEqual(['Same text', 'Same text'])
    records = saved; consumer.refresh()
    expect(container.querySelector('p')!.textContent).toBe('Changed only B')
    consumer.dispose(); flushSync(() => react.unmount()); react = createRoot(container)
    render('conversation-1', true)
    // No scanner/editor callback is installed in this read-only consumer.
    consumer = createDomAuthoring(container, { records: () => records, resolveResource: ref => ref === 'cw-resource:new' ? 'new.png' : ref })
    expect(container.querySelector('p')!.textContent).toBe('Changed only B')
    expect(container.querySelector('img')!.getAttribute('src')).toBe('new.png')
  })

  it('restores responsive images and local styles, applies updated effective values, and diagnoses missing content', async () => {
    const root = document.createElement('div'); document.body.append(root)
    root.innerHTML = '<p id="title" style="transform:rotate(5deg)">Before</p><picture><source srcset="wide.png 2x"><img src="small.png" srcset="small.png 1x"></picture>'
    showImages(root)
    let records: Record<string, ComponentAuthorRecord> = {}
    const statuses: string[] = []
    const consumer = createDomAuthoring(root, { records: () => records, report: (key, status) => statuses.push(`${key}:${status}`) })
    cleanups.push(() => consumer.dispose())
    const [text, image] = consumer.scan()
    records = {
      [text!.authorKey]: { ...text!.record, overrides: { text: 'After', geometry: { translateX: 25, width: 120 } } },
      [image!.authorKey]: { ...image!.record, overrides: { src: 'changed.png' } },
    }
    consumer.refresh(); await flush()
    expect(root.querySelector('p')!.textContent).toBe('After')
    expect(root.querySelector('p')!.style.transform).toBe('rotate(5deg)')
    expect(root.querySelector('p')!.style.width).toBe('120px')
    expect(root.querySelector('img')!.getAttribute('srcset')).toBeNull()
    expect(root.querySelector('source')!.getAttribute('srcset')).toBeNull()
    records[text!.authorKey] = { ...records[text!.authorKey]!, overrides: { ...records[text!.authorKey]!.overrides, text: 'AI continued' } }
    consumer.refresh()
    expect(root.querySelector('p')!.textContent).toBe('AI continued')
    root.querySelector('p')!.firstChild!.nodeValue = 'Other program state'; await flush()
    expect(root.querySelector('p')!.textContent).toBe('Other program state')
    expect(statuses.at(-1)).toBe(`${text!.authorKey}:unresolved`)
    records = {}; consumer.refresh()
    expect(root.querySelector('p')!.style.width).toBe('')
    expect(root.querySelector('img')!.getAttribute('src')).toBe('small.png')
    expect(root.querySelector('img')!.getAttribute('srcset')).toBe('small.png 1x')
    expect(root.querySelector('source')!.getAttribute('srcset')).toBe('wide.png 2x')
  })
})
