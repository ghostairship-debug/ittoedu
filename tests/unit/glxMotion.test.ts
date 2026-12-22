import { expect, it } from 'vitest'
import { glxMotionTracks as read } from '../../src/shared/html/v2/glxMotion'
import { readGlxGestures, writeGlxGesture } from '../../src/shared/html/v2/glxGesture'
import { glxBehaviorAt } from '../../src/renderer/glx/glxBehavior'
import { applyMotion } from '../../src/renderer/glx/glxMotionApply'
import type { EditorHit } from '../../src/renderer/glx/glxSourceEditing'

const hit = { path: [{ name: 'img', index: 0, className: '', id: '' }], imageIndex: 0 } as EditorHit

it('matches the preview element path with a doctype, comments, and script siblings', () => {
  const source = '<!doctype html><!-- note --><html><head></head><body>before<script></script>' +
    '<!-- aside --><p style="animation:fade 1s">正文</p></body></html>'
  const path = ['html', 'body', 'p'].map((name, i) => ({ name, index: i ? 1 : 0, id: '', className: '' }))
  expect(read(source, { path })[0].path).toEqual(path)
})

it('reads the active declaration, edits only one list slot and keeps transition timing separate', () => {
  const source = '<style>p {animation: hue 3s, pop 600ms 2 linear -20ms reverse both;transition: opacity 100ms}' +
    '#title {animation-duration: 2s, 800ms} p {animation-duration: 1s, 2s}' +
    '@media (max-width: 600px){p{animation-duration: 8s !important}}</style><p id="title">正文</p>'
  const chosen = { ...read(source)[0], motion: { animationName: 'hue, pop', transitionProperty: 'opacity', media: [] as string[] } }
  const [hue, pop, opacity] = read(source, chosen)
  expect(hue.duration).toBe(2)
  expect(opacity).toMatchObject({ name: 'opacity', kind: 'transition', duration: .1 })
  expect(pop).toMatchObject({ name: 'pop', label: '正文', duration: .8, delay: -.02, easing: 'linear', iterations: 2,
    direction: 'reverse', fill: 'both' })
  expect(pop.write({ duration: 1.4, delay: .3 })).toBe(source.replace('800ms', '1400ms').replace('-20ms', '300ms'))
  chosen.motion.media = ['(max-width:600px)']
  const changed = read(source, chosen)[1].write({ duration: 1 })
  expect(read(changed, chosen).map(t => t.duration)).toEqual([8, 1, .1])
  expect(read(changed, chosen)[2].write({ delay: .2 })).toContain('transition: opacity 100ms 0.2s')
})

it('splits a combined keyframe only where requested, isolates a shared effect and preserves other paragraphs', () => {
  const source = '<style>p{animation:fade 1s ease}@keyframes fade{0%,to {opacity:0}50%{opacity:1}}</style>' +
    '<p>先</p><p>后</p>'
  const second = read(source)[1]
  expect(second.shared).toBe(2)
  const isolated = second.editFrame({ at: 100, percent: 80, values: { translate: '40px 50px', opacity: '.5' } }, 'one')
  const [a, b] = read(isolated)
  expect(a.name).toBe('fade')
  expect(a.frames.map(f => f.percent)).toEqual([0, 50, 100])
  expect(b.name).not.toBe(a.name)
  expect(read(isolated, { ...second, motion: { animationName: 'fade', transitionProperty: 'all', media: [] } })[0].name).toBe(b.name)
  expect(b.frames.at(-1)).toEqual({ percent: 80, values: { translate: '40px 50px', opacity: '.5' } })
  const added = read(b.editFrame({ percent: 60, values: { rotate: '-3deg' } }))[1]
  expect(added.frames.map(f => f.percent)).toEqual([0, 50, 60, 80])
  expect(read(added.editFrame({ at: 60, remove: true }))[1].frames).toEqual(b.frames)
  expect(read(second.editFrame({ at: 50, percent: 25 }, 'all')).map(t => t.frames[1].percent)).toEqual([25, 25])
  expect(read(second.write({ duration: .3, delay: .4 })).map(t => [t.duration, t.delay])).toEqual([[1, 0], [.3, .4]])
})

it('keeps a real click action intact when adjusting timing and copying a motion', () => {
  const img = '<img alt="小河" data-jump="other">'
  const source = glxBehaviorAt(img, hit)!.add!()
  const [track] = read(source, hit)
  expect(track).toMatchObject({ name: 'pulseAction1', duration: .45, group: '单击 · 小河' })
  const edited = track.write({ delay: .1, duration: .85, fill: 'forwards', iterations: 3, direction: 'alternate' })
  expect(glxBehaviorAt(edited, hit)!.emphasis!.duration!.seconds).toBe(.85)
  expect(glxBehaviorAt(edited, hit)!.fixed!.pageId).toBe('other')
  const [next] = read(edited, hit)
  expect(next).toMatchObject({ duration: .85, delay: .1, fill: 'forwards', iterations: 3, direction: 'alternate' })
  const copy = next.copy!('pulseAction2')
  expect(copy).toContain('@keyframes pulseAction2')
  expect(copy).not.toMatch(/onclick|data-jump|other/)
  const changed = edited.replace('0.85s', 'var(--speed)')
  expect(read(changed, hit)[0].duration).toBeUndefined()
  expect(() => read(changed, hit)[0].write({ duration: 1 })).toThrow(/源码/)
})

it('brushes one click effect onto an existing gesture without replacing the business action', () => {
  const [motion] = read(glxBehaviorAt('<img alt="来源">', hit)!.add!())
  const gesture = writeGlxGesture('<img id="image" alt="目标">', { selector: '#image', trigger: { kind: 'click' },
    branches: [{ actions: [{ kind: 'page', target: 'destination' }] }] })
  expect(motion.brushStart).toBe('click')
  const next = applyMotion(gesture, { ...hit, box: hit.path }, { start: motion.brushStart!, copy: motion.copy! })
  expect(readGlxGestures(next.source)[0].branches[0].actions).toEqual([
    { kind: 'animate', target: 'enterAction1' }, { kind: 'page', target: 'destination' },
  ])
  expect(read(next.source)[0]).toMatchObject({ brushStart: 'click', duration: motion.duration })
})

it('edits a WAAPI literal even when the neighboring field is dynamic, without replaying the callback', () => {
  const source = '<p id="n">数量</p><script>const n=document.querySelector("#n");' +
    'n.animate([{opacity:0},{opacity:1}], {duration:500, delay:getDelay(), iterations:2, direction:"reverse"})</script>'
  const [track] = read(source)
  expect(track).toMatchObject({ kind: 'waapi', duration: .5, direction: 'reverse', iterations: 2 })
  expect(track.frames).toHaveLength(2)
  expect(track.delay).toBeUndefined()
  expect(track.write({ duration: .3 })).toBe(source.replace('duration:500', 'duration:300'))
  const inline = '<p onclick="this.animate([{opacity:0},{opacity:1}], 1500)">按此</p>'
  expect(read(inline)[0].write({ duration: .4 })).toBe(inline.replace('1500', '400'))
  expect(read(inline.replace('[{opacity:0},{opacity:1}]', '{opacity:[0,1]}'))[0])
    .toMatchObject({ previewDelay: 0, frames: [{ percent: 0 }, { percent: 100 }] })
})

it('does not combine inactive media or mistaken shared slots with the current effect', () => {
  const source = '<style>img {animation-name:rise,fall;animation-duration:1s;animation-delay:var(--delay), 2s}</style>' +
    '<img style="animation-duration:500ms !important">'
  const [first, second] = read(source)
  expect(first.duration).toBe(.5)
  expect(first.delay).toBeUndefined()
  const changed = second.write({ duration: .7, delay: .15 })
  expect(read(changed).map(t => [t.duration, t.delay])).toEqual([[.5, undefined], [.7, .15]])
  expect(read(source, { ...hit, motion: { animationName: 'something-else', transitionProperty: 'all', media: [] } })).toEqual([])
})

it('edits an existing CSS path at its declaration and keeps the shape isolated on one motion', () => {
  const original = 'M0 0 C40 10 60 10 80 0 L90 15'
  const source = '<style>p {offset-path:path("' + original + '");animation:orbit 1s}' +
    '@keyframes orbit{from{offset-distance:0%}to{offset-distance:100%}}</style><p>A</p><p>B</p>'
  const curve = read(source)[1].curve!
  const next = 'M0 0 C40 30 60 10 80 0 L90 15'
  expect(curve.d).toBe(original)
  expect(curve.write(next, 'all')).toBe(source.replace(original, next))
  expect(read(curve.write(next, 'one')).map(t => t.curve?.d)).toEqual([original, next])
  expect(() => curve.write('bad')).toThrow(/路径/)
  const grouped = '<style>p{animation:hop 1s}@keyframes hop{from,50%,to {opacity:1}}</style><p>曲线</p>'
  const [track] = read(read(grouped)[0].curve!.write(next))
  expect(track.frames.map(f => [f.percent, f.values.opacity, f.values['offset-distance']]))
    .toEqual([[0, '1', '0%'], [50, '1', undefined], [100, '1', '100%']])
})

it('resolves the acted-on paragraph, keeps event dependencies and isolates one shared class without changing its trigger', () => {
  const raw = '<style>.rise {animation:rise 1s backwards}@keyframes rise{from{opacity:0}to{opacity:1}}</style>' +
    '<main id="list"><p id="a">第一段</p><p id="b">第二段</p></main>'
  const source = writeGlxGesture(raw, { selector: '#list', trigger: { kind: 'enter' }, branches: [{ actions: [
    { kind: 'animate', target: 'rise', element: '#a' },
    { kind: 'animate', target: 'rise', element: '#b', parallel: true },
    { kind: 'animate', target: 'rise', element: '#a' },
  ] }] })
  const [a, b, repeated] = read(source)
  expect(a.group).toBe('进入页面')
  expect(a.label).toBe('第一段')
  expect(b.label).toBe('第二段')
  expect(b.groupKey).toBe(a.groupKey)
  expect(repeated.groupKey).not.toBe(a.groupKey)
  expect(repeated.group).toContain('接续')
  const changed = b.write({ duration: .4, delay: .6 }, 'one')
  expect(read(changed).map(t => [t.duration, t.delay])).toEqual([[1, 0], [.4, .6], [1, 0]])
  expect(readGlxGestures(changed)[0].branches[0].actions[1]).toMatchObject({ element: '#b', parallel: true, target: 'riseCopy1' })
})
