import { expect, it } from 'vitest'
import { glxMotionTracks as read } from '../../src/shared/html/v2/glxMotion'

const page = (script: string) => '<button id="lamp">点亮</button><script>const lamp = document.querySelector("#lamp");\n' +
  script + '</script>'

it('edits just one literal keyframe field, preserving comments and finish callbacks', () => {
  const source = page("lamp.animate([{opacity: 0, transform:'scale(0)'}, {opacity: /*亮*/ 1, transform:'scale(1)'}]," +
    ' {duration:3500, delay:getDelay()}).finished.then(() => reader.go("next"))')
  const [track] = read(source)
  expect(track).toMatchObject({ kind: 'waapi', editableFrames: true, duration: 3.5 })
  const changed = track.editFrame({ at: 100, values: { opacity: '.7' } })
  expect(changed).toBe(source.replace('/*亮*/ 1', '/*亮*/ 0.7'))
  expect(read(changed)[0].frames[1].values).toEqual({ opacity: '0.7', transform: 'scale(1)' })
  expect(() => track.editFrame({ at: 100, values: { color: 'green' } })).toThrow('已有')
  expect(() => track.editFrame({ at: 100, percent: 90 })).toThrow('已有')
})

it('maps property-indexed columns and explicit offsets to their own literals', () => {
  const source = page('lamp.animate({ offset:[0,.4,1], opacity:[0,0.3,1], transform:["none","scale(2)","none"] }, 500)')
  const [track] = read(source)
  expect(track.frames.map(row => row.percent)).toEqual([0, 40, 100])
  expect(track.editFrame({ at: 40, percent: 40, values: { transform: 'scale(1.4)' } }))
    .toBe(source.replace('scale(2)', 'scale(1.4)'))
  expect(() => track.editFrame({ at: 40, values: { offset: '0.9' } })).toThrow('已有')
})

it('locates a literal between explicit stops without adding or moving offsets', () => {
  const source = page('lamp.animate([{opacity:0},{opacity:0.1},{offset:0.6,opacity:0.4},{opacity:1}], 1000)')
  const [track] = read(source)
  expect(track.frames.map(row => row.percent)).toEqual([0, 30, 60, 100])
  expect(track.editFrame({ at: 30, values: { opacity: '0.2' } })).toBe(source.replace('0.1', '0.2'))
})

it('writes an inline handler through the decoded literal without breaking the HTML attribute', () => {
  const source = '<button onclick="this.animate([{color:&quot;red&quot;},{color:&quot;blue&quot;}], 500)">点亮</button>'
  const changed = read(source)[0].editFrame({ at: 0, values: { color: 'green' } })
  expect(changed).toBe(source.replace('red', 'green'))
  expect(read(changed)[0].frames[0].values.color).toBe('green')
})

it('edits the chosen duration without evaluating computed frames or changing a shared timer', () => {
  const source = page('const duration = 3500; setTimeout(score, duration);\n' +
    'lamp.animate(makeFrames(), {duration}).finished.then(next);\n' +
    'lamp.animate([{opacity:0},{opacity:brightness()}], duration)')
  const [first, second] = read(source)
  for (const track of [first, second]) {
    expect(track).toMatchObject({ duration: 3.5, frames: [], editableFrames: false })
    expect(() => track.editFrame({ at: 0, values: { opacity: '1' } })).toThrow('已有')
  }
  const changed = first.write({ duration: 5 })
  expect(changed).toBe(source.replace('{duration}', '{duration: 5000}'))
  expect(read(changed).map(track => track.duration)).toEqual([5, 3.5])
  expect(second.write({ duration: 2 })).toBe(source.replace('], duration)', '], 2000)'))
})

it('respects local shadowing and keeps known frames editable with a computed duration', () => {
  const source = page('const duration = 3500; function run(duration) { lamp.animate([{opacity:0}, {opacity:1}], {duration}) }')
  const [track] = read(source)
  expect(track.duration).toBeUndefined()
  expect(track.editableFrames).toBe(true)
  expect(() => track.write({ duration: 5 })).toThrow('源码')
  expect(track.editFrame({ at: 0, values: { opacity: '0.1' } })).toContain('opacity:0.1')
})

it('follows a sole literal argument but leaves a shared or modified frame array alone', () => {
  const source = page('const frames = [{opacity:0}, {opacity:1}]; const options = {duration:3500}; lamp.animate(frames, options)')
  const [track] = read(source)
  expect(track.editFrame({ at: 100, values: { opacity: '0.5' } })).toBe(source.replace('opacity:1', 'opacity:0.5'))
  expect(track.write({ duration: 5 })).toBe(source.replace('3500', '5000'))
  for (const other of ['frames[0].opacity = current(); ', 'lamp.animate(frames, 500); ']) {
    const changed = source.replace('lamp.animate', other + 'lamp.animate')
    const animation = read(changed).at(-1)!
    expect(animation).toMatchObject({ duration: 3.5, frames: [], editableFrames: false })
    expect(animation.write({ duration: 5 })).toBe(changed.replace('3500', '5000'))
  }
})
