import { afterEach, expect, it, vi } from 'vitest'
import { glxGestureId, glxGestureSelector, glxGestureStart, readGlxGestures, writeGlxGesture,
  type GlxGesture } from '../../src/shared/html/v2/glxGesture'
import { glxBehaviorOutlets } from '../../src/shared/html/glxBehaviorOutlets'
import { gestureScripts } from '../../src/shared/html/v2/glxGestureSource'

const rule: GlxGesture = { selector: '#卡片', trigger: { kind: 'click' }, branches: [{ actions: [{ kind: 'page', target: 'next' }] }] }
const original = '<body><button id="卡片">正文</button><span id="other">其他</span></body>'
afterEach(() => vi.useRealTimers())

it('uses the source element once and preserves independent code, punctuation and literal hand edits on rebinding', () => {
  const html = '<button>一</button><span id="2.同">其他</span><script>function own() { return 7 }</script>'
  const assigned = glxGestureSelector(html, 0)
  expect(glxGestureStart(assigned.source, assigned.selector)).toBe(0)
  const target = glxGestureId('2.同')
  expect(glxGestureStart(assigned.source, target)).toBe(assigned.source.indexOf('<span'))
  const source = writeGlxGesture(assigned.source, { ...rule, selector: assigned.selector })
  const hand = source.replace('go("next", event)', 'go("手改", event)')
  const [existing] = readGlxGestures(hand)
  expect(existing.branches[0].actions[0].target).toBe('手改')
  expect(() => writeGlxGesture(hand, null, { ...rule, selector: assigned.selector })).toThrow('已改变')
  const moved = writeGlxGesture(hand, { ...existing, selector: target, enabled: false }, existing)
  const [disabled] = readGlxGestures(moved)
  expect(disabled).toMatchObject({ selector: target, enabled: false })
  expect(writeGlxGesture(moved, null, disabled)).toBe(assigned.source)
  expect(() => writeGlxGesture(source, { ...rule, selector: assigned.selector })).toThrow('已有互动')
  expect(() => glxGestureSelector('<i id="x"></i><i id="x"></i>', 0)).toThrow('多个对象')
})

it('preserves unsupported executable expressions and refuses a duplicate click listener', () => {
  const source = writeGlxGesture(original, rule).replace('go("next", event)', 'go(currentPage(), event)')
  expect(readGlxGestures(source)).toEqual([])
  expect(gestureScripts(source)[0].rules).toBeUndefined()
  expect(() => writeGlxGesture(source, rule)).toThrow('源码')
  expect(() => writeGlxGesture(original.replace('id="卡片"', 'id="卡片" data-jump="old"'), rule)).toThrow('点击操作')
  expect(writeGlxGesture(source, { ...rule, selector: '#other' })).toContain('go(currentPage(), event)')
})

it('distinguishes named exits with a real input event from arbitrary application arguments', () => {
  const gesture: GlxGesture = { ...rule, trigger: { kind: 'animationend', name: 'travel' }, branches: [{ actions: [
    { kind: 'outlet', target: 'finish' }, { kind: 'pause', target: '#sound', disabled: true, parallel: true },
    { kind: 'play', target: '#sound', delay: 0.25 }, { kind: 'event', target: 'change</script>after' },
  ] }] }
  const source = writeGlxGesture(original + '<script>window.reader.outlet("do-not-touch", payload)</script>', gesture)
  expect(glxBehaviorOutlets(source)).toEqual(['finish'])
  expect(readGlxGestures(source)).toEqual([gesture])
  expect(source).not.toContain('change</script>')
})

it('uses actual public readings and media crossings, cancels pending actions on leave and allows a fresh visit', async () => {
  vi.useFakeTimers()
  const media = '<video id="film"></video><b id="status" hidden>已到</b>'
  const rules: GlxGesture[] = [
    { selector: '#film', trigger: { kind: 'time', seconds: 0 }, branches: [{ actions: [{ kind: 'outlet', target: 'started' }] }] },
    { selector: '#film', trigger: { kind: 'time', seconds: 2 }, branches: [
      { when: [{ source: 'cell', sheet: '结果', occurrence: 1, target: 'B3', op: '>=', value: 5 }],
        actions: [{ kind: 'show', target: '#status' }, { kind: 'camera', target: 'close', delay: 1 }] },
      { actions: [{ kind: 'back' }] },
    ] },
    { selector: '#film', trigger: { kind: 'enter' }, branches: [{ actions: [{ kind: 'hide', target: '#status' }] }] },
    { selector: '#film', trigger: { kind: 'ended' }, branches: [{ actions: [{ kind: 'page', target: 'finish' }] }] },
  ]
  const source = rules.reduce((s, r) => writeGlxGesture(s, r), media)
  expect(readGlxGestures(source)).toEqual(rules)
  const host = document.implementation.createHTMLDocument()
  host.body.innerHTML = source
  const film = host.querySelector('video')!, status = host.querySelector('b')!
  const win = new EventTarget(), lookup = vi.fn().mockReturnValue(10)
  const reader = { camera: vi.fn(), back: vi.fn(), go: vi.fn(), outlet: vi.fn() }
  const sheet = vi.fn(() => ({ cell: lookup }))
  Function('window', 'document', host.querySelector('script')!.textContent!)(Object.assign(win, { reader, workbook: { sheet } }), host)
  const at = (seconds: number) => { film.currentTime = seconds; film.dispatchEvent(new Event('timeupdate')) }
  at(0)
  expect(reader.outlet).not.toHaveBeenCalled()
  film.dispatchEvent(new Event('play'))
  expect(reader.outlet).toHaveBeenCalledExactlyOnceWith('started', expect.any(Event))
  at(1)
  film.dispatchEvent(new Event('play'))
  expect(reader.outlet).toHaveBeenCalledOnce()
  at(2.5)
  at(3)
  expect(sheet).toHaveBeenCalledExactlyOnceWith('结果', 1)
  expect(lookup).toHaveBeenCalledWith('B3')
  expect(status.hidden).toBe(false)
  win.dispatchEvent(new Event('glx.pagehide'))
  win.dispatchEvent(new Event('glx.pageshow'))
  await vi.advanceTimersByTimeAsync(1100)
  expect(status.hidden).toBe(true)
  expect(reader.camera).not.toHaveBeenCalled()
  lookup.mockReturnValue(3)
  at(1)
  at(2)
  expect(reader.back).toHaveBeenCalledOnce()
  film.dispatchEvent(new Event('ended'))
  expect(reader.go).toHaveBeenCalledWith('finish', expect.any(Event))
})
